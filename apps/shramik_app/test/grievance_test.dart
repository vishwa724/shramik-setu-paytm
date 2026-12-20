import 'package:flutter_test/flutter_test.dart';

import 'package:shramik_app/data/api_client.dart';

/// Grievances, on the client side.
///
/// The one thing the app must never get wrong is who the complaint has been
/// shown to. A worker deciding whether to complain about the man who pays him
/// is entitled to a correct answer, and a card that says "not shown to the
/// contractor" when it has been is worse than saying nothing.
void main() {
  Grievance g(Map<String, dynamic> extra) => Grievance.fromJson({
        'id': 'gr-1',
        'reference': 'SS-26-000042',
        'category': 'WAGE_NOT_PAID',
        'status': 'OPEN',
        'createdAt': '2026-08-20T09:00:00Z',
        'workerName': 'Ramesh Yadav',
        'shramikId': 'SS-000123',
        'siteName': 'Dwarka Expressway Package 3',
        'description': 'Six days worked in July and nothing has been paid.',
        ...extra,
      });

  group('disclosure', () {
    test('defaults to NOT shown when the server says nothing', () {
      // Fail closed. If the field is ever dropped from a response, the app must
      // not tell a worker his complaint is private when it is not — and it must
      // not claim it has been disclosed when it has not.
      expect(Grievance.fromJson({'id': 'x'}).disclosedToContractor, isFalse);
      expect(g({}).disclosedToContractor, isFalse);
    });

    test('reports disclosure once the server sets it', () {
      expect(g({'disclosedToContractor': true}).disclosedToContractor, isTrue);
    });
  });

  group('status', () {
    test('open covers everything still being worked on', () {
      expect(g({'status': 'OPEN'}).isOpen, isTrue);
      expect(g({'status': 'ACKNOWLEDGED'}).isOpen, isTrue);
      expect(g({'status': 'IN_PROGRESS'}).isOpen, isTrue);
    });

    test('a closed grievance is not open, whichever way it closed', () {
      // Withdrawal and rejection are closed too. A withdraw button on a
      // withdrawn complaint is a request the server will refuse.
      expect(g({'status': 'RESOLVED'}).isOpen, isFalse);
      expect(g({'status': 'REJECTED'}).isOpen, isFalse);
      expect(g({'status': 'WITHDRAWN'}).isOpen, isFalse);
    });

    test('an unrecognised status is not treated as open', () {
      expect(g({'status': 'SOMETHING_NEW'}).isOpen, isFalse);
    });
  });

  group('the recording', () {
    test('presence is reported without the reference itself', () {
      // Fetching audio is a separate, separately-audited request. The list
      // response carries only the fact that there is one.
      final withAudio = g({'hasAudio': true});
      expect(withAudio.hasAudio, isTrue);
      expect(g({}).hasAudio, isFalse);
    });
  });

  group('history', () {
    test('parses each step with who and when', () {
      final withHistory = g({
        'history': [
          {'at': '2026-08-20T09:00:00Z', 'toStatus': 'OPEN'},
          {
            'at': '2026-08-21T11:00:00Z',
            'fromStatus': 'OPEN',
            'toStatus': 'ACKNOWLEDGED',
            'note': 'Payroll asked to confirm the July cycle',
            'actorName': 'Anjali Sharma',
          },
        ],
      });
      expect(withHistory.history, hasLength(2));
      expect(withHistory.history.first.fromStatus, isNull);
      expect(withHistory.history.last.actorName, 'Anjali Sharma');
    });

    test('a grievance with no history still renders', () {
      expect(g({}).history, isEmpty);
    });
  });

  group('categories', () {
    test('every category has a wire name the server accepts', () {
      const known = {
        'WAGE_NOT_PAID', 'WAGE_UNDERPAID', 'UNEXPLAINED_DEDUCTION',
        'ATTENDANCE_WRONG', 'UNSAFE_CONDITIONS', 'HARASSMENT',
        'DOCUMENT_WITHHELD', 'OTHER',
      };
      expect(GrievanceCategory.values.map((c) => c.wire).toSet(), known);
    });

    test('an unknown category from the server does not become blank', () {
      // Rendering nothing where a complaint's subject belongs is how a
      // complaint quietly disappears from a queue.
      expect(g({'category': 'SOMETHING_NEW'}).category, 'SOMETHING_NEW');
    });
  });

  test('the reference survives intact — it is the only handle a worker has', () {
    expect(g({}).reference, 'SS-26-000042');
  });
}
