import 'dart:convert';

import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';

import 'package:shramik_app/data/api_client.dart';
import 'package:shramik_app/data/attendance_queue.dart';
import 'package:shramik_app/data/session.dart';

/// What the client actually puts on the wire.
///
/// These exist because of a bug that no unit test could have found and that
/// broke the single most important path in the product: the client did not
/// send the Idempotency-Key header, every mutating endpoint requires it, and
/// so offline attendance could never reach the server. The queue tests all
/// passed — they stub the transport, and the transport was the problem.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  // flutter_secure_storage talks to a platform channel that does not exist in
  // a test process. Answer it with an in-memory map.
  final store = <String, String>{};
  setUp(() {
    store.clear();
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
      const MethodChannel('plugins.it_nomads.com/flutter_secure_storage'),
      (call) async => switch (call.method) {
        'read' => store[call.arguments['key'] as String],
        'write' => store[call.arguments['key'] as String] =
            call.arguments['value'] as String,
        'delete' => store.remove(call.arguments['key'] as String),
        'readAll' => store,
        _ => null,
      },
    );
  });

  Future<SessionStore> signedIn({Duration validFor = const Duration(hours: 1)}) async {
    final s = SessionStore();
    await s.save(Session(
      accessTokenValue: 'token-abc',
      refreshToken: 'refresh-abc',
      userId: 'u-1',
      role: Role.supervisor,
      expiresAt: DateTime.now().add(validFor),
    ));
    return s;
  }

  QueuedMark mark(String ref) => QueuedMark(
        clientRef: ref,
        deploymentId: 'dep-1',
        workDate: '2026-08-29',
        status: 'PRESENT',
        hoursWorked: 8,
        overtimeHours: 0,
        capturedAt: '2026-08-29T07:30:00Z',
      );

  test('renews a nearly-expired token instead of being signed out', () async {
    // The access token lives fifteen minutes. The app stored a refresh token
    // and a refreshMargin from the start and never called the endpoint, so a
    // supervisor was returned to an SMS code mid-shift, on a site chosen for
    // having no signal.
    final session = await signedIn(validFor: const Duration(seconds: 30));
    final paths = <String>[];

    final client = ApiClient(
      session: session,
      baseUrl: 'https://example.invalid',
      httpClient: MockClient.streaming((req, _) async {
        paths.add(req.url.path);
        if (req.url.path.endsWith('v1/auth/refresh')) {
          return http.StreamedResponse(
            Stream.value(utf8.encode(jsonEncode({
              'accessToken': 'token-NEW',
              'refreshToken': 'refresh-NEW',
              'expiresInSec': 900,
              'principal': {'userId': 'u-1', 'role': 'SUPERVISOR'},
            }))),
            200,
            headers: {'content-type': 'application/json; charset=utf-8'});
        }
        return http.StreamedResponse(
          Stream.value(utf8.encode('{"results":[]}')), 200,
          headers: {'content-type': 'application/json; charset=utf-8'});
      }),
    );

    await client.bulkSync('device-1', [mark('a')]);

    expect(paths.first, endsWith('v1/auth/refresh'),
        reason: 'renewal must happen BEFORE the token is spent');
    expect(paths.last, endsWith('v1/attendance/bulk-sync'));

    final after = await session.current();
    expect(after!.accessTokenValue, 'token-NEW');
    expect(after.refreshToken, 'refresh-NEW',
        reason: 'the rotated refresh token must be kept, or the next renewal '
            'replays a spent one and the server revokes the family');
  });

  test('a renewal that fails does not fail the request behind it', () async {
    // Renewal is best effort. A 5xx while renewing escaped as a
    // ServerException and the queue charged it against the ATTENDANCE retry
    // budget — for a request that had not been sent.
    final paths = <String>[];
    var sessionLost = false;
    final client = ApiClient(
      session: await signedIn(validFor: const Duration(seconds: 30)),
      baseUrl: 'https://example.invalid',
      httpClient: MockClient.streaming((req, _) async {
        paths.add(req.url.path);
        if (req.url.path.endsWith('v1/auth/refresh')) {
          return http.StreamedResponse(
            Stream.value(utf8.encode('{"title":"upstream"}')), 503,
            headers: {'content-type': 'application/json; charset=utf-8'});
        }
        return http.StreamedResponse(
          Stream.value(utf8.encode('{"results":[]}')), 200,
          headers: {'content-type': 'application/json; charset=utf-8'});
      }),
    )..onSessionLost = () => sessionLost = true;

    // The call still succeeds on the token it already holds.
    await client.bulkSync('device-1', [mark('a')]);

    expect(paths.first, endsWith('v1/auth/refresh'));
    expect(paths.last, endsWith('v1/attendance/bulk-sync'));
    expect(sessionLost, isFalse,
        reason: 'a transient renewal failure is not a dead session');
  });

  test('a healthy token is not renewed', () async {
    final paths = <String>[];
    final client = ApiClient(
      session: await signedIn(),
      baseUrl: 'https://example.invalid',
      httpClient: MockClient.streaming((req, _) async {
        paths.add(req.url.path);
        return http.StreamedResponse(
          Stream.value(utf8.encode('{"results":[]}')), 200,
          headers: {'content-type': 'application/json; charset=utf-8'});
      }),
    );

    await client.bulkSync('device-1', [mark('a')]);

    expect(paths.where((p) => p.contains('refresh')), isEmpty);
  });

  test('bulk sync sends the Idempotency-Key the server requires', () async {
    late http.Request seen;
    final client = ApiClient(
      session: await signedIn(),
      baseUrl: 'https://example.invalid',
      httpClient: MockClient.streaming((req, _) async {
        seen = req as http.Request;
        return http.StreamedResponse(
          Stream.value(utf8.encode('{"results":[]}')), 200);
      }),
    );

    await client.bulkSync('device-1', [mark('a'), mark('b')]);

    expect(seen.headers['Idempotency-Key'], isNotNull,
        reason: 'without it the server rejects every offline sync');
    expect(seen.headers['Authorization'], 'Bearer token-abc');
  });

  test('a retry of the same batch presents the SAME key', () async {
    // The point of the header. A reply lost on a bad connection is retried,
    // and the retry must be recognised as the same write rather than a second
    // one — otherwise a shaky signal double-pays a gang.
    final keys = <String>[];
    final client = ApiClient(
      session: await signedIn(),
      baseUrl: 'https://example.invalid',
      httpClient: MockClient.streaming((req, _) async {
        keys.add(req.headers['Idempotency-Key']!);
        return http.StreamedResponse(
          Stream.value(utf8.encode('{"results":[]}')), 200);
      }),
    );

    await client.bulkSync('device-1', [mark('a'), mark('b')]);
    // Same marks, different order — still the same batch.
    await client.bulkSync('device-1', [mark('b'), mark('a')]);

    expect(keys, hasLength(2));
    expect(keys[0], keys[1]);
  });

  test('an ACCEPTED outcome is read as accepted, not as a rejection', () async {
    // The server reports an outcome string; there is no 'accepted' boolean.
    // Reading one that does not exist marked every successful sync as failed,
    // so marks the server already held stayed queued until their retry budget
    // ran out.
    final client = ApiClient(
      session: await signedIn(),
      baseUrl: 'https://example.invalid',
      httpClient: MockClient.streaming((req, _) async => http.StreamedResponse(
          Stream.value(utf8.encode(jsonEncode({
            'results': [
              {'clientRef': 'a', 'outcome': 'ACCEPTED', 'eventId': 'evt-1'},
              {'clientRef': 'b', 'outcome': 'DUPLICATE',
               'errorCode': 'ATTENDANCE_ALREADY_MARKED'},
              {'clientRef': 'c', 'outcome': 'REJECTED', 'errorCode': 'GEOFENCE'},
            ],
          }))), 207)),
    );

    final out = await client.bulkSync('device-1', [mark('a'), mark('b'), mark('c')]);

    expect(out[0].accepted, isTrue);
    expect(out[0].eventId, 'evt-1');
    expect(out[1].accepted, isFalse);
    expect(out[1].errorCode, 'ATTENDANCE_ALREADY_MARKED');
    expect(out[2].accepted, isFalse);
    expect(out[2].errorCode, 'GEOFENCE');
  });

  test('a different batch gets a different key', () async {
    final keys = <String>[];
    final client = ApiClient(
      session: await signedIn(),
      baseUrl: 'https://example.invalid',
      httpClient: MockClient.streaming((req, _) async {
        keys.add(req.headers['Idempotency-Key']!);
        return http.StreamedResponse(
          Stream.value(utf8.encode('{"results":[]}')), 200);
      }),
    );

    await client.bulkSync('device-1', [mark('a')]);
    await client.bulkSync('device-1', [mark('c')]);

    expect(keys[0], isNot(keys[1]));
  });

  test('a 401 reports the session as lost, so the app can return to sign-in',
      () async {
    var lost = 0;
    final client = ApiClient(
      session: await signedIn(),
      baseUrl: 'https://example.invalid',
      httpClient: MockClient.streaming((req, _) async =>
          http.StreamedResponse(Stream.value(utf8.encode('{}')), 401)),
    )..onSessionLost = () => lost++;

    await expectLater(client.roster(), throwsA(isA<UnauthenticatedException>()));
    expect(lost, 1,
        reason: 'otherwise every screen shows "could not load" for ever');
  });
}
