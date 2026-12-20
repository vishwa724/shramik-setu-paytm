import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:shramik_app/data/language.dart';
import 'package:shramik_app/l10n/app_localizations.dart';
import 'package:shramik_app/l10n/fallback_localizations.dart';

/// The six languages.
///
/// A missing translation does not crash — Flutter silently falls back to the
/// template. That is the dangerous case: a Bhojpuri-speaking worker gets a
/// sentence in English about his own wages, and nothing anywhere reports it.
/// So completeness is asserted here rather than trusted.
void main() {
  Map<String, dynamic> arb(String code) =>
      jsonDecode(File('lib/l10n/app_$code.arb').readAsStringSync()) as Map<String, dynamic>;

  final template = arb('en');
  final keys = template.keys.where((k) => !k.startsWith('@')).toList();

  test('the catalogue is not accidentally tiny', () {
    // A guard against a build step that half-ran. If this number drops, some
    // strings went back to being hard-coded English.
    expect(keys.length, greaterThan(100));
  });

  for (final language in AppLanguage.values) {
    if (language == AppLanguage.english) continue;

    group(language.nativeName, () {
      test('translates every string', () {
        final translated = arb(language.code);
        final missing = keys.where((k) => !translated.containsKey(k)).toList();
        expect(missing, isEmpty,
            reason: '${language.code} is missing ${missing.length} strings; '
                'each one silently renders in English');
      });

      test('leaves nothing in English', () {
        // Catches the copy-paste that looks translated because the file is
        // full of Devanagari but three lines were never touched. Names and
        // punctuation-only strings are legitimately identical.
        final translated = arb(language.code);
        final untouched = keys.where((k) {
          final source = template[k] as String;
          if (source.length < 4) return false;              // "P", "½", "A"
          return translated[k] == source;
        }).toList();
        expect(untouched, isEmpty,
            reason: '${language.code} left these identical to English: $untouched');
      });

      test('keeps every placeholder', () {
        // A dropped {count} does not fail to compile — it renders a sentence
        // with a hole in it, in production, in a language the author cannot read.
        final translated = arb(language.code);
        // Only real ICU arguments: `{count}` and `{count, plural, …}`. The
        // literal `{1 mark …}` inside a plural form is not one, and neither
        // is `{১টি …}` — a first pass here matched both and reported perfectly
        // good translations as broken.
        final placeholder = RegExp(r'\{(\w+)[,}]');
        for (final k in keys) {
          final want = placeholder
              .allMatches(template[k] as String)
              .map((m) => m.group(1))
              .toSet();
          final got = placeholder
              .allMatches(translated[k] as String? ?? '')
              .map((m) => m.group(1))
              .toSet();
          expect(got, containsAll(want), reason: '$k in ${language.code}');
        }
      });
    });
  }

  group('the framework gaps', () {
    test('Bhojpuri and Maithili are the ones the framework does not ship', () {
      // If a future Flutter adds them, this fails and the fallback should go.
      expect(kFallbackToHindi, {'bho', 'mai'});
    });

    test('every offered language is a supported locale', () {
      for (final l in AppLanguage.values) {
        expect(
          AppLocalizations.supportedLocales.map((x) => x.languageCode),
          contains(l.code),
          reason: '${l.nativeName} is offered in the picker but not built',
        );
      }
    });

    testWidgets('a Bhojpuri app finds its framework strings', (tester) async {
      // Without the fallback delegate this throws "No MaterialLocalizations
      // found" — at startup, for the language the project most needs.
      await tester.pumpWidget(MaterialApp(
        locale: const Locale('bho'),
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: const [
          AppLocalizations.delegate,
          ...kAppLocalisationDelegates,
        ],
        home: Builder(
          builder: (c) => Scaffold(body: Text(AppLocalizations.of(c).myGangs)),
        ),
      ));
      await tester.pumpAndSettle();

      expect(find.text('हमार टोली'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });

    testWidgets('a Maithili app finds its framework strings', (tester) async {
      await tester.pumpWidget(MaterialApp(
        locale: const Locale('mai'),
        supportedLocales: AppLocalizations.supportedLocales,
        localizationsDelegates: const [
          AppLocalizations.delegate,
          ...kAppLocalisationDelegates,
        ],
        home: Builder(
          builder: (c) => Scaffold(body: Text(AppLocalizations.of(c).myGangs)),
        ),
      ));
      await tester.pumpAndSettle();

      expect(find.text('हमर टोली'), findsOneWidget);
      expect(tester.takeException(), isNull);
    });
  });

  group('the picker', () {
    test('names every language in its own script', () {
      // A list reading "Hindi, Bhojpuri, Maithili" in Latin letters is unusable
      // by the one person who needs it.
      expect(AppLanguage.hindi.nativeName, 'हिन्दी');
      expect(AppLanguage.bengali.nativeName, 'বাংলা');
      expect(AppLanguage.odia.nativeName, 'ଓଡ଼ିଆ');
    });

    test('an unknown stored code falls back to Hindi, not English', () {
      // English is the language of the people who commission this system, not
      // of the people who use it.
      expect(AppLanguage.fromCode(null), AppLanguage.hindi);
      expect(AppLanguage.fromCode('zz'), AppLanguage.hindi);
      expect(AppLanguage.fromCode('bho'), AppLanguage.bhojpuri);
    });
  });
}
