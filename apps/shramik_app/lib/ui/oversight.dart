import 'package:flutter/material.dart';

import '../data/api_client.dart';
import '../data/attendance_queue.dart';
import '../data/session.dart';
import '../l10n/app_localizations.dart';
import '../main.dart';
import 'grievance.dart';
import 'theme.dart';

/// The contractor, principal employer and compliance officer.
///
/// One screen for three roles, because the server already decides what each of
/// them can see. A contractor calling the same endpoint gets his own sites and
/// his own score; nothing here filters by role, and nothing here should — a
/// client-side filter is a client-side filter, and this is a system of record.
class OversightHome extends StatelessWidget {
  const OversightHome({
    super.key,
    required this.deps,
    required this.session,
    required this.onSignOut,
  });
  final Deps deps;
  final Session session;
  final Future<void> Function() onSignOut;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    return DefaultTabController(
      length: 4,
      child: Scaffold(
        appBar: AppBar(
          title: Text(_titleFor(session.role, t)),
          actions: [TextButton(
            onPressed: onSignOut,
            child: Text(t.signOut, style: const TextStyle(color: Colors.white)),
          )],
          bottom: TabBar(
            labelColor: Colors.white,
            unselectedLabelColor: Colors.white70,
            indicatorColor: kMarigold,
            tabs: [
              Tab(text: t.tabSites),
              Tab(text: t.tabContractors),
              Tab(text: t.tabReview),
              Tab(text: t.tabComplaints),
            ],
          ),
        ),
        body: TabBarView(
          children: [
            _SitesTab(deps: deps),
            _ContractorsTab(deps: deps),
            _ReviewTab(deps: deps),
            OversightGrievanceTab(
              deps: deps,
              // The server refuses either way. Hiding the control avoids
              // offering a contractor an action that can only fail.
              canDisclose: session.role == Role.employerAdmin ||
                  session.role == Role.complianceManager,
            ),
          ],
        ),
      ),
    );
  }

  static String _titleFor(Role r, AppLocalizations t) => switch (r) {
        Role.contractorAdmin => t.mySites,
        _ => t.compliance,
      };
}

/* ─────────────────────────────── sites ─────────────────────────────── */

class _SitesTab extends StatefulWidget {
  const _SitesTab({required this.deps});
  final Deps deps;

  @override
  State<_SitesTab> createState() => _SitesTabState();
}

class _SitesTabState extends State<_SitesTab> {
  List<SiteSummary> _sites = [];
  final Map<String, Headcount> _heads = {};
  bool _loading = true;
  String Function(AppLocalizations)? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final sites = await widget.deps.api.sites();
      if (!mounted) return;
      setState(() => _sites = sites);

      // Headcounts one at a time, after the list is already on screen. A slow
      // count on the fourth site must not delay the first three.
      for (final s in sites) {
        try {
          final h = await widget.deps.api.headcount(s.id);
          if (!mounted) return;
          setState(() => _heads[s.id] = h);
        } catch (_) {
          // A site whose count fails still shows, without a count.
        }
      }
    } on OfflineException {
      if (mounted) setState(() => _error = (t) => t.noInternet);
    } catch (_) {
      if (mounted) setState(() => _error = (t) => t.couldNotLoadSites);
    } finally {
      if (mounted) setState(() => _loading = false);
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
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_error!(t), style: const TextStyle(color: kBrick)),
            ),
          if (_sites.isEmpty && _error == null)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(t.noSitesYet, textAlign: TextAlign.center),
            ),
          for (final s in _sites) _siteCard(s, t),
        ],
      ),
    );
  }

  Widget _siteCard(SiteSummary s, AppLocalizations t) {
    final h = _heads[s.id];
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Expanded(
                  child: Text(s.name, style: Theme.of(context).textTheme.titleMedium),
                ),
                if (s.status != 'ACTIVE')
                  Text(s.status, style: const TextStyle(color: Colors.black54, fontSize: 12.5)),
              ],
            ),
            if (s.district != null)
              Text('${s.district}${s.state != null ? ', ${s.state}' : ''}',
                  style: const TextStyle(color: Colors.black54, fontSize: 13.5)),
            const SizedBox(height: 14),
            if (h == null)
              Text(t.counting, style: const TextStyle(color: Colors.black45, fontSize: 13))
            else
              Row(
                children: [
                  _stat(t.onSiteToday, '${h.presentToday}', kTeal),
                  _stat(t.deployed, '${h.deployedCount}', kIndigo),
                  // Both of these are somebody's afternoon. A count nobody can
                  // act on is decoration.
                  _stat(t.flagged, '${h.flaggedToday}', h.flaggedToday > 0 ? kBrick : kIndigo),
                  _stat(t.noInduction, '${h.inductionPending}',
                      h.inductionPending > 0 ? kMarigold : kIndigo),
                ],
              ),
          ],
        ),
      ),
    );
  }

  Widget _stat(String label, String value, Color colour) => Expanded(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(value,
                style: TextStyle(fontSize: 22, fontWeight: FontWeight.w700, color: colour)),
            Text(label, style: const TextStyle(fontSize: 11.5, color: Colors.black54)),
          ],
        ),
      );
}

/* ──────────────────────────── contractors ──────────────────────────── */

class _ContractorsTab extends StatefulWidget {
  const _ContractorsTab({required this.deps});
  final Deps deps;

  @override
  State<_ContractorsTab> createState() => _ContractorsTabState();
}

class _ContractorsTabState extends State<_ContractorsTab> {
  List<ContractorScore> _scores = [];
  bool _loading = true;
  String Function(AppLocalizations)? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final s = await widget.deps.api.contractorScores();
      // Worst first. The point of a scorecard is the bottom of it.
      s.sort((a, b) => a.score.compareTo(b.score));
      if (mounted) setState(() => _scores = s);
    } on OfflineException {
      if (mounted) setState(() => _error = (t) => t.noInternet);
    } catch (_) {
      if (mounted) setState(() => _error = (t) => t.couldNotLoadScorecard);
    } finally {
      if (mounted) setState(() => _loading = false);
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
            child: Text(t.scorecardExplainer,
                style: const TextStyle(fontSize: 13.5, color: Colors.black54)),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_error!(t), style: const TextStyle(color: kBrick)),
            ),
          if (_scores.isEmpty && _error == null)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(t.noContractorsInScope, textAlign: TextAlign.center),
            ),
          for (final c in _scores) _scoreCard(c, t),
        ],
      ),
    );
  }

  Widget _scoreCard(ContractorScore c, AppLocalizations t) {
    final colour = c.score >= 80 ? kTeal : (c.score >= 60 ? kMarigold : kBrick);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(c.contractorName,
                          style: Theme.of(context).textTheme.titleMedium),
                      Text(
                        c.licenceNumber == null
                            ? t.noLicenceOnRecord
                            : '${t.licenceNumber(c.licenceNumber!)}'
                                '${c.licenceExpiry != null ? t.licenceExpires(c.licenceExpiry!) : ''}',
                        style: TextStyle(
                          fontSize: 12.5,
                          color: c.licenceNumber == null ? kBrick : Colors.black54,
                        ),
                      ),
                    ],
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                  decoration: BoxDecoration(
                    color: colour.withValues(alpha: 0.14),
                    borderRadius: BorderRadius.circular(6),
                  ),
                  child: Text(c.score.toStringAsFixed(0),
                      style: TextStyle(
                          fontSize: 22, fontWeight: FontWeight.w700, color: colour)),
                ),
              ],
            ),
            const Divider(height: 22),
            _line(t.workersOnSite, '${c.activeWorkers}'),
            _line(t.attendanceActuallyRecorded,
                '${c.captureRate.toStringAsFixed(0)}%',
                bad: c.captureRate < 90),
            _line(t.daysFlagged, '${c.flaggedMarks}', bad: c.flaggedMarks > 0),
            _line(t.flagsNobodyAnswered, '${c.unreviewedFlags}',
                bad: c.unreviewedFlags > 0),
            // Not a metric. A wage below the floor cannot be recorded at all,
            // so anything other than zero here means somebody found a way round
            // the system, and that is the whole afternoon.
            _line(t.minimumWageBreaches, '${c.minWageBreaches}',
                bad: c.minWageBreaches > 0),
            _line(t.workersWithoutInduction, '${c.workersWithoutInduction}',
                bad: c.workersWithoutInduction > 0),
          ],
        ),
      ),
    );
  }

  Widget _line(String label, String value, {bool bad = false}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 3),
        child: Row(
          mainAxisAlignment: MainAxisAlignment.spaceBetween,
          children: [
            Text(label, style: const TextStyle(fontSize: 14)),
            Text(value,
                style: TextStyle(
                    fontSize: 14,
                    fontWeight: bad ? FontWeight.w700 : FontWeight.w500,
                    color: bad ? kBrick : Colors.black87)),
          ],
        ),
      );
}

/* ────────────────────────── the review queue ────────────────────────── */

/// The flags, and somebody answering for them.
///
/// A flag nobody looks at is worse than no flag: it lets the platform claim it
/// detects ghost workers while detecting nothing. That claim is in the paper,
/// so this queue has to be reachable from a phone as well as a desk.
class _ReviewTab extends StatefulWidget {
  const _ReviewTab({required this.deps});
  final Deps deps;

  @override
  State<_ReviewTab> createState() => _ReviewTabState();
}

class _ReviewTabState extends State<_ReviewTab> {
  List<FlaggedDay> _items = [];
  bool _loading = true;
  String Function(AppLocalizations)? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() { _loading = true; _error = null; });
    try {
      final f = await widget.deps.api.flagged();
      if (mounted) setState(() => _items = f);
    } on OfflineException {
      if (mounted) setState(() => _error = (t) => t.noInternet);
    } catch (_) {
      if (mounted) setState(() => _error = (t) => t.couldNotLoadReviewQueue);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _judge(FlaggedDay f) async {
    final t = AppLocalizations.of(context);
    final result = await showModalBottomSheet<({String outcome, String note})>(
      context: context,
      isScrollControlled: true,
      builder: (_) => _JudgeSheet(day: f),
    );
    if (result == null) return;

    try {
      await widget.deps.api.reviewFlag(f.id, f.workDate,
          outcome: result.outcome, note: result.note);
      await _load();
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(t.judgementRecorded)),
      );
    } on ApiProblem catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.detail)));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(t.couldNotRecordThat)),
      );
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
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 12),
              child: Text(_error!(t), style: const TextStyle(color: kBrick)),
            ),
          if (_items.isEmpty && _error == null)
            Padding(
              padding: const EdgeInsets.all(24),
              child: Text(t.nothingWaitingForReview, textAlign: TextAlign.center),
            ),
          for (final f in _items) _flagCard(f, t),
        ],
      ),
    );
  }

  Widget _flagCard(FlaggedDay f, AppLocalizations t) => Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text(f.workerName,
                        style: Theme.of(context).textTheme.titleMedium),
                  ),
                  Text(f.workDate, style: const TextStyle(color: Colors.black54)),
                ],
              ),
              Text('${f.shramikId} · ${f.siteName} · ${f.contractorName}',
                  style: const TextStyle(fontSize: 13, color: Colors.black54)),
              const SizedBox(height: 12),

              // The server's wording, verbatim. A compliance officer is not a
              // systems engineer, and "OUTSIDE_GEOFENCE" tells her nothing she
              // can go and ask about.
              for (final e in f.explanations)
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Icon(Icons.error_outline, size: 18, color: kBrick),
                      const SizedBox(width: 8),
                      Expanded(child: Text(e, style: const TextStyle(fontSize: 14))),
                    ],
                  ),
                ),

              if (f.workerConfirmed == false)
                Container(
                  margin: const EdgeInsets.only(top: 6),
                  padding: const EdgeInsets.all(10),
                  color: kBrick.withValues(alpha: 0.10),
                  child: Row(
                    children: [
                      const Icon(Icons.flag, size: 18, color: kBrick),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          t.workerSaysDayIsWrong,
                          style: const TextStyle(
                              color: kBrick, fontWeight: FontWeight.w600),
                        ),
                      ),
                    ],
                  ),
                ),

              if (f.accruedDisplay.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(t.wageAccruedForDay(f.accruedDisplay),
                    style: const TextStyle(fontSize: 13, color: Colors.black54)),
              ],

              const SizedBox(height: 12),
              if (f.reviewOutcome != null)
                Text(t.reviewedAs(_outcomeLabel(f.reviewOutcome!, t)),
                    style: const TextStyle(color: kTeal, fontWeight: FontWeight.w600))
              else
                FilledButton(
                  onPressed: () => _judge(f),
                  child: Text(t.reviewThisDay),
                ),
            ],
          ),
        ),
      );

  static String _outcomeLabel(String o, AppLocalizations t) => switch (o) {
        'LEGITIMATE' => t.outcomeLegitimate,
        'CORRECTED' => t.outcomeCorrected,
        'SUSPECTED_FRAUD' => t.outcomeSuspectedFraud,
        'UNRESOLVED' => t.outcomeUnresolved,
        _ => o,
      };
}

/// The four answers a reviewer may give.
///
/// None of them changes the attendance record or the wage. A correction is a
/// reversing ledger entry made elsewhere, which is why "edit the day" is not
/// on this list and never will be.
class _JudgeSheet extends StatefulWidget {
  const _JudgeSheet({required this.day});
  final FlaggedDay day;

  @override
  State<_JudgeSheet> createState() => _JudgeSheetState();
}

class _JudgeSheetState extends State<_JudgeSheet> {
  String _outcome = 'LEGITIMATE';
  final _note = TextEditingController();

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  static List<(String, String, String)> _options(AppLocalizations t) => [
        ('LEGITIMATE', t.optLegitimate, t.optLegitimateHelp),
        ('CORRECTED', t.optCorrected, t.optCorrectedHelp),
        ('SUSPECTED_FRAUD', t.optSuspectedFraud, t.optSuspectedFraudHelp),
        ('UNRESOLVED', t.optUnresolved, t.optUnresolvedHelp),
      ];

  bool get _noteRequired => _outcome == 'SUSPECTED_FRAUD';
  bool get _canSubmit => !_noteRequired || _note.text.trim().isNotEmpty;

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    return Padding(
      padding: EdgeInsets.only(
        left: 20, right: 20, top: 20,
        bottom: MediaQuery.of(context).viewInsets.bottom + 20,
      ),
      child: SingleChildScrollView(
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text('${widget.day.workerName} · ${widget.day.workDate}',
                style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 12),
            RadioGroup<String>(
              groupValue: _outcome,
              onChanged: (v) => setState(() => _outcome = v!),
              child: Column(
                children: [
                  for (final (value, label, help) in _options(t))
                    RadioListTile<String>(
                      value: value,
                      title: Text(label),
                      subtitle: Text(help, style: const TextStyle(fontSize: 12.5)),
                      contentPadding: EdgeInsets.zero,
                    ),
                ],
              ),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _note,
              maxLines: 3,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                border: const OutlineInputBorder(),
                labelText: _noteRequired ? t.noteRequired : t.noteOptional,
                helperText: _noteRequired
                    // The server refuses this too. Saying so here saves a
                    // round trip and an error the reviewer did not expect.
                    ? t.escalationNeedsReason
                    : null,
              ),
            ),
            const SizedBox(height: 16),
            FilledButton(
              onPressed: _canSubmit
                  ? () => Navigator.of(context)
                      .pop((outcome: _outcome, note: _note.text.trim()))
                  : null,
              child: Text(t.recordThisJudgement),
            ),
            TextButton(
              onPressed: () => Navigator.of(context).pop(),
              child: Text(t.cancel),
            ),
          ],
        ),
      ),
    );
  }
}
