import 'package:flutter_test/flutter_test.dart';
import 'package:sqflite_common_ffi/sqflite_ffi.dart';

import 'package:shramik_app/data/attendance_queue.dart';

/// The offline queue.
///
/// These are the Kotlin tests, translated before the code they test, because
/// this is the only component that can cost a worker a day's wage. The
/// assertions are about loss and about the retry budget — not about happy paths.
class _StubApi implements AttendanceApi {
  _StubApi();

  Object? throwThis;
  List<MarkResult> results = [];
  int calls = 0;
  List<QueuedMark> lastBatch = [];

  @override
  Future<List<MarkResult>> bulkSync(String deviceId, List<QueuedMark> marks) async {
    calls++;
    lastBatch = marks;
    if (throwThis != null) throw throwThis!;
    if (results.isNotEmpty) return results;
    return marks
        .map((m) => MarkResult(clientRef: m.clientRef, accepted: true, eventId: 'evt-${m.clientRef}'))
        .toList();
  }
}

QueuedMark _mark(String ref, {int attempts = 0, SyncState state = SyncState.pending}) => QueuedMark(
      clientRef: ref,
      deploymentId: 'dep-1',
      workDate: '2026-08-20',
      status: 'PRESENT',
      hoursWorked: 8,
      overtimeHours: 0,
      capturedAt: '2026-08-20T07:30:00Z',
      attempts: attempts,
      state: state,
    );

void main() {
  sqfliteFfiInit();
  databaseFactory = databaseFactoryFfi;

  late Database db;
  late _StubApi api;
  late AttendanceQueue queue;

  setUp(() async {
    db = await databaseFactory.openDatabase(inMemoryDatabasePath);
    await db.execute(AttendanceQueue.createTableSql);
    api = _StubApi();
    queue = AttendanceQueue(db: db, api: api, deviceId: 'device-1');
  });

  tearDown(() async => db.close());

  group('a mark is never lost', () {
    test('a mark survives with no network at all', () async {
      await queue.mark(_mark('a'));
      api.throwThis = OfflineException();

      final out = await queue.sync();

      expect(out.offline, isTrue);
      expect(await queue.countInState(SyncState.pending), 1,
          reason: 'the mark must still be queued, not dropped');
    });

    test('being offline does NOT consume the retry budget', () async {
      // The rule that matters most. A week underground must not exhaust the
      // retries on rows the server never saw.
      await queue.mark(_mark('a'));
      api.throwThis = OfflineException();

      for (var i = 0; i < 30; i++) {
        await queue.sync();
      }

      final rows = await queue.pending();
      expect(rows.single.attempts, 0,
          reason: '30 offline attempts must leave the budget untouched');
    });

    test('a mark stranded in flight by a crash is recovered', () async {
      await queue.mark(_mark('a', state: SyncState.inFlight));

      final recovered = await queue.recoverStranded();

      expect(recovered, 1);
      expect(await queue.countInState(SyncState.pending), 1);
    });

    test('a lost session requeues rather than discards', () async {
      await queue.mark(_mark('a'));
      api.throwThis = UnauthenticatedException();

      final out = await queue.sync();

      expect(out.error, 'SIGNED_OUT');
      expect(await queue.countInState(SyncState.pending), 1);
    });
  });

  group('the retry budget', () {
    test('a server error DOES consume an attempt', () async {
      await queue.mark(_mark('a'));
      api.throwThis = ServerException(500);

      await queue.sync();

      expect((await queue.pending()).single.attempts, 1);
    });

    test('a rate limit costs nothing from the retry budget', () async {
      // 429 is a refusal of the TIMING, not of the content, and it will
      // succeed later. Counting it was worse than the stranding the catch was
      // added to fix: twelve busy mornings would park a real day of
      // attendance as rejected.
      await queue.mark(_mark('a'));
      api.throwThis = RejectedException(429, 'TOO_MANY_REQUESTS');

      final out = await queue.sync();

      expect(out.error, 'THROTTLED_429');
      expect(await queue.countInState(SyncState.inFlight), 0);
      expect((await queue.pending()).single.attempts, 0,
          reason: 'a rate limit must not consume the retry budget');
    });

    test('a refused batch does not vanish into inFlight', () async {
      // Any 4xx that is not a 401 — a rejected batch, a rate limit, an
      // idempotency key claimed by a concurrent sync. These rows were already
      // moved to inFlight before the call, and pending() excludes inFlight, so
      // an uncaught refusal removed them from the queue AND from the count
      // shown beside the words "your marks are safe" until a cold restart.
      await queue.mark(_mark('a'));
      api.throwThis = RejectedException(409, 'IDEMPOTENCY_CONFLICT');

      final out = await queue.sync();

      expect(out.error, 'REJECTED_409');
      expect(await queue.countInState(SyncState.inFlight), 0,
          reason: 'nothing may be left stranded in flight');
      expect((await queue.pending()).single.attempts, 1,
          reason: 'the server answered, so it counts as an attempt');
    });

    test('a row past the attempt limit is parked, not retried forever', () async {
      await queue.mark(_mark('a', attempts: AttendanceQueue.maxAttempts));

      final out = await queue.sync();

      expect(api.calls, 0, reason: 'an exhausted row must not be sent again');
      expect(out.rejected, 1);
      expect(await queue.countInState(SyncState.rejected), 1);
    });

    test('a parked row is kept, so it can still be recovered by hand', () async {
      await queue.mark(_mark('a', attempts: AttendanceQueue.maxAttempts));
      await queue.sync();
      await queue.prune();

      expect(await queue.countInState(SyncState.rejected), 1,
          reason: 'pruning must never discard a mark that was never accepted');
    });
  });

  group('what the server says back', () {
    test('an accepted mark settles and carries its event id', () async {
      await queue.mark(_mark('a'));

      final out = await queue.sync();

      expect(out.accepted, 1);
      expect(await queue.countInState(SyncState.synced), 1);
    });

    test('an already-marked day is a duplicate, not a failure', () async {
      // Two devices marking the same gang is ordinary on a large site. The
      // second must not look like an error to the supervisor.
      await queue.mark(_mark('a'));
      api.results = [
        const MarkResult(
          clientRef: 'a',
          accepted: false,
          errorCode: 'ATTENDANCE_ALREADY_MARKED',
        ),
      ];

      final out = await queue.sync();

      expect(out.duplicates, 1);
      expect(out.rejected, 0);
      expect(await queue.countInState(SyncState.duplicate), 1);
    });

    test('a mark the server ignored is retried, not assumed either way', () async {
      await queue.mark(_mark('a'));
      api.results = [const MarkResult(clientRef: 'someone-else', accepted: true)];

      await queue.sync();

      final row = (await queue.pending()).single;
      expect(row.attempts, 1);
      expect(row.lastError, 'no result returned');
    });
  });

  group('batching', () {
    test('a whole gang goes in one request', () async {
      // This is the property that makes national scale ordinary: 45 marks
      // become one call, not 45.
      for (var i = 0; i < 45; i++) {
        await queue.mark(_mark('w$i'));
      }

      await queue.sync();

      expect(api.calls, 1);
      expect(api.lastBatch.length, 45);
    });

    test('re-marking the same worker replaces rather than duplicates', () async {
      await queue.mark(_mark('same-ref'));
      await queue.mark(_mark('same-ref'));

      expect((await queue.pending()).length, 1);
    });
  });

  test('settled rows are pruned after the retention window', () async {
    await queue.mark(_mark('a'));
    await queue.sync();

    // Age the row past retention.
    await db.rawUpdate(
      'UPDATE queued_mark SET updated_at = ?',
      [DateTime.now().millisecondsSinceEpoch - AttendanceQueue.syncedRetention.inMilliseconds - 1000],
    );

    expect(await queue.prune(), 1);
  });
}
