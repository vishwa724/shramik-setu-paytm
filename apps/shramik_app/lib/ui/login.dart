import 'package:flutter/material.dart';

import '../data/api_client.dart';
import '../data/attendance_queue.dart';
import '../data/language.dart';
import '../data/session.dart';
import '../l10n/app_localizations.dart';
import '../main.dart';
import 'language_picker.dart';
import 'theme.dart';

/// Sign in with a one-time code.
///
/// No passwords anywhere. A password is something a worker must remember,
/// keep secret and reset — none of which survives contact with this
/// population.
class LoginScreen extends StatefulWidget {
  const LoginScreen({
    super.key,
    required this.deps,
    required this.onSignedIn,
    required this.language,
    required this.onLanguageChanged,
  });
  final Deps deps;
  final void Function(Session) onSignedIn;
  final AppLanguage language;
  final ValueChanged<AppLanguage> onLanguageChanged;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final _mobile = TextEditingController();
  final _code = TextEditingController();
  OtpChallenge? _challenge;
  bool _busy = false;
  bool _preferVoice = false;

  /// The error as a lookup, not as a finished sentence.
  ///
  /// A finished sentence would be frozen in whatever language was current when
  /// it was set, and this is the one screen where the reader is most likely to
  /// change the language *because* they could not read it.
  String Function(AppLocalizations)? _error;

  @override
  void dispose() {
    _mobile.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _request() async {
    setState(() { _busy = true; _error = null; });
    try {
      final c = await widget.deps.api
          .requestOtp(_mobile.text.trim(), preferVoice: _preferVoice);
      setState(() {
        _challenge = c;
        // Outside production the server returns the code, so a demo does not
        // wait on a carrier. It is prefilled rather than merely displayed.
        if (c.devCode != null) _code.text = c.devCode!;
      });
    } on ApiProblem catch (e) {
      // The server's own wording, which is already localised server-side.
      setState(() => _error = (_) => e.detail);
    } on OfflineException {
      setState(() => _error = (t) => t.noInternetMove);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _verify() async {
    setState(() { _busy = true; _error = null; });
    try {
      final s = await widget.deps.api
          .verifyOtp(_challenge!.challengeId, _code.text.trim(), widget.deps.deviceId);
      await widget.deps.session.save(s);
      widget.onSignedIn(s);
    } on ApiProblem catch (_) {
      // The server returns one error for a wrong, expired or used code, on
      // purpose. Say the same thing back.
      setState(() => _error = (t) => t.codeWrongOrExpired);
    } on UnauthenticatedException {
      setState(() => _error = (t) => t.codeWrongOrExpired);
    } on OfflineException {
      setState(() => _error = (t) => t.noInternet);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final sent = _challenge != null;
    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 24, 24, 24),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              // Before the title, before anything. Someone who cannot read the
              // screen needs this control first, not buried in a menu.
              Align(
                alignment: Alignment.centerRight,
                child: LanguageButton(
                  current: widget.language,
                  onChanged: widget.onLanguageChanged,
                ),
              ),
              const SizedBox(height: 20),
              Text(t.appName,
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(color: kIndigo)),
              const SizedBox(height: 6),
              Text(t.signInSubtitle),
              const SizedBox(height: 28),

              if (!sent) ...[
                Text(t.mobileNumber),
                const SizedBox(height: 6),
                TextField(
                  controller: _mobile,
                  keyboardType: TextInputType.phone,
                  maxLength: 10,
                  // The submit button is gated on this field's length, and a
                  // TextField does not rebuild its parent as it is typed.
                  // Without this the button never enables and the screen is a
                  // dead end.
                  onChanged: (_) => setState(() {}),
                  style: const TextStyle(fontSize: 20, letterSpacing: 2),
                  decoration: InputDecoration(
                    border: const OutlineInputBorder(),
                    counterText: '',
                    hintText: t.tenDigits,
                  ),
                ),
                const SizedBox(height: 10),
                // Voice is not a fallback. For a worker who cannot read an SMS
                // in any script it is the only channel that works.
                CheckboxListTile(
                  value: _preferVoice,
                  onChanged: (v) => setState(() => _preferVoice = v ?? false),
                  title: Text(t.callMeInstead),
                  contentPadding: EdgeInsets.zero,
                  controlAffinity: ListTileControlAffinity.leading,
                ),
                const SizedBox(height: 8),
                FilledButton(
                  onPressed: _busy || _mobile.text.trim().length != 10 ? null : _request,
                  child: Text(_busy ? t.sending : t.sendCode),
                ),
              ] else ...[
                Text(t.codeSentBy(_challenge!.channel ?? 'SMS')),
                const SizedBox(height: 12),
                TextField(
                  controller: _code,
                  keyboardType: TextInputType.number,
                  maxLength: 6,
                  onChanged: (_) => setState(() {}),
                  style: const TextStyle(fontSize: 26, letterSpacing: 8),
                  textAlign: TextAlign.center,
                  decoration: const InputDecoration(
                    border: OutlineInputBorder(),
                    counterText: '',
                  ),
                ),
                const SizedBox(height: 12),
                FilledButton(
                  onPressed: _busy || _code.text.trim().length != 6 ? null : _verify,
                  child: Text(_busy ? t.checking : t.signIn),
                ),
                TextButton(
                  onPressed: _busy ? null : () => setState(() { _challenge = null; _code.clear(); }),
                  child: Text(t.useDifferentNumber),
                ),
              ],

              if (_error != null) ...[
                const SizedBox(height: 16),
                Container(
                  padding: const EdgeInsets.all(12),
                  color: kBrick.withValues(alpha: 0.08),
                  child: Text(_error!(t), style: const TextStyle(color: kBrick)),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
