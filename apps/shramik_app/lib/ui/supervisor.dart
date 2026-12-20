import 'package:flutter/material.dart';

import '../data/api_client.dart';
import '../data/attendance_queue.dart';
import '../data/session.dart';
import '../l10n/app_localizations.dart';
import '../main.dart';
import 'theme.dart';

/// The supervisor's gangs.
///
/// The roster is one download — sites, gangs and every worker with the
/// deployment id attendance is recorded against. One call rather than three,
/// because the supervisor pays for the data and often has a few seconds of
/// signal at the gate.
class SupervisorHome extends StatefulWidget {
  const SupervisorHome({
    super.key,
    required this.deps,
    required this.session,
    required this.onSignOut,
  });
  final Deps deps;
  final Session session;
  final Future<void> Function() onSignOut;

  @override
  State<SupervisorHome> createState() => _SupervisorHomeState();
}

class _SupervisorHomeState extends State<SupervisorHome> {
  List<RosterSite> _sites = [];
  bool _loading = true;
  String Function(AppLocalizations)? _error;

  /// The underlying exception text, shown under the friendly message.
  String? _detail;
  int _pending = 0;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final sites = await widget.deps.api.roster();
      if (mounted) setState(() => _sites = sites);
    } on OfflineException {
      // Not a failure. A cached roster is the normal case at a gate.
      if (mounted) setState(() => _error = (t) => t.rosterCached);
    } catch (e) {
      // The detail is kept rather than swallowed. A screen that says only
      // "could not refresh" gives a supervisor nothing to report and a support
      // desk nothing to act on.
      _detail = e.toString();
      if (mounted) setState(() => _error = (t) => t.couldNotRefreshRoster);
    } finally {
      var n = 0;
      try {
        n = await widget.deps.queue.countInState(SyncState.pending);
      } catch (_) {
        // A count that fails must not strand the screen on its spinner.
      }
      if (mounted) setState(() { _loading = false; _pending = n; });
    }
  }

  Future<void> _sync() async {
    final t = AppLocalizations.of(context);
    final out = await widget.deps.queue.sync();
    final n = await widget.deps.queue.countInState(SyncState.pending);
    if (!mounted) return;
    setState(() => _pending = n);

    final msg = out.offline
        ? t.stillNoSignal
        : out.error != null
            ? t.couldNotSendYet
            : '${t.marksSent(out.accepted)}'
                '${out.duplicates > 0 ? ', ${t.marksAlreadyRecorded(out.duplicates)}' : ''}';
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final gangs = [
      for (final s in _sites)
        for (final g in s.gangs) (site: s, gang: g),
    ];

    return Scaffold(
      appBar: AppBar(
        title: Text(t.myGangs),
        actions: [TextButton(
          onPressed: widget.onSignOut,
          child: Text(t.signOut, style: const TextStyle(color: Colors.white)),
        )],
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: _loading
            ? const Center(child: CircularProgressIndicator())
            : ListView(
                padding: const EdgeInsets.all(16),
                children: [
                  if (_pending > 0)
                    Card(
                      color: kMarigold.withValues(alpha: 0.16),
                      child: ListTile(
                        title: Text(t.marksWaiting(_pending)),
                        subtitle: Text(t.marksAreSafe),
                        // The app theme gives buttons Size.fromHeight(52),
                        // which is Size(INFINITY, 52) — right for a full-width
                        // primary action, unlayoutable in a ListTile's trailing
                        // slot. Left unconstrained it takes the whole screen
                        // blank, and only ever when marks are queued: the exact
                        // offline case this product exists for.
                        trailing: FilledButton(
                          onPressed: _sync,
                          style: FilledButton.styleFrom(
                            minimumSize: const Size(72, 40),
                          ),
                          child: Text(t.send),
                        ),
                      ),
                    ),
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 8),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(_error!(t), style: const TextStyle(color: kBrick)),
                          if (_detail != null)
                            Padding(
                              padding: const EdgeInsets.only(top: 6),
                              child: Text(_detail!,
                                  style: const TextStyle(
                                      fontSize: 11.5, color: Colors.black54)),
                            ),
                        ],
                      ),
                    ),
                  // Shown whenever there is nothing else to show. Without the
                  // second clause an error with no gangs rendered an entirely
                  // blank screen — no list, no message, nothing to act on.
                  if (gangs.isEmpty)
                    Padding(
                      padding: const EdgeInsets.all(24),
                      child: Text(t.noGangsAssigned, textAlign: TextAlign.center),
                    ),
                  for (final row in gangs)
                    Card(
                      child: ListTile(
                        title: Text(row.gang.name,
                            style: Theme.of(context).textTheme.titleMedium),
                        subtitle: Text(
                          '${row.site.name}\n'
                          '${t.workersAndContractor(row.gang.workers.length, row.gang.contractorName)}',
                        ),
                        isThreeLine: true,
                        trailing: const Icon(Icons.chevron_right),
                        onTap: () => Navigator.of(context).push(MaterialPageRoute(
                          builder: (_) => MarkAttendanceScreen(
                            deps: widget.deps,
                            gang: row.gang,
                            siteName: row.site.name,
                          ),
                        )).then((_) => _load()),
                      ),
                    ),
                ],
              ),
      ),
    );
  }
}

/// Marking a gang.
///
/// Everyone starts present, because on an ordinary morning almost everyone is.
/// The supervisor's job is to mark the exceptions, not to tap forty-eight times.
class MarkAttendanceScreen extends StatefulWidget {
  const MarkAttendanceScreen({
    super.key,
    required this.deps,
    required this.gang,
    required this.siteName,
  });
  final Deps deps;
  final RosterGang gang;
  final String siteName;

  @override
  State<MarkAttendanceScreen> createState() => _MarkAttendanceScreenState();
}

class _MarkAttendanceScreenState extends State<MarkAttendanceScreen> {
  final Map<String, String> _status = {};
  bool _saving = false;

  @override
  void initState() {
    super.initState();
    for (final w in widget.gang.workers) {
      _status[w.deploymentId] = 'PRESENT';
    }
  }

  String get _today => DateTime.now().toIso8601String().substring(0, 10);

  Future<void> _save() async {
    final t = AppLocalizations.of(context);
    // Read before the first await: the reason is stored on the record and must
    // not depend on the language the supervisor happens to switch to mid-save.
    final absenceReason = t.notReportedAtGate;

    setState(() => _saving = true);
    final now = DateTime.now().toUtc().toIso8601String();

    for (final w in widget.gang.workers) {
      final st = _status[w.deploymentId]!;
      await widget.deps.queue.mark(QueuedMark(
        // Stable per worker per day: marking twice replaces rather than
        // duplicating, and a retry cannot double-count a day.
        clientRef: '${w.deploymentId}:$_today',
        deploymentId: w.deploymentId,
        workDate: _today,
        status: st,
        hoursWorked: st == 'PRESENT' ? 8 : (st == 'HALF_DAY' ? 4 : 0),
        overtimeHours: 0,
        capturedAt: now,
        absenceReason: st == 'ABSENT' ? absenceReason : null,
      ));
    }

    // Try to send, but the mark is already safe either way — it is in the
    // local queue before this line runs.
    SyncOutcome out = const SyncOutcome();
    try {
      out = await widget.deps.queue.sync();
    } catch (_) {
      // Anything the queue did not classify. The marks are still queued, so
      // this is a reporting problem, not a data-loss one — but without the
      // catch the button stays on 'Saving…' for ever and the supervisor has no
      // idea whether the day was recorded.
      if (!mounted) return;
      setState(() => _saving = false);
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(t.savedOnPhone)),
      );
      Navigator.of(context).pop();
      return;
    }

    if (!mounted) return;
    setState(() => _saving = false);

    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      content: Text(out.offline ? t.savedOnPhone : t.attendanceRecorded),
    ));
    Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    final present = _status.values.where((s) => s == 'PRESENT').length;

    return Scaffold(
      appBar: AppBar(
        title: Text(widget.gang.name),
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(28),
          child: Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(t.presentOfTotal(present, widget.gang.workers.length),
                style: const TextStyle(color: Colors.white70)),
          ),
        ),
      ),
      body: ListView.separated(
        itemCount: widget.gang.workers.length,
        separatorBuilder: (_, __) => const Divider(height: 1),
        itemBuilder: (_, i) {
          final w = widget.gang.workers[i];
          final st = _status[w.deploymentId]!;
          return ListTile(
            title: Text(w.fullName, style: const TextStyle(fontSize: 16)),
            subtitle: Text('${w.shramikId} · ${w.skillGrade}'),
            trailing: SegmentedButton<String>(
              showSelectedIcon: false,
              segments: [
                ButtonSegment(value: 'PRESENT', label: Text(t.abbrPresent)),
                ButtonSegment(value: 'HALF_DAY', label: Text(t.abbrHalfDay)),
                ButtonSegment(value: 'ABSENT', label: Text(t.abbrAbsent)),
              ],
              selected: {st},
              onSelectionChanged: (s) =>
                  setState(() => _status[w.deploymentId] = s.first),
            ),
          );
        },
      ),
      bottomNavigationBar: Padding(
        padding: const EdgeInsets.all(16),
        child: FilledButton(
          onPressed: _saving ? null : _save,
          child: Text(_saving ? t.saving : t.saveAttendance),
        ),
      ),
    );
  }
}
