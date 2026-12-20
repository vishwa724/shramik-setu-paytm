import 'package:flutter/cupertino.dart';
import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';

/// Framework strings for languages the framework does not ship.
///
/// Flutter's own localizations cover Hindi, Bengali and Odia, and do not cover
/// Bhojpuri or Maithili — which are precisely the two this project exists to
/// serve. Without a delegate that claims them, `MaterialApp` cannot find a
/// `MaterialLocalizations` for those locales and asserts at startup.
///
/// So the app's own strings are Bhojpuri or Maithili, and the framework's
/// handful — "OK", "Cancel", the date-picker furniture — fall back to Hindi.
/// That is a real compromise and worth naming: a Bhojpuri speaker will see
/// Hindi on a small number of system-supplied controls. It is a much smaller
/// compromise than the alternative, which is not offering the language.
const Set<String> kFallbackToHindi = {'bho', 'mai'};

const Locale _hindi = Locale('hi');

class FallbackMaterialLocalisations
    extends LocalizationsDelegate<MaterialLocalizations> {
  const FallbackMaterialLocalisations();

  @override
  bool isSupported(Locale locale) => kFallbackToHindi.contains(locale.languageCode);

  @override
  Future<MaterialLocalizations> load(Locale locale) =>
      GlobalMaterialLocalizations.delegate.load(_hindi);

  @override
  bool shouldReload(covariant LocalizationsDelegate<MaterialLocalizations> old) => false;
}

class FallbackWidgetsLocalisations
    extends LocalizationsDelegate<WidgetsLocalizations> {
  const FallbackWidgetsLocalisations();

  @override
  bool isSupported(Locale locale) => kFallbackToHindi.contains(locale.languageCode);

  @override
  Future<WidgetsLocalizations> load(Locale locale) =>
      GlobalWidgetsLocalizations.delegate.load(_hindi);

  @override
  bool shouldReload(covariant LocalizationsDelegate<WidgetsLocalizations> old) => false;
}

class FallbackCupertinoLocalisations
    extends LocalizationsDelegate<CupertinoLocalizations> {
  const FallbackCupertinoLocalisations();

  @override
  bool isSupported(Locale locale) => kFallbackToHindi.contains(locale.languageCode);

  @override
  Future<CupertinoLocalizations> load(Locale locale) =>
      GlobalCupertinoLocalizations.delegate.load(_hindi);

  @override
  bool shouldReload(covariant LocalizationsDelegate<CupertinoLocalizations> old) => false;
}

/// Every delegate the app needs, in the order they must be tried.
///
/// The fallbacks come first so a locale the framework half-recognises cannot
/// claim a Bhojpuri or Maithili session before they are offered it.
const List<LocalizationsDelegate<Object>> kAppLocalisationDelegates = [
  FallbackMaterialLocalisations(),
  FallbackWidgetsLocalisations(),
  FallbackCupertinoLocalisations(),
  GlobalMaterialLocalizations.delegate,
  GlobalWidgetsLocalizations.delegate,
  GlobalCupertinoLocalizations.delegate,
];
