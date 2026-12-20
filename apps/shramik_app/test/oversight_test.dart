import 'package:flutter_test/flutter_test.dart';

import 'package:shramik_app/data/api_client.dart';

/// The contractor and employer surfaces.
///
/// These screens are read almost entirely as evidence — a number here becomes
/// a question put to a contractor. The tests are about what the numbers mean
/// when the server is vague, not about layout.
void main() {
  group('contractor scorecard', () {
    ContractorScore score(Map<String, dynamic> extra) => ContractorScore.fromJson({
          'contractorId': 'c-1',
          'contractorName': 'Bharat Infra Services',
          'score': 72,
          'activeWorkers': 48,
          'captureRate': 96,
          'flaggedMarks': 3,
          'unreviewedFlags': 1,
          'minWageBreaches': 0,
          'workersWithoutInduction': 2,
          ...extra,
        });

    test('a licence-less contractor is readable, not a crash', () {
      // Operating without a licence is itself the finding. It must render.
      expect(score({}).licenceNumber, isNull);
      expect(score({}).licenceExpiry, isNull);
    });

    test('a capture rate arrives as a PERCENTAGE, already multiplied', () {
      // This test previously asserted the opposite and was wrong: the server's
      // contractor_compliance_score already multiplies by a hundred, and the
      // screen multiplied again, rendering "9460%" to a compliance officer.
      // The contract is the server's, so the test follows it.
      expect(score({'captureRate': 94.6}).captureRate, closeTo(94.6, 1e-9));
      expect(score({}).captureRate, closeTo(96, 1e-9));
    });

    test('worst-first ordering puts the exposure at the top', () {
      final list = [
        score({'contractorId': 'good', 'score': 91}),
        score({'contractorId': 'bad', 'score': 41}),
        score({'contractorId': 'middling', 'score': 68}),
      ]..sort((a, b) => a.score.compareTo(b.score));

      expect(list.map((c) => c.contractorId), ['bad', 'middling', 'good']);
    });

    test('a missing count reads as zero rather than throwing', () {
      final c = ContractorScore.fromJson({
        'contractorId': 'c-2',
        'contractorName': 'New vendor',
      });
      expect(c.activeWorkers, 0);
      expect(c.minWageBreaches, 0);
      expect(c.score, 0);
    });
  });

  group('the review queue', () {
    FlaggedDay flag(Map<String, dynamic> extra) => FlaggedDay.fromJson({
          'id': 'evt-1',
          'workDate': '2026-08-20',
          'workerName': 'Ramesh Yadav',
          'shramikId': 'SS-000123',
          'contractorName': 'Bharat Infra Services',
          'siteName': 'Dwarka Expressway Package 3',
          'status': 'PRESENT',
          'anomalyFlags': ['OUTSIDE_GEOFENCE'],
          'explanations': ['marked 4 km from the site — the worker may have been sent elsewhere'],
          ...extra,
        });

    test('the explanation comes from the server, not from the app', () {
      // The wording is what a compliance officer acts on. It is written and
      // tested in one place, and the app must not paraphrase it.
      expect(flag({}).explanations.single, contains('4 km from the site'));
    });

    test('a worker dispute is distinguishable from an unanswered day', () {
      expect(flag({}).workerConfirmed, isNull);
      expect(flag({'workerConfirmed': false}).workerConfirmed, isFalse);
      expect(flag({'workerConfirmed': true}).workerConfirmed, isTrue);
    });

    test('an already-reviewed day carries its outcome', () {
      expect(flag({'reviewOutcome': 'SUSPECTED_FRAUD'}).reviewOutcome, 'SUSPECTED_FRAUD');
      expect(flag({}).reviewOutcome, isNull);
    });

    test('a flag with no explanation still renders', () {
      final f = FlaggedDay.fromJson({'id': 'evt-2'});
      expect(f.explanations, isEmpty);
      expect(f.anomalyFlags, isEmpty);
      expect(f.workerName, '');
    });
  });

  group('sites', () {
    test('a site with no district is still a site', () {
      final s = SiteSummary.fromJson({'id': 's-1', 'name': 'Yard 4', 'status': 'ACTIVE'});
      expect(s.district, isNull);
      expect(s.activeWorkers, 0);
    });

    test('headcount defaults to zero rather than to nothing', () {
      // A blank where a number belongs reads as "no data"; a zero reads as
      // "nobody came in". Only one of those is a fact this system can assert,
      // and it is the one the server actually sends.
      final h = Headcount.fromJson({});
      expect(h.presentToday, 0);
      expect(h.deployedCount, 0);
      expect(h.flaggedToday, 0);
      expect(h.inductionPending, 0);
    });
  });
}
