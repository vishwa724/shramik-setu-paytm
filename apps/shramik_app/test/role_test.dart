import 'package:flutter_test/flutter_test.dart';
import 'package:shramik_app/data/session.dart';

/// Role routing.
///
/// The server enforces authority per endpoint; this decides what to SHOW.
/// Getting it wrong hands someone a screen full of actions the API will
/// refuse, which reads as a broken product rather than a permission error.
void main() {
  test('each wire role maps to its own role', () {
    expect(Role.fromWire('SUPERVISOR'), Role.supervisor);
    expect(Role.fromWire('WORKER'), Role.worker);
    expect(Role.fromWire('CONTRACTOR_ADMIN'), Role.contractorAdmin);
    expect(Role.fromWire('EMPLOYER_ADMIN'), Role.employerAdmin);
    expect(Role.fromWire('COMPLIANCE_MANAGER'), Role.complianceManager);
  });

  test('roles this build has no screens for degrade, never crash', () {
    // Real, valid server roles that belong on the web console.
    expect(Role.fromWire('PLATFORM_ADMIN'), Role.unsupported);
    expect(Role.fromWire('OMBUDSMAN'), Role.unsupported);
  });

  test('an unknown or missing role degrades rather than bricking the app', () {
    // A server that adds a role in a release the handset has not caught up
    // with must not leave a supervisor staring at nothing.
    expect(Role.fromWire('SOMETHING_NEW'), Role.unsupported);
    expect(Role.fromWire(null), Role.unsupported);
    expect(Role.fromWire(''), Role.unsupported);
  });

  test('the empty sentinel never matches a real role', () {
    // unsupported carries an empty wire name. If lookup did not exclude it,
    // an empty role string would match by value and mask a genuinely
    // unknown role.
    expect(Role.unsupported.wire, '');
    expect(Role.fromWire(''), Role.unsupported);
  });

  test('a session round-trips through storage without losing the worker link', () {
    final s = Session(
      accessTokenValue: 'a',
      refreshToken: 'r',
      userId: 'u1',
      role: Role.supervisor,
      organisationId: 'org-1',
      workerId: 'w-1',
      expiresAt: DateTime.parse('2026-08-20T10:00:00Z'),
    );
    final back = Session.fromJson(s.toJson());

    // workerId is what lets a supervisor — who is also a worker — see his own
    // wages. Losing it in storage would silently remove that.
    expect(back.workerId, 'w-1');
    expect(back.role, Role.supervisor);
    expect(back.organisationId, 'org-1');
  });

  test('a token response is read into a session correctly', () {
    final s = Session.fromTokenResponse({
      'accessToken': 'at',
      'refreshToken': 'rt',
      'expiresInSec': 900,
      'principal': {
        'userId': 'u9',
        'role': 'WORKER',
        'organisationId': null,
        'workerId': 'w9',
      },
    });
    expect(s.role, Role.worker);
    expect(s.workerId, 'w9');
    expect(s.expiresAt.isAfter(DateTime.now()), isTrue);
  });
}
