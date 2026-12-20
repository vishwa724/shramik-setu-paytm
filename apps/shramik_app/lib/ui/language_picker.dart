import 'package:flutter/material.dart';

import '../data/language.dart';
import 'theme.dart';

/// Choosing a language.
///
/// Reachable from the sign-in screen, before any account exists, because a
/// worker who cannot read English cannot navigate an English menu to find the
/// setting that would fix it. Every option is written in its own language and
/// script; nothing here is translated.
class LanguagePicker extends StatelessWidget {
  const LanguagePicker({super.key, required this.current});
  final AppLanguage current;

  static Future<AppLanguage?> show(BuildContext context, AppLanguage current) =>
      showModalBottomSheet<AppLanguage>(
        context: context,
        builder: (_) => LanguagePicker(current: current),
      );

  @override
  Widget build(BuildContext context) {
    return SafeArea(
      // Scrollable, not a bare Column. Six options plus the header need about
      // 390 logical pixels; a short handset, a landscape rotation or a large
      // accessibility text scale leaves less than that, and the overflow
      // clipped the last two languages — Odia and English — off the bottom
      // where nobody could reach them. This is the one screen that has to work
      // for a reader who cannot read the language currently on the screen.
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const SizedBox(height: 14),
            // Deliberately not translated. This sheet may be opened by someone
            // who cannot read the language currently on screen — that is the
            // reason they are opening it.
            const Text('भाषा · Language',
                style: TextStyle(fontSize: 15, color: Colors.black54)),
            const SizedBox(height: 8),
            for (final l in AppLanguage.values)
              ListTile(
                title: Text(l.nativeName, style: const TextStyle(fontSize: 19)),
                trailing: l == current ? const Icon(Icons.check, color: kTeal) : null,
                onTap: () => Navigator.of(context).pop(l),
              ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
  }
}

/// The control that opens the picker.
///
/// A globe and the current language's own name — legible whatever the reader
/// can read, and never a word of English on its own.
class LanguageButton extends StatelessWidget {
  const LanguageButton({
    super.key,
    required this.current,
    required this.onChanged,
    this.light = false,
  });
  final AppLanguage current;
  final ValueChanged<AppLanguage> onChanged;
  final bool light;

  @override
  Widget build(BuildContext context) {
    final colour = light ? Colors.white : kIndigo;
    return TextButton.icon(
      onPressed: () async {
        final chosen = await LanguagePicker.show(context, current);
        if (chosen != null && chosen != current) onChanged(chosen);
      },
      icon: Icon(Icons.language, size: 20, color: colour),
      label: Text(current.nativeName, style: TextStyle(fontSize: 15, color: colour)),
    );
  }
}
