import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:shramik_app/data/api_client.dart';
import 'package:shramik_app/data/attendance_queue.dart';
import 'package:shramik_app/data/language.dart';
import 'package:shramik_app/data/session.dart';
import 'package:shramik_app/l10n/app_localizations.dart';
import 'package:shramik_app/l10n/fallback_localizations.dart';
import 'package:shramik_app/main.dart';
import 'package:shramik_app/ui/theme.dart';


/// An in-memory queue.
///
/// The real one needs SQLite, and SQLite does not run inside the fake-async
/// zone `testWidgets` uses — a screen asking it for a count never gets an
/// answer, and the test hangs at pumpWidget. Its own behaviour is covered by
/// thirteen tests against a real database; what these tests need is a queue
/// whose state they can set exactly.
class FakeQueue implements AttendanceStore {
  final List<QueuedMark> marks = [];

  /// What the next sync() should return. Defaults to everything accepted.
  SyncOutcome Function(List<QueuedMark>)? onSync;

  @override
  Future<void> mark(QueuedMark m) async {
    marks.removeWhere((x) => x.clientRef == m.clientRef);
    marks.add(m);
  }

  @override
  Future<SyncOutcome> sync() async {
    if (onSync != null) return onSync!(marks);
    final n = marks.length;
    marks.clear();
    return SyncOutcome(sent: n, accepted: n);
  }

  @override
  Future<int> countInState(SyncState s) async =>
      marks.where((m) => m.state == s).length;

  @override
  Future<int> recoverStranded() async => 0;

  @override
  Future<List<QueuedMark>> pending() async => List.of(marks);

  @override
  Future<int> prune() async => 0;
}

/// A real dependency graph, wired to a fake server.
///
/// These tests exist because every defect found in the week of 29 August 2026
/// was in the widget layer, and none of the 254 unit and integration tests
/// could have caught any of them. A screen that renders nothing at all still
/// passes a unit test of the code behind it.
///
/// Nothing here is mocked except the transport and the two platform channels
/// that do not exist in a test process. The queue is a real SQLite database,
/// the session store is the real one, and the screens are the real screens.
class Harness {
  Harness._(this.deps, this.queue);

  final Deps deps;

  /// The in-memory queue behind [deps], so a test can set its state.
  final FakeQueue queue;

  /// Requests the fake server received, in order. Useful for asserting that a
  /// screen actually called what it claims to.
  final List<http.BaseRequest> requests = [];

  static Future<Harness> create({
    required Object Function(http.BaseRequest) respond,
    int status = 200,
    AppLanguage language = AppLanguage.english,
    Session? session,
  }) async {
    TestWidgetsFlutterBinding.ensureInitialized();

    final store = <String, String>{};
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('plugins.it_nomads.com/flutter_secure_storage'),
      (call) async => switch (call.method) {
        'read' => store[call.arguments['key'] as String],
        'write' => store[call.arguments['key'] as String] =
            call.arguments['value'] as String,
        'delete' => store.remove(call.arguments['key'] as String),
        'readAll' => store,
        'deleteAll' => store.clear(),
        _ => null,
      },
    );

    final sessionStore = SessionStore();
    late final Harness h;

    final client = MockClient.streaming((req, _) async {
      h.requests.add(req);
      final body = respond(req);
      // The charset matters. Without it the http package decodes the body as
      // Latin-1, and every non-ASCII character — every Devanagari name, every
      // em-dash — arrives as mojibake. The real API sends
      // `application/json; charset=utf-8`, so the fake one must too, or these
      // tests are exercising a contract the server does not have.
      return http.StreamedResponse(
        Stream.value(utf8.encode(jsonEncode(body))), status,
        headers: {'content-type': 'application/json; charset=utf-8'});
    });

    final api = ApiClient(
      session: sessionStore, httpClient: client,
      baseUrl: 'https://test.invalid');
    final queue = FakeQueue();

    h = Harness._(
      Deps(
        session: sessionStore, api: api, queue: queue, deviceId: 'test-device',
        language: LanguageStore(), initialLanguage: language,
      ),
      queue,
    );

    if (session != null) await sessionStore.save(session);
    return h;
  }

  /// Wrap one screen in just enough app to render it.
  Widget wrap(Widget child, {AppLanguage language = AppLanguage.english}) =>
      MaterialApp(
        theme: shramikTheme,
        locale: language.locale,
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: const [
          AppLocalizations.delegate,
          ...kAppLocalisationDelegates,
        ],
        home: child,
      );
}

/// A signed-in session for the given role.
Session sessionFor(Role role, {String? workerId}) => Session(
      accessTokenValue: 'access-token',
      refreshToken: 'refresh-token',
      userId: 'user-1',
      role: role,
      organisationId: 'org-1',
      workerId: workerId,
      expiresAt: DateTime.now().add(const Duration(hours: 1)),
    );

/// The roster the fake server returns: one site, one gang, two workers.
Map<String, dynamic> rosterBody() => {
      'sites': [
        {
          'id': 'site-1',
          'name': 'Dwarka Sector 21 — Viaduct',
          'district': 'South West Delhi',
          'employerName': 'Test Employer',
          'gangs': [
            {
              'id': 'gang-1',
              'name': 'Dwarka Gang A — Shuttering',
              'contractorName': 'Shreeram Construction',
              'trade': 'Shuttering',
              'workers': [
                {
                  'deploymentId': 'dep-1', 'workerId': 'w-1',
                  'shramikId': 'SSD-000001', 'fullName': 'Ramesh Kumar',
                  'skillGrade': 'L0', 'ratePaise': 70000,
                },
                {
                  'deploymentId': 'dep-2', 'workerId': 'w-2',
                  'shramikId': 'SSD-000002', 'fullName': 'Sunita Devi',
                  'skillGrade': 'L1', 'ratePaise': 78000,
                },
              ],
            },
          ],
        },
      ],
    };

/// The fake server's default: answer every route with something plausible.
Object defaultRoutes(http.BaseRequest req) {
  final path = req.url.path;
  if (path.endsWith('/v1/roster')) return rosterBody();
  if (path.contains('/balance')) return <dynamic>[];
  if (path.endsWith('/my-days')) return {'days': []};
  if (path.endsWith('/v1/grievances')) return {'items': []};
  if (path.endsWith('/v1/sites')) return <dynamic>[];
  if (path.contains('/contractor-scores')) return <dynamic>[];
  if (path.contains('/flagged')) return {'items': []};
  if (path.endsWith('/bulk-sync')) return {'results': []};
  return {};
}


/// The gang from [rosterBody], for screens constructed without the list above.
RosterGang testGang() => RosterGang.fromJson(
    (rosterBody()['sites'] as List).first['gangs'][0] as Map<String, dynamic>);

/// One contractor's scorecard row, as the server sends it — capture rate
/// already expressed as a percentage.
Map<String, dynamic> scoreBody({double captureRate = 94.6}) => {
      'contractorId': 'c-1',
      'contractorName': 'Shreeram Construction',
      'score': 73,
      'activeWorkers': 40,
      'captureRate': captureRate,
      'flaggedMarks': 71,
      'unreviewedFlags': 71,
      'minWageBreaches': 0,
      'workersWithoutInduction': 3,
      'licenceNumber': 'CLRA/DL/2024/00417',
      'licenceExpiry': '2026-10-22',
    };
