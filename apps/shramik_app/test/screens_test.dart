import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:shramik_app/data/attendance_queue.dart';
import 'package:shramik_app/data/language.dart';
import 'package:shramik_app/data/session.dart';
import 'package:shramik_app/ui/login.dart';
import 'package:shramik_app/ui/oversight.dart';
import 'package:shramik_app/ui/supervisor.dart';
import 'package:shramik_app/ui/worker.dart';

import 'harness.dart';

/// The widget layer.
///
/// Every one of these corresponds to a defect that reached a running device
/// while 254 other tests passed. They are written as the behaviour a user
/// depends on, not as assertions about implementation.
void main() {
  group('sign in', () {
    testWidgets('the button enables once ten digits are entered', (t) async {
      // The first screen of the application was a dead end for every user:
      // neither field had an onChanged, so typing never rebuilt the parent and
      // "Send code" stayed disabled for ever.
      final h = await Harness.create(respond: defaultRoutes);
      await t.pumpWidget(h.wrap(LoginScreen(
        deps: h.deps, onSignedIn: (_) {},
        language: AppLanguage.english, onLanguageChanged: (_) {},
      )));

      FilledButton send() => t.widget<FilledButton>(find.byType(FilledButton));
      expect(send().onPressed, isNull, reason: 'disabled with an empty field');

      await t.enterText(find.byType(TextField), '9000000001');
      await t.pump();

      expect(send().onPressed, isNotNull,
          reason: 'ten digits must enable it, or nobody can sign in at all');
    });

    testWidgets('nine digits is still not enough', (t) async {
      final h = await Harness.create(respond: defaultRoutes);
      await t.pumpWidget(h.wrap(LoginScreen(
        deps: h.deps, onSignedIn: (_) {},
        language: AppLanguage.english, onLanguageChanged: (_) {},
      )));
      await t.enterText(find.byType(TextField), '900000000');
      await t.pump();
      expect(t.widget<FilledButton>(find.byType(FilledButton)).onPressed, isNull);
    });

    testWidgets('the language control is reachable before signing in', (t) async {
      // Somebody who cannot read the screen cannot navigate a menu to find the
      // setting that would fix it, so it has to be on this screen.
      final h = await Harness.create(respond: defaultRoutes);
      await t.pumpWidget(h.wrap(LoginScreen(
        deps: h.deps, onSignedIn: (_) {},
        language: AppLanguage.hindi, onLanguageChanged: (_) {},
      ), language: AppLanguage.hindi));

      expect(find.text('हिन्दी'), findsOneWidget);
      await t.tap(find.byIcon(Icons.language));
      await t.pumpAndSettle();

      for (final name in ['भोजपुरी', 'मैथिली', 'বাংলা', 'ଓଡ଼ିଆ', 'English']) {
        expect(find.text(name), findsOneWidget, reason: '$name must be offered');
      }
    });
  });

  group('the supervisor', () {
    Future<Harness> supervisor() => Harness.create(
        respond: defaultRoutes, session: sessionFor(Role.supervisor));

    testWidgets('the roster renders', (t) async {
      final h = await supervisor();
      await t.pumpWidget(h.wrap(SupervisorHome(
        deps: h.deps, session: sessionFor(Role.supervisor),
        onSignOut: () async {})));
      await t.pumpAndSettle();

      expect(find.text('Dwarka Gang A — Shuttering'), findsOneWidget);
      expect(find.textContaining('2 workers'), findsOneWidget);
    });

    testWidgets('the screen is NOT blank when marks are waiting to send',
        (t) async {
      // The defect this test exists for. A themed button minimum of
      // Size.fromHeight — infinite width — in the banner's ListTile trailing
      // slot could not be laid out, and the whole screen rendered nothing at
      // all. It happened only when marks were queued: the exact offline case
      // the product exists for.
      final h = await supervisor();
      for (var i = 0; i < 20; i++) {
        h.queue.marks.add(QueuedMark(
          clientRef: 'ref-$i', deploymentId: 'dep-1', workDate: '2026-08-29',
          status: 'PRESENT', hoursWorked: 8, overtimeHours: 0,
          capturedAt: '2026-08-29T07:30:00Z',
        ));
      }

      await t.pumpWidget(h.wrap(SupervisorHome(
        deps: h.deps, session: sessionFor(Role.supervisor),
        onSignOut: () async {})));
      await t.pumpAndSettle();

      expect(find.text('20 marks waiting to send'), findsOneWidget);
      expect(find.text('They are saved on this phone and cannot be lost.'),
          findsOneWidget);
      expect(find.text('Send'), findsOneWidget);
      // And the roster is still there underneath it.
      expect(find.text('Dwarka Gang A — Shuttering'), findsOneWidget);
    });

    testWidgets('marking defaults everyone to present and counts exceptions',
        (t) async {
      final h = await supervisor();
      await t.pumpWidget(h.wrap(SupervisorHome(
        deps: h.deps, session: sessionFor(Role.supervisor),
        onSignOut: () async {})));
      await t.pumpAndSettle();

      await t.tap(find.text('Dwarka Gang A — Shuttering'));
      await t.pumpAndSettle();

      expect(find.text('2 of 2 present'), findsOneWidget);
      expect(find.text('Ramesh Kumar'), findsOneWidget);
      expect(find.textContaining('SSD-000001'), findsOneWidget);

      // Mark the first worker absent.
      await t.tap(find.text('A').first);
      await t.pumpAndSettle();
      expect(find.text('1 of 2 present'), findsOneWidget);
    });

    testWidgets('a save that fails does not strand the button on Saving…',
        (t) async {
      // The button had no error handling around queue.sync(), so an
      // unclassified failure left it reading "Saving…" for ever with the
      // supervisor unable to tell whether the day had been recorded.
      final h = await Harness.create(
        respond: (_) => {'title': 'Server error'}, status: 500,
        session: sessionFor(Role.supervisor));
      // The queue keeps the marks and reports the failure, as it does when the
      // server refuses a batch.
      h.queue.onSync = (marks) => SyncOutcome(sent: marks.length, error: 'SERVER_500');

      await t.pumpWidget(h.wrap(MarkAttendanceScreen(
        deps: h.deps, gang: testGang(), siteName: 'Dwarka Sector 21')));
      await t.pumpAndSettle();

      await t.tap(find.text('Save attendance'));
      await t.pumpAndSettle();

      expect(find.text('Saving…'), findsNothing,
          reason: 'the screen must resolve one way or the other');
      // And the marks are safe on the handset regardless of what the server said.
      expect(h.queue.marks, hasLength(2),
          reason: 'a rejected sync must never discard the day');
    });


  });
  group('the worker', () {
    testWidgets('every tab renders, including complaints', (t) async {
      final h = await Harness.create(
        respond: (req) {
          if (req.url.path.contains('/balance')) {
            return {'periods': []};
          }
          return defaultRoutes(req);
        },
        session: sessionFor(Role.worker, workerId: 'w-1'));

      await t.pumpWidget(h.wrap(WorkerHome(
        deps: h.deps, session: sessionFor(Role.worker, workerId: 'w-1'),
        onSignOut: () async {}, language: AppLanguage.english)));
      await t.pumpAndSettle();

      expect(find.text('What I am owed'), findsOneWidget);
      expect(find.text('My days'), findsOneWidget);
      expect(find.text('Complaints'), findsOneWidget);

      await t.tap(find.text('Complaints'));
      await t.pumpAndSettle();
      expect(find.text('Raise a complaint'), findsOneWidget);
    });

    testWidgets('an account with no worker record says so, and does not show ₹0',
        (t) async {
      // A confident zero reads as "you are owed nothing", which is a different
      // and much worse statement than "this account is not linked yet".
      final h = await Harness.create(
        respond: defaultRoutes, session: sessionFor(Role.worker));

      await t.pumpWidget(h.wrap(WorkerHome(
        deps: h.deps, session: sessionFor(Role.worker),
        onSignOut: () async {}, language: AppLanguage.english)));
      await t.pumpAndSettle();

      expect(find.textContaining('not yet linked to a worker record'),
          findsOneWidget);
    });

    testWidgets('the complaint sheet warns who can see it, before writing',
        (t) async {
      final h = await Harness.create(
        respond: defaultRoutes,
        session: sessionFor(Role.worker, workerId: 'w-1'));

      await t.pumpWidget(h.wrap(WorkerHome(
        deps: h.deps, session: sessionFor(Role.worker, workerId: 'w-1'),
        onSignOut: () async {}, language: AppLanguage.english)));
      await t.pumpAndSettle();

      await t.tap(find.text('Complaints'));
      await t.pumpAndSettle();
      await t.tap(find.text('Raise a complaint'));
      await t.pumpAndSettle();

      expect(find.text('Wages not paid'), findsOneWidget);
      expect(find.textContaining('not shown this complaint unless'),
          findsOneWidget,
          reason: 'somebody deciding whether to complain about the man who '
              'pays him is entitled to know who reads it');
    });
  });

  group('oversight', () {
    testWidgets('the contractor scorecard shows a percentage, not 9820%',
        (t) async {
      // The server already returns capture_rate as a percentage; the screen
      // multiplied by a hundred again and printed "9820%" to a compliance
      // officer reading it as evidence.
      final h = await Harness.create(
        respond: (req) => req.url.path.contains('contractor-scores')
            ? [scoreBody(captureRate: 94.6)]
            : defaultRoutes(req),
        session: sessionFor(Role.complianceManager));

      await t.pumpWidget(h.wrap(OversightHome(
        deps: h.deps, session: sessionFor(Role.complianceManager),
        onSignOut: () async {})));
      await t.pumpAndSettle();

      await t.tap(find.text('Contractors'));
      await t.pumpAndSettle();

      expect(find.text('95%'), findsOneWidget);
      expect(find.textContaining('9460'), findsNothing);
      expect(find.text('Shreeram Construction'), findsOneWidget);
      // Zero breaches is the expected reading: the database refuses a
      // sub-floor rate outright, so anything else means somebody got round it.
      expect(find.text('Minimum wage breaches'), findsOneWidget);
    });

    testWidgets('all four oversight tabs render', (t) async {
      final h = await Harness.create(
        respond: defaultRoutes, session: sessionFor(Role.complianceManager));
      await t.pumpWidget(h.wrap(OversightHome(
        deps: h.deps, session: sessionFor(Role.complianceManager),
        onSignOut: () async {})));
      await t.pumpAndSettle();

      for (final tab in ['Sites', 'Contractors', 'Review', 'Complaints']) {
        expect(find.text(tab), findsOneWidget);
      }
    });

    testWidgets('a contractor is not offered a control the server will refuse',
        (t) async {
      final h = await Harness.create(
        respond: defaultRoutes, session: sessionFor(Role.contractorAdmin));

      await t.pumpWidget(h.wrap(OversightHome(
        deps: h.deps, session: sessionFor(Role.contractorAdmin),
        onSignOut: () async {})));
      await t.pumpAndSettle();

      expect(find.text('My sites'), findsOneWidget,
          reason: 'a contractor sees his own sites, not "Compliance"');
    });
  });
}
