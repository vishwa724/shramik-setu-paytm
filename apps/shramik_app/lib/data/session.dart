import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Who is signed in.
///
/// The role decides the entire navigation graph. One binary serves a
/// supervisor at a site gate, a worker checking what he is owed, and a
/// contractor looking at his own standing — people who share a login and
/// almost nothing else.
enum Role {
  supervisor('SUPERVISOR'),
  worker('WORKER'),
  contractorAdmin('CONTRACTOR_ADMIN'),
  employerAdmin('EMPLOYER_ADMIN'),
  complianceManager('COMPLIANCE_MANAGER'),

  /// A valid server role this build has no screens for — platform
  /// administration and the ombudsman desk live on the web console.
  ///
  /// Deliberately not an error. A role the app does not recognise must land
  /// somewhere that explains itself, because the alternative is a blank
  /// screen in the hand of someone who has done nothing wrong.
  unsupported('');

  const Role(this.wire);
  final String wire;

  static Role fromWire(String? value) {
    for (final r in Role.values) {
      if (r.wire.isNotEmpty && r.wire == value) return r;
    }
    return Role.unsupported;
  }
}

class Session {
  const Session({
    required this.accessTokenValue,
    required this.refreshToken,
    required this.userId,
    required this.role,
    required this.expiresAt,
    this.organisationId,
    this.workerId,
    this.fullName = '',
  });

  final String accessTokenValue;
  final String refreshToken;
  final String userId;
  final Role role;
  final DateTime expiresAt;
  final String? organisationId;

  /// Set when the signed-in user is also a worker — a worker checking his own
  /// wages, or a supervisor who is a member of the gang he marks.
  final String? workerId;
  final String fullName;

  static Session fromTokenResponse(Map<String, dynamic> j) {
    final p = (j['principal'] as Map<String, dynamic>?) ?? const {};
    final expiresIn = (j['expiresInSec'] as num?)?.toInt() ?? 900;
    return Session(
      accessTokenValue: j['accessToken'] as String,
      refreshToken: j['refreshToken'] as String,
      userId: p['userId'] as String? ?? '',
      role: Role.fromWire(p['role'] as String?),
      organisationId: p['organisationId'] as String?,
      workerId: p['workerId'] as String?,
      expiresAt: DateTime.now().add(Duration(seconds: expiresIn)),
    );
  }

  Map<String, dynamic> toJson() => {
        'accessToken': accessTokenValue,
        'refreshToken': refreshToken,
        'userId': userId,
        'role': role.wire,
        'organisationId': organisationId,
        'workerId': workerId,
        'fullName': fullName,
        'expiresAt': expiresAt.toIso8601String(),
      };

  static Session fromJson(Map<String, dynamic> j) => Session(
        accessTokenValue: j['accessToken'] as String,
        refreshToken: j['refreshToken'] as String,
        userId: j['userId'] as String? ?? '',
        role: Role.fromWire(j['role'] as String?),
        organisationId: j['organisationId'] as String?,
        workerId: j['workerId'] as String?,
        fullName: j['fullName'] as String? ?? '',
        expiresAt: DateTime.parse(j['expiresAt'] as String),
      );
}

/// Session storage.
///
/// Tokens go in the platform keystore, not in ordinary preferences. A site
/// handset is frequently shared, occasionally rooted, and regularly lost.
class SessionStore {
  SessionStore({FlutterSecureStorage? storage})
      : _storage = storage ?? const FlutterSecureStorage();

  final FlutterSecureStorage _storage;
  static const String _key = 'shramik.session';

  Session? _cached;

  Future<Session?> current() async {
    if (_cached != null) return _cached;
    final raw = await _storage.read(key: _key);
    if (raw == null) return null;
    try {
      return _cached = Session.fromJson(jsonDecode(raw) as Map<String, dynamic>);
    } catch (_) {
      // A session we cannot parse is a session we do not have.
      await clear();
      return null;
    }
  }

  Future<void> save(Session s) async {
    _cached = s;
    await _storage.write(key: _key, value: jsonEncode(s.toJson()));
  }

  Future<void> clear() async {
    _cached = null;
    await _storage.delete(key: _key);
  }

  /// The access token, or null if there is no usable session.
  ///
  /// Renewal is deliberately generous about expiry: a request that starts
  /// valid can arrive expired over a slow site connection, and a supervisor
  /// bounced to a login screen halfway through a gang is a supervisor who
  /// goes back to the paper register.
  static const Duration refreshMargin = Duration(minutes: 2);

  Future<String?> accessToken() async {
    final s = await current();
    if (s == null) return null;
    if (DateTime.now().isBefore(s.expiresAt.subtract(refreshMargin))) {
      return s.accessTokenValue;
    }
    // Renewal is handled by the caller that owns the API client; returning the
    // existing token lets an offline device keep working rather than being
    // signed out because it is in a basement.
    return s.accessTokenValue;
  }
}
