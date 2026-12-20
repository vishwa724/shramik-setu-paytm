import 'package:flutter/material.dart';

import '../data/api_client.dart';
import '../data/attendance_queue.dart';
import '../data/language.dart';
import '../l10n/app_localizations.dart';
import '../main.dart';
import 'theme.dart';

/// Category and status names, in the reader's language.
///
/// Kept as functions rather than a map so a category the server adds later
/// falls through to its raw name instead of rendering blank.
String categoryLabel(String wire, AppLocalizations t) => switch (wire) {
      'WAGE_NOT_PAID' => t.catWageNotPaid,
      'WAGE_UNDERPAID' => t.catWageUnderpaid,
      'UNEXPLAINED_DEDUCTION' => t.catUnexplainedDeduction,
      'ATTENDANCE_WRONG' => t.catAttendanceWrong,
      'UNSAFE_CONDITIONS' => t.catUnsafeConditions,
      'HARASSMENT' => t.catHarassment,
      'DOCUMENT_WITHHELD' => t.catDocumentWithheld,
      'OTHER' => t.catOther,
      _ => wire,
    };

String grievanceStatusLabel(String wire, AppLocalizations t) => switch (wire) {
      'OPEN' => t.statusOpen,
      'ACKNOWLEDGED' => t.statusAcknowledged,
      'IN_PROGRESS' => t.statusInProgress,
      'RESOLVED' => t.statusResolved,
      'REJECTED' => t.statusRejected,
      'WITHDRAWN' => t.statusWithdrawn,
      _ => wire,
    };

Color grievanceStatusColour(String wire) => switch (wire) {
      'OPEN' => kBrick,
      'ACKNOWLEDGED' || 'IN_PROGRESS' => kMarigold,
      'RESOLVED' => kTeal,
      _ => kIndigo,
    };

/// The worker's complaints, and the button that makes a new one.
///
/// The complaint is not shown to the contractor unless the principal employer
/// decides he should answer it — and the worker is told that, in as many words,
/// before he writes anything. Someone deciding whether to complain about the
/// man who pays him is entitled to know who will read it.
class WorkerGrievanceTab extends StatefulWidget {
  const WorkerGrievanceTab({super.key, required this.deps, required this.language});
  final Deps deps;
  final AppLanguage language;

  @override
  State<WorkerGrievanceTab> createState() => _WorkerGrievanceTabState();
}

class _WorkerGrievanceTabState extends State<WorkerGrievanceTab> {
  List<Grievance> _items = [];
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
      final g = await widget.deps.api.grievances();
      if (mounted) setState(() => _items = g);
    } on OfflineException {
      if (mounted) setState(() => _error = (t) => t.noInternet);
    } catch (_) {
      if (mounted) setState(() => _error = (t) => t.couldNotLoadComplaints);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _raise() async {
    final t = AppLocalizations.of(context);
    final draft = await showModalBottomSheet<({GrievanceCategory category, String text})>(
      context: context,
      isScrollControlled: true,
      builder: (_) => const RaiseGrievanceSheet(),
    );
    if (draft == null) return;

    try {
      final g = await widget.deps.api.raiseGrievance(
        category: draft.category,
        description: draft.text,
        // The language the complaint was written in travels with it, so whoever
        // answers knows what to answer in.
        language: '${widget.language.code}-IN',
      );
      await _load();
      if (!mounted) return;
      // Held until dismissed. The reference is the worker's only handle on this
      // complaint, and it is usually being copied onto a hand.
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(t.complaintSent(g.reference)),
        duration: const Duration(seconds: 12),
      ));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(t.couldNotSaveComplaint)));
    }
  }

  Future<void> _withdraw(Grievance g) async {
    final t = AppLocalizations.of(context);
    try {
      await widget.deps.api.updateGrievance(g.id, status: 'WITHDRAWN');
      await _load();
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(t.complaintWithdrawn)));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(t.couldNotSaveComplaint)));
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = AppLocalizations.of(context);
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _raise,
        backgroundColor: kBrick,
        foregroundColor: Colors.white,
        icon: const Icon(Icons.campaign),
        label: Text(t.raiseComplaint),
      ),
      body: _loading
          ? const Center(child: CircularProgressIndicator())
          : RefreshIndicator(
              onRefresh: _load,
              child: ListView(
                padding: const EdgeInsets.fromLTRB(16, 16, 16, 88),
                children: [
                  if (_error != null)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 12),
                      child: Text(_error!(t), style: const TextStyle(color: kBrick)),
                    ),
                  if (_items.isEmpty && _error == null)
                    Padding(
                      padding: const EdgeInsets.all(24),
                      child: Text(t.noComplaints, textAlign: TextAlign.center),
                    ),
                  for (final g in _items) _card(g, t),
                ],
              ),
            ),
    );
  }

  Widget _card(Grievance g, AppLocalizations t) => Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text(categoryLabel(g.category, t),
                        style: Theme.of(context).textTheme.titleMedium),
                  ),
                  Text(grievanceStatusLabel(g.status, t),
                      style: TextStyle(
                          color: grievanceStatusColour(g.status),
                          fontWeight: FontWeight.w600)),
                ],
              ),
              const SizedBox(height: 2),
              // Monospaced-ish emphasis: this is the number he reads out.
              Text(t.complaintRef(g.reference),
                  style: const TextStyle(fontSize: 13.5, color: Colors.black54)),
              if (g.description != null) ...[
                const SizedBox(height: 10),
                Text(g.description!),
              ],
              if (g.hasAudio) ...[
                const SizedBox(height: 6),
                Row(children: [
                  const Icon(Icons.mic, size: 16, color: Colors.black54),
                  const SizedBox(width: 6),
                  Text(t.hasRecording,
                      style: const TextStyle(fontSize: 13, color: Colors.black54)),
                ]),
              ],
              const SizedBox(height: 10),
              // Who can see it, stated on the card and not buried in help text.
              Row(children: [
                Icon(g.disclosedToContractor ? Icons.visibility : Icons.lock_outline,
                    size: 16, color: Colors.black54),
                const SizedBox(width: 6),
                Expanded(
                  child: Text(
                    g.disclosedToContractor ? t.shownToContractor : t.notShownToContractor,
                    style: const TextStyle(fontSize: 12.5, color: Colors.black54),
                  ),
                ),
              ]),
              if (g.isOpen) ...[
                const SizedBox(height: 6),
                Align(
                  alignment: Alignment.centerLeft,
                  child: TextButton(
                    onPressed: () => _withdraw(g),
                    child: Text(t.withdrawComplaint,
                        style: const TextStyle(color: kBrick)),
                  ),
                ),
              ],
            ],
          ),
        ),
      );
}

/// Writing a complaint.
///
/// Category first, because it is a list of taps and the worker may stop there;
/// the text box is what he adds if he can. The server accepts a recording with
/// no words at all — that path arrives with the voice channel.
class RaiseGrievanceSheet extends StatefulWidget {
  const RaiseGrievanceSheet({super.key});

  @override
  State<RaiseGrievanceSheet> createState() => _RaiseGrievanceSheetState();
}

class _RaiseGrievanceSheetState extends State<RaiseGrievanceSheet> {
  GrievanceCategory? _category;
  final _text = TextEditingController();

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  bool get _canSubmit => _category != null && _text.text.trim().isNotEmpty;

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
            Text(t.whatIsWrong, style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                for (final c in GrievanceCategory.values)
                  ChoiceChip(
                    label: Text(categoryLabel(c.wire, t)),
                    selected: _category == c,
                    onSelected: (_) => setState(() => _category = c),
                  ),
              ],
            ),
            const SizedBox(height: 16),
            TextField(
              controller: _text,
              maxLines: 4,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                border: const OutlineInputBorder(),
                labelText: t.tellUsWhatHappened,
              ),
            ),
            const SizedBox(height: 10),
            // Said before he writes, not after he sends.
            Text(t.complaintHelp,
                style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
            const SizedBox(height: 16),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: kBrick),
              onPressed: _canSubmit
                  ? () => Navigator.of(context)
                      .pop((category: _category!, text: _text.text.trim()))
                  : null,
              child: Text(t.submitComplaint),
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

/// The complaints queue, for the employer and the compliance officer.
///
/// The contractor reaches this screen too, and sees only what has been directed
/// to him. That is decided by the server, not filtered here.
class OversightGrievanceTab extends StatefulWidget {
  const OversightGrievanceTab({super.key, required this.deps, required this.canDisclose});
  final Deps deps;

  /// Whether this role may direct a complaint to the contractor. The server
  /// refuses regardless; hiding the control avoids offering an action that
  /// can only fail.
  final bool canDisclose;

  @override
  State<OversightGrievanceTab> createState() => _OversightGrievanceTabState();
}

class _OversightGrievanceTabState extends State<OversightGrievanceTab> {
  List<Grievance> _items = [];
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
      final g = await widget.deps.api.grievances();
      if (mounted) setState(() => _items = g);
    } on OfflineException {
      if (mounted) setState(() => _error = (t) => t.noInternet);
    } catch (_) {
      if (mounted) setState(() => _error = (t) => t.couldNotLoadComplaints);
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _disclose(Grievance g) async {
    final t = AppLocalizations.of(context);
    try {
      await widget.deps.api.discloseGrievance(g.id);
      await _load();
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(t.shownToContractor)));
    } on ApiProblem catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.detail)));
    } catch (_) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(t.couldNotRecordThat)));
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
              child: Text(t.noComplaintsOversight, textAlign: TextAlign.center),
            ),
          for (final g in _items) _card(g, t),
        ],
      ),
    );
  }

  Widget _card(Grievance g, AppLocalizations t) => Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                mainAxisAlignment: MainAxisAlignment.spaceBetween,
                children: [
                  Expanded(
                    child: Text(categoryLabel(g.category, t),
                        style: Theme.of(context).textTheme.titleMedium),
                  ),
                  Text(grievanceStatusLabel(g.status, t),
                      style: TextStyle(
                          color: grievanceStatusColour(g.status),
                          fontWeight: FontWeight.w600)),
                ],
              ),
              Text(
                '${g.reference} · ${g.workerName}'
                '${g.siteName != null ? ' · ${g.siteName}' : ''}',
                style: const TextStyle(fontSize: 13, color: Colors.black54),
              ),
              if (g.description != null) ...[
                const SizedBox(height: 10),
                Text(g.description!),
              ],
              if (g.hasAudio) ...[
                const SizedBox(height: 6),
                Row(children: [
                  const Icon(Icons.mic, size: 16, color: Colors.black54),
                  const SizedBox(width: 6),
                  Text(t.hasRecording,
                      style: const TextStyle(fontSize: 13, color: Colors.black54)),
                ]),
              ],
              const SizedBox(height: 12),
              if (widget.canDisclose && !g.disclosedToContractor && g.isOpen)
                OutlinedButton(
                  onPressed: () => _disclose(g),
                  style: OutlinedButton.styleFrom(
                    foregroundColor: kIndigo,
                    minimumSize: const Size.fromHeight(44),
                  ),
                  child: Text(t.showToContractor),
                )
              else
                Row(children: [
                  Icon(g.disclosedToContractor ? Icons.visibility : Icons.lock_outline,
                      size: 16, color: Colors.black54),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(
                      g.disclosedToContractor ? t.shownToContractor : t.notShownToContractor,
                      style: const TextStyle(fontSize: 12.5, color: Colors.black54),
                    ),
                  ),
                ]),
            ],
          ),
        ),
      );
}
