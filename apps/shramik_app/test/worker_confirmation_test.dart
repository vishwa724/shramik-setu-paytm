import 'package:flutter_test/flutter_test.dart';

import 'package:shramik_app/data/api_client.dart';

/// SRS R10 — the worker's own answer about his own day.
///
/// The tri-state matters more than anything else here: "not asked yet" is a
/// different fact from "asked, and he said no", and only the second is a
/// signal that something went wrong on a site.
void main() {
  WorkerDay day(Map<String, dynamic> extra) => WorkerDay.fromJson({
        'attendanceId': 'evt-1',
        'workDate': '2026-08-20',
        'status': 'PRESENT',
        'hoursWorked': 8,
        'overtimeHours': 0,
        'siteName': 'Dwarka Expressway Package 3',
        ...extra,
      });

  test('an unanswered day is null, not false', () {
    expect(day({}).workerConfirmed, isNull);
    expect(day({'workerConfirmed': null}).workerConfirmed, isNull);
  });

  test('a dispute survives parsing as a dispute', () {
    expect(day({'workerConfirmed': false}).workerConfirmed, isFalse);
    expect(day({'workerConfirmed': true}).workerConfirmed, isTrue);
  });

  test('hours arrive as numbers even when the server sends integers', () {
    final d = day({'hoursWorked': 4, 'overtimeHours': 2});
    expect(d.hoursWorked, 4.0);
    expect(d.overtimeHours, 2.0);
  });

  test('a missing site name does not crash the screen', () {
    // A worker holding a phone outside a site office is the worst possible
    // place to throw on a null.
    final d = WorkerDay.fromJson({'attendanceId': 'evt-2'});
    expect(d.siteName, '');
    expect(d.workDate, '');
  });
}
