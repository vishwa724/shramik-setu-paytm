import 'package:flutter/widgets.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// The six languages the paper commits to.
///
/// The corridor languages are not an afterthought. The pilot corridor is
/// Bihar and eastern Uttar Pradesh to Delhi-NCR, where Bhojpuri and Maithili
/// are first languages for a large share of the workforce and are almost never
/// offered to them by anything official.
enum AppLanguage {
  hindi('hi', 'हिन्दी'),
  bhojpuri('bho', 'भोजपुरी'),
  maithili('mai', 'मैथिली'),
  bengali('bn', 'বাংলা'),
  odia('or', 'ଓଡ଼ିଆ'),
  english('en', 'English');

  const AppLanguage(this.code, this.nativeName);

  final String code;

  /// Written in the language itself, always.
  ///
  /// A picker that lists "Hindi, Bhojpuri, Maithili" in Latin script is
  /// unusable by exactly the person who most needs to change the language.
  final String nativeName;

  Locale get locale => Locale(code);

  static AppLanguage fromCode(String? code) {
    for (final l in AppLanguage.values) {
      if (l.code == code) return l;
    }
    return AppLanguage.hindi;
  }
}

/// Remembers the chosen language across launches.
///
/// Defaults to Hindi rather than English. English is the language of the
/// people who commission this system, not of the people who use it.
class LanguageStore {
  LanguageStore({FlutterSecureStorage? storage})
      : _storage = storage ?? const FlutterSecureStorage();

  final FlutterSecureStorage _storage;
  static const String _key = 'shramik.language';

  Future<AppLanguage> current() async {
    try {
      return AppLanguage.fromCode(await _storage.read(key: _key));
    } catch (_) {
      // A keystore that will not open must not stop the app booting.
      return AppLanguage.hindi;
    }
  }

  Future<void> save(AppLanguage l) async {
    try {
      await _storage.write(key: _key, value: l.code);
    } catch (_) {
      // The choice still applies for this session.
    }
  }
}
