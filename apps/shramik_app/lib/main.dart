import 'package:flutter/material.dart';
import 'package:path/path.dart' as p;
import 'package:sqflite/sqflite.dart';

import 'data/api_client.dart';
import 'data/attendance_queue.dart';
import 'data/language.dart';
import 'data/session.dart';
import 'l10n/app_localizations.dart';
import 'l10n/fallback_localizations.dart';
import 'ui/login.dart';
import 'ui/oversight.dart';
import 'ui/supervisor.dart';
import 'ui/theme.dart';
import 'ui/worker.dart';

/// Everything the app needs, wired once.
///
/// No dependency-injection framework: the graph is four objects, and another
/// code generator would cost build time and installer size for nothing. The
/// installer budget is 25 MB on a handset whose owner pays for the download.
class Deps {
  Deps({
    required this.session,
    required this.api,
    required this.queue,
    required this.deviceId,
    required this.language,
    required this.initialLanguage,
  });

  final SessionStore session;
  final ApiClient api;
  final AttendanceStore queue;
  final String deviceId;
  final LanguageStore language;
  final AppLanguage initialLanguage;

  static Future<Deps> boot() async {
    final dir = await getDatabasesPath();
    final db = await openDatabase(
      p.join(dir, 'shramik.db'),
      version: 1,
      onCreate: (d, _) async => d.execute(AttendanceQueue.createTableSql),
    );

    final session = SessionStore();
    final api = ApiClient(session: session);

    // A stable per-install identifier, recorded against every mark.
    const deviceId = String.fromEnvironment('DEVICE_ID', defaultValue: 'device-unknown');

    final queue = AttendanceQueue(db: db, api: api, deviceId: deviceId);

    // Anything left in flight by a crash goes back in the queue before the
    // supervisor sees a screen. Otherwise a force-quit at the wrong moment
    // silently strands a day of attendance.
    await queue.recoverStranded();

    final language = LanguageStore();

    return Deps(
      session: session,
      api: api,
      queue: queue,
      deviceId: deviceId,
      language: language,
      initialLanguage: await language.current(),
    );
  }
}

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(ShramikApp(deps: await Deps.boot()));
}

class ShramikApp extends StatefulWidget {
  const ShramikApp({super.key, required this.deps});
  final Deps deps;

  @override
  State<ShramikApp> createState() => _ShramikAppState();
}

class _ShramikAppState extends State<ShramikApp> {
  Session? _session;
  bool _loading = true;
  late AppLanguage _language = widget.deps.initialLanguage;

  @override
  void initState() {
    super.initState();
    // Any 401, from any screen, returns to sign-in rather than surfacing as a
    // load failure the user cannot act on.
    widget.deps.api.onSessionLost = _handleSessionLost;
    widget.deps.session.current().then((s) {
      if (mounted) setState(() { _session = s; _loading = false; });
    });
  }

  bool _signingOut = false;

  void _handleSessionLost() {
    // Guarded: a screen that fires several requests at once would otherwise
    // call this for each of them.
    if (_signingOut || _session == null) return;
    _signingOut = true;
    // Deferred to the next frame — this arrives mid-request, often while a
    // widget is building, and tearing down the tree from inside a build is an
    // error in its own right.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      await widget.deps.session.clear();
      if (mounted) setState(() { _session = null; _signingOut = false; });
    });
  }

  void _setLanguage(AppLanguage l) {
    setState(() => _language = l);
    // Persisted after the screen has already changed. The language must switch
    // instantly; whether the keystore write succeeds is a separate question.
    widget.deps.language.save(l);
  }

  void _onSignedIn(Session s) => setState(() => _session = s);

  Future<void> _signOut() async {
    await widget.deps.session.clear();
    if (mounted) setState(() => _session = null);
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      onGenerateTitle: (c) => AppLocalizations.of(c).appName,
      debugShowCheckedModeBanner: false,
      theme: shramikTheme,
      locale: _language.locale,
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const [
        AppLocalizations.delegate,
        ...kAppLocalisationDelegates,
      ],
      home: _loading
          ? const Scaffold(body: Center(child: CircularProgressIndicator()))
          : _home(),
    );
  }

  Widget _home() {
    final s = _session;
    if (s == null) {
      return LoginScreen(
        deps: widget.deps,
        onSignedIn: _onSignedIn,
        language: _language,
        onLanguageChanged: _setLanguage,
      );
    }

    // The role decides the whole graph, not a hidden menu item. These people
    // share a login and essentially nothing else.
    switch (s.role) {
      case Role.supervisor:
        return SupervisorHome(deps: widget.deps, session: s, onSignOut: _signOut);
      case Role.worker:
        return WorkerHome(
          deps: widget.deps,
          session: s,
          onSignOut: _signOut,
          language: _language,
        );
      case Role.contractorAdmin:
      case Role.employerAdmin:
      case Role.complianceManager:
        return OversightHome(deps: widget.deps, session: s, onSignOut: _signOut);
      case Role.unsupported:
        return UnsupportedRoleScreen(session: s, onSignOut: _signOut);
    }
  }
}

/// A signed-in role with no screens in this build.
///
/// Not an error page. The person holding the phone has done nothing wrong and
/// should be told where to go instead of shown a blank screen.
class UnsupportedRoleScreen extends StatelessWidget {
  const UnsupportedRoleScreen({super.key, required this.session, required this.onSignOut});
  final Session session;
  final Future<void> Function() onSignOut;

  @override
  Widget build(BuildContext context) => Scaffold(
        body: Center(
          child: Padding(
            padding: const EdgeInsets.all(28),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(AppLocalizations.of(context).useWebConsoleTitle,
                    style: Theme.of(context).textTheme.titleLarge),
                const SizedBox(height: 10),
                Text(
                  AppLocalizations.of(context).useWebConsoleBody,
                  textAlign: TextAlign.center,
                  style: Theme.of(context).textTheme.bodyMedium,
                ),
                const SizedBox(height: 20),
                TextButton(
                    onPressed: onSignOut,
                    child: Text(AppLocalizations.of(context).signOut)),
              ],
            ),
          ),
        ),
      );
}
