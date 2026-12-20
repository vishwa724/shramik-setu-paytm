import 'package:flutter/material.dart';

import '../data/api_client.dart';
import '../data/attendance_queue.dart';
import '../data/language.dart';
import '../data/session.dart';
import '../l10n/app_localizations.dart';
import '../main.dart';
import 'grievance.dart';
import 'theme.dart';

/// Rupees, from paise, for someone who may not read.
///
/// Never a float. The ledger is integer paise end to end; this formats that
/// integer and does no arithmetic of its own beyond the split.
String rupees(int paise) {
  final neg = paise < 0;
  final v = paise.abs();
  final whole = v ~/ 100;
  final frac = v % 100;

  // Indian grouping: last three digits, then pairs. 1234567 → 12,34,567.
  final s = whole.toString();
  final buf = StringBuffer();
  if (s.length <= 3) {
    buf.write(s);
  } else {
    final head = s.substring(0, s.length - 3);
    final tail = s.substring(s.length - 3);
    final parts = <String>[];
    var rest = head;
    while (rest.length > 2) {
      parts.insert(0, rest.substring(rest.length - 2));
      rest = rest.substring(0, rest.length - 2);
    }
    if (rest.isNotEmpty) parts.insert(0, rest);
    buf..write(parts.join(','))..write(',')..write(tail);
  }
  return '${neg ? '-' : ''}₹$buf.${frac.toString().padLeft(2, '0')}';
}

/// The worker's own screen: what he is owed, and what the record says he did.
///
/// Two tabs and nothing else. Every extra control here is a control that has to
/// be explained to someone standing in a queue outside a site office.
class WorkerHome extends StatefulWidget {
  const WorkerHome({
    super.key,
    required this.deps,
    required this.session,
    required this.onSignOut,
    required this.language,
  });
  final Deps deps;
  final Session session;
  final Future<void> Function() onSignOut;
  final AppLanguage language;

  @override
  State<WorkerHome> createState() => _WorkerHomeState();
}

class _WorkerHomeState extends State<WorkerHome> {
  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    return DefaultTabController(
      length: 3,
      child: Scaffold(
        appBar: AppBar(
          title: Text(t.myWages),
          actions: [TextButton(
            onPressed: widget.onSignOut,
            child: Text(t.signOut, style: const TextStyle(color: Colors.white)),
          )],
          bottom: TabBar(
            labelColor: Colors.white,
            unselectedLabelColor: Colors.white70,
            indicatorColor: kMarigold,
            tabs: [
              Tab(text: t.tabOwed),
              Tab(text: t.tabMyDays),
              Tab(text: t.tabComplaints),
            ],
          ),
        ),
        body: TabBarView(
          children: [
            _WagesTab(deps: widget.deps, session: widget.session),
            _DaysTab(deps: widget.deps),
            WorkerGrievanceTab(deps: widget.deps, language: widget.language),
          ],
        ),
      ),
    );
  }
}

class _WagesTab extends StatefulWidget {
  const _WagesTab({required this.deps, required this.session});
  final Deps deps;
  final Session session;

  @override
  State<_WagesTab> createState() => _WagesTabState();
}

class _WagesTabState extends State<_WagesTab> {
  List<WagePeriod> _periods = [];
  bool _loading = true;
  String Function(AppLocalizations)? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    final id = widget.session.workerId;
    if (id == null) {
      // A signed-in account with no worker record attached. Say so plainly
      // rather than showing a confident zero, which would look like a wage of
      // nothing rather than a record that is not linked.
      setState(() {
        _loading = false;
        _error = (t) => t.accountNotLinked;
      });
      return;
    }
    try {
      final p = await widget.deps.api.wageBalance(id);
      if (mounted) setState(() => _periods = p);
    } on OfflineException {
      if (mounted) setState(() => _error = (t) => t.noInternet);
    } catch (_) {
      if (mounted) setState(() => _error = (t) => t.couldNotLoadWages);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());

    final t = AppLocalizations.of(context);
    final owed = _periods.fold<int>(0, (a, p) => a + p.netPayablePaise);

    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_error!(t), style: const TextStyle(color: kBrick)),
            ),

          // The one number the worker came for, before anything else.
          Card(
            color: kTeal,
            child: Padding(
              padding: const EdgeInsets.symmetric(vertical: 26, horizontal: 18),
              child: Column(
                children: [
                  Text(t.owedToYou,
                      style: const TextStyle(color: Colors.white70, fontSize: 15)),
                  const SizedBox(height: 6),
                  Text(rupees(owed),
                      style: const TextStyle(
                          color: Colors.white, fontSize: 38, fontWeight: FontWeight.w700)),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),

          if (_periods.isEmpty && _error == null)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(t.noWagePeriods, textAlign: TextAlign.center),
            ),

          for (final p in _periods)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(p.wagePeriod, style: Theme.of(context).textTheme.titleMedium),
                    const SizedBox(height: 10),
                    _row(t.earned, rupees(p.grossEarnedPaise)),
                    // Every rupee taken off is named. An unexplained deduction
                    // is the oldest trick in this trade.
                    _row(t.deductions, '− ${rupees(p.deductionsPaise)}'),
                    _row(t.advancesTaken, '− ${rupees(p.advanceOutstandingPaise)}'),
                    _row(t.alreadyPaid, '− ${rupees(p.settledPaise)}'),
                    const Divider(height: 22),
                    _row(t.stillOwed, rupees(p.netPayablePaise), bold: true),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _row(String label, String value, {bool bold = false}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 3),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(label, style: TextStyle(fontWeight: bold ? FontWeight.w700 : FontWeight.w400)),
            Text(value,
                style: TextStyle(
                    fontWeight: bold ? FontWeight.w700 : FontWeight.w400,
                    fontSize: bold ? 18 : 15)),
          ],
        ),
      );
}

/// SRS R10 — the worker's own confirmation of his own days.
///
/// This is the counter-record. Where an attendance system has only the
/// supervisor's word, a day can be sold, invented or quietly removed and
/// nothing in the data disagrees. Here the worker disagrees, in the record,
/// at the time — and a dispute is a first-class answer, not an error path.
class _DaysTab extends StatefulWidget {
  const _DaysTab({required this.deps});
  final Deps deps;

  @override
  State<_DaysTab> createState() => _DaysTabState();
}

class _DaysTabState extends State<_DaysTab> {
  List<WorkerDay> _days = [];
  bool _loading = true;
  String Function(AppLocalizations)? _error;
  final Set<String> _busy = {};

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final d = await widget.deps.api.myDays();
      if (mounted) setState(() => _days = d);
    } on OfflineException {
      if (mounted) setState(() => _error = (t) => t.noInternet);
    } catch (_) {
      if (mounted) setState(() => _error = (t) => t.couldNotLoadDays);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _answer(WorkerDay d, bool confirmed) async {
    final t = AppLocalizations.of(context);
    setState(() => _busy.add(d.attendanceId));
    try {
      await widget.deps.api.confirmAttendance(d.attendanceId, d.workDate, confirmed: confirmed);
      await _load();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(confirmed ? t.dayConfirmedThanks : t.disputeRecorded),
      ));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(t.couldNotSendTryAgain)),
      );
    } finally {
      if (mounted) setState(() => _busy.remove(d.attendanceId));
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());

    final t = AppLocalizations.of(context);
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Padding(
            padding: const EdgeInsets.only(bottom: 12),
            child: Text(t.checkDaysAreRight),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_error!(t), style: const TextStyle(color: kBrick)),
            ),
          if (_days.isEmpty && _error == null)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(t.noDaysRecorded, textAlign: TextAlign.center),
            ),
          for (final d in _days) _dayCard(d, t),
        ],
      ),
    );
  }

  Widget _dayCard(WorkerDay d, AppLocalizations t) {
    final busy = _busy.contains(d.attendanceId);
    final answered = d.workerConfirmed != null;

    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(d.workDate, style: Theme.of(context).textTheme.titleMedium),
                Text(_statusLabel(d.status, t),
                    style: TextStyle(color: _statusColour(d.status), fontWeight: FontWeight.w600)),
              ],
            ),
            const SizedBox(height: 2),
            Text('${d.siteName} · ${_hours(d, t)}',
                style: const TextStyle(fontSize: 13.5, color: Colors.black54)),
            const SizedBox(height: 10),

            if (answered)
              Row(
                children: [
                  Icon(d.workerConfirmed! ? Icons.check_circle : Icons.flag,
                      size: 20, color: d.workerConfirmed! ? kTeal : kBrick),
                  const SizedBox(width: 6),
                  Text(
                    d.workerConfirmed! ? t.youConfirmedThisDay : t.youReportedThisDayWrong,
                    style: TextStyle(color: d.workerConfirmed! ? kTeal : kBrick),
                  ),
                ],
              )
            else
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: busy ? null : () => _answer(d, false),
                      style: OutlinedButton.styleFrom(
                        foregroundColor: kBrick,
                        side: const BorderSide(color: kBrick),
                        minimumSize: const Size.fromHeight(46),
                      ),
                      child: Text(t.thisIsWrong),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    child: FilledButton(
                      onPressed: busy ? null : () => _answer(d, true),
                      style: FilledButton.styleFrom(
                        backgroundColor: kTeal,
                        minimumSize: const Size.fromHeight(46),
                      ),
                      child: Text(t.yesCorrect),
                    ),
                  ),
                ],
              ),
          ],
        ),
      ),
    );
  }

  String _hours(WorkerDay d, AppLocalizations t) {
    if (d.status == 'ABSENT') return t.noHours;
    final ot = d.overtimeHours > 0 ? t.plusOvertime(_num(d.overtimeHours)) : '';
    return '${t.hoursWorked(_num(d.hoursWorked))}$ot';
  }

  static String _num(double v) =>
      v == v.roundToDouble() ? v.toInt().toString() : v.toStringAsFixed(1);

  static String _statusLabel(String s, AppLocalizations t) => switch (s) {
        'PRESENT' => t.statusPresent,
        'HALF_DAY' => t.statusHalfDay,
        'ABSENT' => t.statusAbsent,
        'LEAVE' => t.statusLeave,
        // An unknown status shows its raw name rather than a guess. A worker
        // asking "what does this word mean?" is better than a wrong label.
        _ => s,
      };

  static Color _statusColour(String s) => switch (s) {
        'PRESENT' => kTeal,
        'HALF_DAY' => kMarigold,
        'ABSENT' => kBrick,
        _ => kIndigo,
      };
}
