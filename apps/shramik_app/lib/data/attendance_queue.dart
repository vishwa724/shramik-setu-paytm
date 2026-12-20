import 'dart:async';

import 'package:sqflite/sqflite.dart';

/// Where a queued mark stands.
///
/// Ported from the Kotlin implementation deliberately, state for state. The
/// queue is the only part of this application that can lose a worker a day's
/// wage, so it is the part that gets copied faithfully rather than reimagined.
enum SyncState { pending, inFlight, synced, duplicate, rejected }

class QueuedMark {
  QueuedMark({
    required this.clientRef,
    required this.deploymentId,
    required this.workDate,
    required this.status,
    required this.hoursWorked,
    required this.overtimeHours,
    required this.capturedAt,
    this.lat,
    this.lon,
    this.accuracyM,
    this.absenceReason,
    this.state = SyncState.pending,
    this.attempts = 0,
    this.lastError,
    this.eventId,
  });

  final String clientRef;
  final String deploymentId;
  final String workDate;
  final String status;
  final double hoursWorked;
  final double overtimeHours;
  final String capturedAt;
  final double? lat;
  final double? lon;
  final double? accuracyM;
  final String? absenceReason;
  final SyncState state;
  final int attempts;
  final String? lastError;
  final String? eventId;

  Map<String, Object?> toRow() => {
        'client_ref': clientRef,
        'deployment_id': deploymentId,
        'work_date': workDate,
        'status': status,
        'hours_worked': hoursWorked,
        'overtime_hours': overtimeHours,
        'captured_at': capturedAt,
        'lat': lat,
        'lon': lon,
        'accuracy_m': accuracyM,
        'absence_reason': absenceReason,
        'state': state.name,
        'attempts': attempts,
        'last_error': lastError,
        'event_id': eventId,
      };

  static QueuedMark fromRow(Map<String, Object?> r) => QueuedMark(
        clientRef: r['client_ref']! as String,
        deploymentId: r['deployment_id']! as String,
        workDate: r['work_date']! as String,
        status: r['status']! as String,
        hoursWorked: (r['hours_worked']! as num).toDouble(),
        overtimeHours: (r['overtime_hours']! as num).toDouble(),
        capturedAt: r['captured_at']! as String,
        lat: (r['lat'] as num?)?.toDouble(),
        lon: (r['lon'] as num?)?.toDouble(),
        accuracyM: (r['accuracy_m'] as num?)?.toDouble(),
        absenceReason: r['absence_reason'] as String?,
        state: SyncState.values.byName(r['state']! as String),
        attempts: (r['attempts']! as num).toInt(),
        lastError: r['last_error'] as String?,
        eventId: r['event_id'] as String?,
      );
}

/// What a sync attempt did. Distinguishes "no network" from "server said no",
/// because they are handled completely differently.
class SyncOutcome {
  const SyncOutcome({
    this.sent = 0,
    this.accepted = 0,
    this.duplicates = 0,
    this.rejected = 0,
    this.offline = false,
    this.error,
  });

  final int sent;
  final int accepted;
  final int duplicates;
  final int rejected;
  final bool offline;
  final String? error;
}

/// Result for one mark, as reported by the server.
class MarkResult {
  const MarkResult({required this.clientRef, required this.accepted, this.eventId, this.errorCode});
  final String clientRef;
  final bool accepted;
  final String? eventId;
  final String? errorCode;
}

/// Raised when the device has no usable connection.
class OfflineException implements Exception {}

/// Raised when the session is no longer valid.
class UnauthenticatedException implements Exception {}

/// Raised when the server answered, but unhappily.
/// The server understood the request and refused it.
///
/// Distinct from ServerException, which means the server failed. A refusal is
/// an answer: it will not succeed on retry unless something changes, so it
/// counts as an attempt and is eventually parked where a supervisor can see
/// it. Declared here rather than imported, because the queue owns the error
/// vocabulary it reacts to and ApiClient translates at the boundary.
class RejectedException implements Exception {
  RejectedException(this.status, this.errorCode);
  final int status;
  final String errorCode;

  /// True when repeating the same request could plausibly succeed.
  ///
  /// A rate limit is not a refusal of the content, it is a refusal of the
  /// timing, and it WILL succeed later. Charging it against the retry budget
  /// would park a real day of attendance as rejected after twelve busy
  /// mornings — worse than the stranding this class was added to fix.
  bool get retryable => status == 429 || status == 408;

  @override
  String toString() => 'rejected $status $errorCode';
}

class ServerException implements Exception {
  ServerException(this.status);
  final int status;
}

/// The transport, kept narrow so the queue can be tested without a socket.
abstract class AttendanceApi {
  Future<List<MarkResult>> bulkSync(String deviceId, List<QueuedMark> marks);
}

/// What the screens need from the queue.
///
/// Extracted so the widget layer can be tested without a database. SQLite is
/// real I/O and does not run inside the fake-async zone `testWidgets` uses, so
/// a screen that asks the queue for a count simply hangs — which is how the
/// first attempt at widget tests failed, on every single test, at pumpWidget.
///
/// The real implementation is [AttendanceQueue]; the queue's own behaviour is
/// covered by its thirteen tests against a real database.
abstract class AttendanceStore {
  /// Record a mark. Returns as soon as it is durable; the network is somebody
  /// else's problem.
  Future<void> mark(QueuedMark m);

  /// Attempt to send everything pending.
  Future<SyncOutcome> sync();

  Future<int> countInState(SyncState s);

  /// Rows left in flight by a crash go back to pending.
  Future<int> recoverStranded();

  Future<List<QueuedMark>> pending();

  Future<int> prune();
}

/// The offline attendance queue.
///
/// One rule governs everything here: a mark that a supervisor made must never
/// be lost. Not when the app is killed mid-sync, not when the site has no
/// signal for a week, not when the server is having a bad afternoon.
class AttendanceQueue implements AttendanceStore {
  AttendanceQueue({required this.db, required this.api, required this.deviceId});

  final Database db;
  final AttendanceApi api;
  final String deviceId;

  /// One request per gang, not per worker. This is why national load is
  /// measured in hundreds of writes a second and not thousands.
  static const int batchSize = 200;

  /// After this many genuine rejections a row is parked for a human rather
  /// than retried forever.
  static const int maxAttempts = 12;

  /// Synced rows are kept briefly so a supervisor can see what happened.
  static const Duration syncedRetention = Duration(days: 3);

  static const String createTableSql = '''
    CREATE TABLE IF NOT EXISTS queued_mark (
      client_ref     TEXT PRIMARY KEY,
      deployment_id  TEXT NOT NULL,
      work_date      TEXT NOT NULL,
      status         TEXT NOT NULL,
      hours_worked   REAL NOT NULL,
      overtime_hours REAL NOT NULL,
      captured_at    TEXT NOT NULL,
      lat            REAL,
      lon            REAL,
      accuracy_m     REAL,
      absence_reason TEXT,
      state          TEXT NOT NULL,
      attempts       INTEGER NOT NULL DEFAULT 0,
      last_error     TEXT,
      event_id       TEXT,
      updated_at     INTEGER NOT NULL
    )
  ''';

  int _now() => DateTime.now().millisecondsSinceEpoch;

  /// Record a mark. Returns immediately; the network is somebody else's
  /// problem. A repeated mark for the same worker and day replaces the
  /// earlier one rather than creating a second.
  @override
  Future<void> mark(QueuedMark m) async {
    await db.insert(
      'queued_mark',
      {...m.toRow(), 'updated_at': _now()},
      conflictAlgorithm: ConflictAlgorithm.replace,
    );
  }

  @override
  Future<List<QueuedMark>> pending() async {
    final rows = await db.query(
      'queued_mark',
      where: 'state = ?',
      whereArgs: [SyncState.pending.name],
      orderBy: 'updated_at',
      limit: batchSize,
    );
    return rows.map(QueuedMark.fromRow).toList();
  }

  @override
  Future<int> countInState(SyncState s) async {
    final r = await db.rawQuery(
      'SELECT count(*) AS n FROM queued_mark WHERE state = ?',
      [s.name],
    );
    return (r.first['n']! as num).toInt();
  }

  /// Rows left IN FLIGHT because the app died mid-sync are not lost — they go
  /// back to pending. Without this a force-quit at the wrong moment silently
  /// strands a day's attendance.
  @override
  Future<int> recoverStranded() async {
    return db.update(
      'queued_mark',
      {'state': SyncState.pending.name, 'updated_at': _now()},
      where: 'state = ?',
      whereArgs: [SyncState.inFlight.name],
    );
  }

  Future<void> _setState(Iterable<String> refs, SyncState s) async {
    if (refs.isEmpty) return;
    final marks = List.filled(refs.length, '?').join(',');
    await db.rawUpdate(
      'UPDATE queued_mark SET state = ?, updated_at = ? WHERE client_ref IN ($marks)',
      [s.name, _now(), ...refs],
    );
  }

  Future<void> _fail(String ref, String reason) async {
    await db.rawUpdate(
      'UPDATE queued_mark SET state = ?, attempts = attempts + 1, last_error = ?, '
      'updated_at = ? WHERE client_ref = ?',
      [SyncState.pending.name, reason, _now(), ref],
    );
  }

  Future<void> _settle(String ref, SyncState s, String? eventId) async {
    await db.update(
      'queued_mark',
      {'state': s.name, 'event_id': eventId, 'updated_at': _now()},
      where: 'client_ref = ?',
      whereArgs: [ref],
    );
  }

  /// Attempt to send everything pending.
  @override
  Future<SyncOutcome> sync() async {
    final batch = await pending();
    if (batch.isEmpty) return const SyncOutcome();

    final sendable = batch.where((m) => m.attempts < maxAttempts).toList();
    final exhausted = batch.where((m) => m.attempts >= maxAttempts).toList();

    // Parked, not deleted. A supervisor can still see them and a support
    // process can still recover them.
    await _setState(exhausted.map((m) => m.clientRef), SyncState.rejected);
    if (sendable.isEmpty) {
      return SyncOutcome(rejected: exhausted.length);
    }

    await _setState(sendable.map((m) => m.clientRef), SyncState.inFlight);

    late final List<MarkResult> results;
    try {
      results = await api.bulkSync(deviceId, sendable);
    } on OfflineException {
      // Expected on a site. Put everything back and try later, and do NOT
      // count this as an attempt — a week underground would otherwise exhaust
      // the retry budget on rows the server never even saw.
      await _setState(sendable.map((m) => m.clientRef), SyncState.pending);
      return const SyncOutcome(offline: true);
    } on UnauthenticatedException {
      await _setState(sendable.map((m) => m.clientRef), SyncState.pending);
      return const SyncOutcome(error: 'SIGNED_OUT');
    } on ServerException catch (e) {
      // The server answered badly. This IS an attempt: something is wrong
      // with the request or the server, and repeating it forever helps nobody.
      for (final m in sendable) {
        await _fail(m.clientRef, 'server ${e.status}');
      }
      return SyncOutcome(sent: sendable.length, error: 'SERVER_${e.status}');
    } on RejectedException catch (e) {
      if (e.retryable) {
        // Timing, not content. Treated exactly like being offline: back to
        // pending, and the attempt is NOT spent.
        await _setState(sendable.map((m) => m.clientRef), SyncState.pending);
        return SyncOutcome(error: 'THROTTLED_${e.status}');
      }
      // Any other 4xx: a rejected batch, a rate limit, an idempotency key
      // claimed by a concurrent sync. These rows were already moved to
      // inFlight, and pending() does not see inFlight — so without this they
      // vanished from the queue AND from the count beside the words "your
      // marks are safe", until the app was restarted cold.
      //
      // Counted as an attempt, like a 5xx: the server answered, and it said
      // no. Twelve of those park the row as rejected where a supervisor can
      // still see it.
      for (final m in sendable) {
        await _fail(m.clientRef, 'rejected ${e.status} ${e.errorCode}');
      }
      return SyncOutcome(sent: sendable.length, error: 'REJECTED_${e.status}');
    }

    final byRef = {for (final r in results) r.clientRef: r};
    var accepted = 0, duplicates = 0, rejected = 0;

    for (final m in sendable) {
      final r = byRef[m.clientRef];
      if (r == null) {
        // Sent, but the server said nothing about it. Retry rather than
        // assume either outcome.
        await _fail(m.clientRef, 'no result returned');
        continue;
      }
      if (r.accepted) {
        await _settle(m.clientRef, SyncState.synced, r.eventId);
        accepted++;
      } else if (r.errorCode == 'ATTENDANCE_ALREADY_MARKED') {
        // Not a failure. The day is recorded; this device simply did not know.
        await _settle(m.clientRef, SyncState.duplicate, null);
        duplicates++;
      } else {
        await _fail(m.clientRef, r.errorCode ?? 'rejected');
        rejected++;
      }
    }

    return SyncOutcome(
      sent: sendable.length,
      accepted: accepted,
      duplicates: duplicates,
      rejected: rejected + exhausted.length,
    );
  }

  /// Housekeeping. Settled rows are dropped after the retention window; a
  /// parked row is never dropped automatically.
  @override
  Future<int> prune() async {
    final cutoff = _now() - syncedRetention.inMilliseconds;
    return db.delete(
      'queued_mark',
      where: 'state IN (?, ?) AND updated_at < ?',
      whereArgs: [SyncState.synced.name, SyncState.duplicate.name, cutoff],
    );
  }
}
