import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;

import 'attendance_queue.dart';
import 'session.dart';

/// Where the app talks to.
///
/// Overridden at build time so one binary can point at a demo, a pilot or
/// production without a code change:
///   flutter build apk --dart-define=API_BASE_URL=https://…
const String apiBaseUrl = String.fromEnvironment(
  'API_BASE_URL',
  defaultValue: 'https://shramik-167-233-75-166.sslip.io',
);

/// A problem the server described in RFC 9457 form.
class ApiProblem implements Exception {
  ApiProblem(this.status, this.errorCode, this.detail);
  final int status;
  final String errorCode;
  final String detail;
  @override
  String toString() => detail;
}

class OtpChallenge {
  const OtpChallenge({
    required this.challengeId,
    required this.expiresInSec,
    this.channel,
    this.usedFallback = false,
    this.devCode,
  });
  final String challengeId;
  final int expiresInSec;
  final String? channel;
  final bool usedFallback;

  /// Present only outside production, and for the reserved demo block. The
  /// server decides; the app merely displays what it is given.
  final String? devCode;
}

/* ─────────────────────────── roster ─────────────────────────── */

class RosterWorker {
  const RosterWorker({
    required this.deploymentId,
    required this.workerId,
    required this.shramikId,
    required this.fullName,
    required this.skillGrade,
    this.trade,
    this.ratePaise = 0,
    this.inductionCompleted = false,
  });

  /// Attendance is recorded against the deployment, not the worker. A worker
  /// may be engaged at two sites; a day belongs to one engagement.
  final String deploymentId;
  final String workerId;
  final String shramikId;
  final String fullName;
  final String skillGrade;
  final String? trade;
  final int ratePaise;
  final bool inductionCompleted;

  static RosterWorker fromJson(Map<String, dynamic> j) => RosterWorker(
        deploymentId: j['deploymentId'] as String,
        workerId: j['workerId'] as String,
        shramikId: j['shramikId'] as String? ?? '',
        fullName: j['fullName'] as String? ?? '',
        skillGrade: j['skillGrade'] as String? ?? '',
        trade: j['trade'] as String?,
        ratePaise: (j['ratePaise'] as num?)?.toInt() ?? 0,
        inductionCompleted: j['inductionCompleted'] as bool? ?? false,
      );
}

class RosterGang {
  const RosterGang({
    required this.id,
    required this.name,
    required this.contractorName,
    this.trade,
    this.workers = const [],
  });
  final String id;
  final String name;
  final String contractorName;
  final String? trade;
  final List<RosterWorker> workers;

  static RosterGang fromJson(Map<String, dynamic> j) => RosterGang(
        id: j['id'] as String,
        name: j['name'] as String? ?? '',
        contractorName: j['contractorName'] as String? ?? '',
        trade: j['trade'] as String?,
        workers: ((j['workers'] as List?) ?? const [])
            .map((w) => RosterWorker.fromJson(w as Map<String, dynamic>))
            .toList(),
      );
}

class RosterSite {
  const RosterSite({
    required this.id,
    required this.name,
    this.district,
    this.employerName,
    this.gangs = const [],
  });
  final String id;
  final String name;
  final String? district;
  final String? employerName;
  final List<RosterGang> gangs;

  static RosterSite fromJson(Map<String, dynamic> j) => RosterSite(
        id: j['id'] as String,
        name: j['name'] as String? ?? '',
        district: j['district'] as String?,
        employerName: j['employerName'] as String?,
        gangs: ((j['gangs'] as List?) ?? const [])
            .map((g) => RosterGang.fromJson(g as Map<String, dynamic>))
            .toList(),
      );
}

class WagePeriod {
  const WagePeriod({
    required this.wagePeriod,
    required this.grossEarnedPaise,
    required this.deductionsPaise,
    required this.advanceOutstandingPaise,
    required this.settledPaise,
    required this.netPayablePaise,
    required this.netPayableDisplay,
  });
  final String wagePeriod;
  final int grossEarnedPaise;
  final int deductionsPaise;
  final int advanceOutstandingPaise;
  final int settledPaise;
  final int netPayablePaise;
  final String netPayableDisplay;

  static WagePeriod fromJson(Map<String, dynamic> j) => WagePeriod(
        wagePeriod: j['wagePeriod'] as String? ?? '',
        grossEarnedPaise: (j['grossEarnedPaise'] as num?)?.toInt() ?? 0,
        deductionsPaise: (j['deductionsPaise'] as num?)?.toInt() ?? 0,
        advanceOutstandingPaise: (j['advanceOutstandingPaise'] as num?)?.toInt() ?? 0,
        settledPaise: (j['settledPaise'] as num?)?.toInt() ?? 0,
        netPayablePaise: (j['netPayablePaise'] as num?)?.toInt() ?? 0,
        netPayableDisplay: j['netPayableDisplay'] as String? ?? '',
      );
}

/// One day as the record holds it, seen by the worker it belongs to.
class WorkerDay {
  const WorkerDay({
    required this.attendanceId,
    required this.workDate,
    required this.status,
    required this.hoursWorked,
    required this.overtimeHours,
    required this.siteName,
    this.workerConfirmed,
  });

  final String attendanceId;
  final String workDate;
  final String status;
  final double hoursWorked;
  final double overtimeHours;
  final String siteName;

  /// Null means the worker has not answered yet — which is not the same thing
  /// as answering no, and only one of the two is a fraud signal.
  final bool? workerConfirmed;

  static WorkerDay fromJson(Map<String, dynamic> j) => WorkerDay(
        attendanceId: j['attendanceId'] as String,
        workDate: j['workDate'] as String? ?? '',
        status: j['status'] as String? ?? '',
        hoursWorked: (j['hoursWorked'] as num?)?.toDouble() ?? 0,
        overtimeHours: (j['overtimeHours'] as num?)?.toDouble() ?? 0,
        siteName: j['siteName'] as String? ?? '',
        workerConfirmed: j['workerConfirmed'] as bool?,
      );
}

/* ───────────────────── contractor and employer oversight ───────────────────── */

class SiteSummary {
  const SiteSummary({
    required this.id,
    required this.name,
    required this.status,
    this.district,
    this.state,
    this.activeWorkers = 0,
  });
  final String id;
  final String name;
  final String status;
  final String? district;
  final String? state;
  final int activeWorkers;

  static SiteSummary fromJson(Map<String, dynamic> j) => SiteSummary(
        id: j['id'] as String,
        name: j['name'] as String? ?? '',
        status: j['status'] as String? ?? '',
        district: j['district'] as String?,
        state: j['state'] as String?,
        activeWorkers: (j['activeWorkers'] as num?)?.toInt() ?? 0,
      );
}

class Headcount {
  const Headcount({
    required this.deployedCount,
    required this.presentToday,
    required this.inductionPending,
    required this.flaggedToday,
  });
  final int deployedCount;
  final int presentToday;
  final int inductionPending;
  final int flaggedToday;

  static Headcount fromJson(Map<String, dynamic> j) => Headcount(
        deployedCount: (j['deployedCount'] as num?)?.toInt() ?? 0,
        presentToday: (j['presentToday'] as num?)?.toInt() ?? 0,
        inductionPending: (j['inductionPending'] as num?)?.toInt() ?? 0,
        flaggedToday: (j['flaggedToday'] as num?)?.toInt() ?? 0,
      );
}

/// A contractor as the evidence describes him, not as he describes himself.
class ContractorScore {
  const ContractorScore({
    required this.contractorId,
    required this.contractorName,
    required this.score,
    required this.activeWorkers,
    required this.captureRate,
    required this.flaggedMarks,
    required this.unreviewedFlags,
    required this.minWageBreaches,
    required this.workersWithoutInduction,
    this.licenceNumber,
    this.licenceExpiry,
  });

  final String contractorId;
  final String contractorName;
  final double score;
  final int activeWorkers;

  /// Marks actually recorded against marks expected, as a PERCENTAGE.
  ///
  /// The server has already multiplied by a hundred (see
  /// `contractor_compliance_score`), so 94.6 means 94.6%. Multiplying again
  /// here produced "9460%" on the contractor scorecard — loud, but wrong.
  /// A contractor who simply stops recording is what this number catches.
  final double captureRate;
  final int flaggedMarks;
  final int unreviewedFlags;
  final int minWageBreaches;
  final int workersWithoutInduction;
  final String? licenceNumber;
  final String? licenceExpiry;

  static ContractorScore fromJson(Map<String, dynamic> j) => ContractorScore(
        contractorId: j['contractorId'] as String,
        contractorName: j['contractorName'] as String? ?? '',
        score: (j['score'] as num?)?.toDouble() ?? 0,
        activeWorkers: (j['activeWorkers'] as num?)?.toInt() ?? 0,
        captureRate: (j['captureRate'] as num?)?.toDouble() ?? 0,
        flaggedMarks: (j['flaggedMarks'] as num?)?.toInt() ?? 0,
        unreviewedFlags: (j['unreviewedFlags'] as num?)?.toInt() ?? 0,
        minWageBreaches: (j['minWageBreaches'] as num?)?.toInt() ?? 0,
        workersWithoutInduction: (j['workersWithoutInduction'] as num?)?.toInt() ?? 0,
        licenceNumber: j['licenceNumber'] as String?,
        licenceExpiry: j['licenceExpiry'] as String?,
      );
}

/// A flagged day, with the server's plain-language explanation of why.
class FlaggedDay {
  const FlaggedDay({
    required this.id,
    required this.workDate,
    required this.workerName,
    required this.shramikId,
    required this.contractorName,
    required this.siteName,
    required this.status,
    required this.anomalyFlags,
    required this.explanations,
    this.accruedDisplay = '',
    this.workerConfirmed,
    this.reviewOutcome,
  });

  final String id;
  final String workDate;
  final String workerName;
  final String shramikId;
  final String contractorName;
  final String siteName;
  final String status;
  final List<String> anomalyFlags;

  /// Written by the server, not assembled here. The wording is what a
  /// compliance officer acts on, so it lives in one place and is tested there.
  final List<String> explanations;
  final String accruedDisplay;
  final bool? workerConfirmed;
  final String? reviewOutcome;

  static FlaggedDay fromJson(Map<String, dynamic> j) => FlaggedDay(
        id: j['id'] as String,
        workDate: j['workDate'] as String? ?? '',
        workerName: j['workerName'] as String? ?? '',
        shramikId: j['shramikId'] as String? ?? '',
        contractorName: j['contractorName'] as String? ?? '',
        siteName: j['siteName'] as String? ?? '',
        status: j['status'] as String? ?? '',
        anomalyFlags: ((j['anomalyFlags'] as List?) ?? const []).cast<String>(),
        explanations: ((j['explanations'] as List?) ?? const []).cast<String>(),
        accruedDisplay: j['accruedDisplay'] as String? ?? '',
        workerConfirmed: j['workerConfirmed'] as bool?,
        reviewOutcome: j['reviewOutcome'] as String?,
      );
}

/* ─────────────────────────── grievances ─────────────────────────── */

/// What a worker can complain about.
///
/// A fixed list, because a free-text-only complaint cannot be counted, routed
/// or reported on — and "how many unpaid-wage complaints on this site last
/// month" is the question that makes the whole thing useful to a regulator.
/// `other` exists so the list never becomes a reason to refuse a complaint.
enum GrievanceCategory {
  wageNotPaid('WAGE_NOT_PAID'),
  wageUnderpaid('WAGE_UNDERPAID'),
  unexplainedDeduction('UNEXPLAINED_DEDUCTION'),
  attendanceWrong('ATTENDANCE_WRONG'),
  unsafeConditions('UNSAFE_CONDITIONS'),
  harassment('HARASSMENT'),
  documentWithheld('DOCUMENT_WITHHELD'),
  other('OTHER');

  const GrievanceCategory(this.wire);
  final String wire;
}

class Grievance {
  const Grievance({
    required this.id,
    required this.reference,
    required this.category,
    required this.status,
    required this.createdAt,
    this.workerName = '',
    this.shramikId = '',
    this.siteName,
    this.contractorName,
    this.description,
    this.hasAudio = false,
    this.disclosedToContractor = false,
    this.resolvedAt,
    this.history = const [],
  });

  final String id;

  /// What the worker was told on the phone, and the only handle he has.
  final String reference;
  final String category;
  final String status;
  final String createdAt;
  final String workerName;
  final String shramikId;
  final String? siteName;
  final String? contractorName;
  final String? description;
  final bool hasAudio;
  final bool disclosedToContractor;
  final String? resolvedAt;
  final List<GrievanceStep> history;

  bool get isOpen => const {'OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS'}.contains(status);

  static Grievance fromJson(Map<String, dynamic> j) => Grievance(
        id: j['id'] as String,
        reference: j['reference'] as String? ?? '',
        category: j['category'] as String? ?? 'OTHER',
        status: j['status'] as String? ?? 'OPEN',
        createdAt: j['createdAt'] as String? ?? '',
        workerName: j['workerName'] as String? ?? '',
        shramikId: j['shramikId'] as String? ?? '',
        siteName: j['siteName'] as String?,
        contractorName: j['contractorName'] as String?,
        description: j['description'] as String?,
        hasAudio: j['hasAudio'] as bool? ?? false,
        disclosedToContractor: j['disclosedToContractor'] as bool? ?? false,
        resolvedAt: j['resolvedAt'] as String?,
        history: ((j['history'] as List?) ?? const [])
            .map((h) => GrievanceStep.fromJson(h as Map<String, dynamic>))
            .toList(),
      );
}

/// One move in a grievance's life. Append-only on the server; read-only here.
class GrievanceStep {
  const GrievanceStep({
    required this.at,
    required this.toStatus,
    this.fromStatus,
    this.note,
    this.actorName,
  });
  final String at;
  final String toStatus;
  final String? fromStatus;
  final String? note;
  final String? actorName;

  static GrievanceStep fromJson(Map<String, dynamic> j) => GrievanceStep(
        at: j['at'] as String? ?? '',
        toStatus: j['toStatus'] as String? ?? '',
        fromStatus: j['fromStatus'] as String?,
        note: j['note'] as String?,
        actorName: j['actorName'] as String?,
      );
}

/* ─────────────────────────── the client ─────────────────────────── */

class ApiClient implements AttendanceApi {
  ApiClient({required this.session, http.Client? httpClient, String? baseUrl})
      : _http = httpClient ?? http.Client(),
        _base = baseUrl ?? apiBaseUrl;

  /// Called when the server stops recognising this session.
  ///
  /// Set once, by the widget that owns navigation. Without it a revoked or
  /// stale token surfaces on every screen as "could not load", and the user is
  /// stranded on a page that will never succeed — with no indication that
  /// signing in again is the fix.
  void Function()? onSessionLost;

  final SessionStore session;
  final http.Client _http;
  final String _base;

  static const Duration _timeout = Duration(seconds: 20);

  Uri _uri(String path) => Uri.parse('$_base/$path');

  /// One refresh at a time.
  ///
  /// A screen that fires three requests at once must not spend three refresh
  /// tokens: the server rotates on every use and treats a replayed token as
  /// theft, revoking the whole family. Every caller awaits the same future.
  Future<Session?>? _refreshing;

  /// Renew the access token if it is close to expiry.
  ///
  /// The seam for this existed from the start — `SessionStore.refreshMargin`
  /// and a comment saying renewal is handled by the caller that owns the API
  /// client — and nothing ever filled it. With a fifteen-minute access token
  /// and no renewal, a supervisor was signed out mid-shift and sent back to an
  /// SMS code on a site chosen for having no signal.
  Future<void> _renewIfDue() async {
    final current = await session.current();
    if (current == null) return;
    if (DateTime.now()
        .isBefore(current.expiresAt.subtract(SessionStore.refreshMargin))) {
      return;
    }

    final inFlight = _refreshing ??= _doRefresh(current);
    try {
      await inFlight;
    } on UnauthenticatedException {
      // The refresh token itself is dead. That is a real signed-out state and
      // the caller should see it.
      rethrow;
    } catch (_) {
      // Renewal is best effort. A 5xx or a timeout while renewing must not
      // surface as a failure of the request the caller actually made: it
      // escaped as a ServerException and the queue charged it against the
      // attendance retry budget, for a request that was never sent. Carry on
      // with the token we have; if it really has expired the request returns
      // 401, which is already handled by requeueing without an attempt.
    } finally {
      _refreshing = null;
    }
  }

  Future<Session?> _doRefresh(Session current) async {
    try {
      final j = await _send('POST', 'v1/auth/refresh',
          // deviceId is optional on this endpoint and the client does not
          // hold one here. The server does not currently compare it on
          // refresh in any case; binding it is a separate change.
          body: {'refreshToken': current.refreshToken},
          authenticated: false);
      final next = Session.fromTokenResponse(j as Map<String, dynamic>);
      await session.save(next);
      return next;
    } on OfflineException {
      // No signal is not a dead session. Keep the token we have; a queued
      // mark is worth more than a tidy error.
      return null;
    } on UnauthenticatedException {
      rethrow;
    } on ApiProblem {
      // A non-401 refusal of the renewal — a rate limit, a gateway, a
      // malformed proxy response. NOT evidence that the session is dead, and
      // signing the user out for one would be a transient failure throwing
      // away a working session mid-shift. Only a 401, which arrives as
      // UnauthenticatedException above, means the refresh token is spent.
      return null;
    }
  }

  Future<Map<String, String>> _headers({bool authenticated = true}) async {
    final h = {'Content-Type': 'application/json'};
    if (authenticated) {
      final token = await session.accessToken();
      if (token == null) {
        onSessionLost?.call();
        throw UnauthenticatedException();
      }
      h['Authorization'] = 'Bearer $token';
    }
    return h;
  }

  Never _raise(http.Response r) {
    if (r.statusCode == 401) {
      onSessionLost?.call();
      throw UnauthenticatedException();
    }
    String code = 'UNKNOWN', detail = r.reasonPhrase ?? 'Request failed';
    try {
      final body = jsonDecode(r.body) as Map<String, dynamic>;
      code = body['errorCode'] as String? ?? code;
      detail = body['detail'] as String? ?? body['title'] as String? ?? detail;
    } catch (_) {
      // A non-JSON error body is still an error; do not mask it.
    }
    if (r.statusCode >= 500) throw ServerException(r.statusCode);
    throw ApiProblem(r.statusCode, code, detail);
  }

  /// bulk-sync, with a refusal translated into the queue's vocabulary.
  ///
  /// Everything the queue reacts to is declared in attendance_queue.dart.
  /// ApiProblem is not, so an uncaught one escaped sync() and left the whole
  /// batch sitting in inFlight — which pending() excludes, so the marks
  /// disappeared from the supervisor's count until a cold restart.
  Future<dynamic> _bulkSyncSend({
    required String idempotencyKey,
    required Object body,
  }) async {
    try {
      return await _send('POST', 'v1/attendance/bulk-sync',
          body: body, idempotencyKey: idempotencyKey);
    } on ApiProblem catch (e) {
      throw RejectedException(e.status, e.errorCode);
    }
  }

  Future<dynamic> _send(
    String method,
    String path, {
    Object? body,
    bool authenticated = true,
    String? idempotencyKey,
  }) async {
    try {
      // Renew before spending the token, not after a 401 has already cost a
      // round trip and cleared the session.
      if (authenticated) await _renewIfDue();

      final headers = await _headers(authenticated: authenticated);
      if (idempotencyKey != null) headers['Idempotency-Key'] = idempotencyKey;
      final uri = _uri(path);
      final req = http.Request(method, uri)..headers.addAll(headers);
      if (body != null) req.body = jsonEncode(body);

      final streamed = await _http.send(req).timeout(_timeout);
      final r = await http.Response.fromStream(streamed);

      if (r.statusCode >= 400) _raise(r);
      if (r.body.isEmpty) return null;
      return jsonDecode(r.body);
    } on SocketException {
      // No route to the server. Distinct from the server refusing — the
      // queue treats these completely differently.
      throw OfflineException();
    } on TimeoutException {
      throw OfflineException();
    } on http.ClientException {
      throw OfflineException();
    }
  }

  /* ── auth ── */

  Future<OtpChallenge> requestOtp(String mobile, {bool preferVoice = false}) async {
    final j = await _send('POST', 'v1/auth/otp',
        body: {'mobile': mobile, 'preferVoice': preferVoice}, authenticated: false);
    final m = j as Map<String, dynamic>;
    return OtpChallenge(
      challengeId: m['challengeId'] as String,
      expiresInSec: (m['expiresInSec'] as num?)?.toInt() ?? 300,
      channel: m['channel'] as String?,
      usedFallback: m['usedFallback'] as bool? ?? false,
      devCode: m['devCode'] as String?,
    );
  }

  Future<Session> verifyOtp(String challengeId, String code, String deviceId) async {
    final j = await _send('POST', 'v1/auth/verify',
        body: {'challengeId': challengeId, 'code': code, 'deviceId': deviceId},
        authenticated: false);
    return Session.fromTokenResponse(j as Map<String, dynamic>);
  }

  /* ── data ── */

  Future<List<RosterSite>> roster() async {
    final j = await _send('GET', 'v1/roster') as Map<String, dynamic>;
    return ((j['sites'] as List?) ?? const [])
        .map((s) => RosterSite.fromJson(s as Map<String, dynamic>))
        .toList();
  }

  Future<List<WagePeriod>> wageBalance(String workerId) async {
    final j = await _send('GET', 'v1/ledger/workers/$workerId/balance');
    return (j as List).map((e) => WagePeriod.fromJson(e as Map<String, dynamic>)).toList();
  }

  /// The worker's own days, for him to confirm or dispute — SRS R10.
  ///
  /// The route carries no worker id: the server reads it from the token. There
  /// is therefore nothing here for a modified client to point at somebody else.
  Future<List<WorkerDay>> myDays() async {
    final j = await _send('GET', 'v1/attendance/my-days') as Map<String, dynamic>;
    return ((j['days'] as List?) ?? const [])
        .map((d) => WorkerDay.fromJson(d as Map<String, dynamic>))
        .toList();
  }

  /// The worker confirming — or disputing — his own attendance, SRS R10.
  ///
  /// A dispute is the point of the whole feature, so [confirmed] is a required
  /// argument rather than defaulting to true. The work date is part of the
  /// address because attendance is stored partitioned by date.
  Future<void> confirmAttendance(
    String attendanceId,
    String workDate, {
    required bool confirmed,
  }) async {
    await _send(
      'POST',
      'v1/attendance/$attendanceId/worker-confirmation?workDate=$workDate',
      body: {'confirmed': confirmed, 'channel': 'WORKER_APP'},
    );
  }

  /* ── contractor and employer oversight ── */

  /// Sites this principal can see. A contractor sees a site he has workers on,
  /// even though the site belongs to the employer above him — the server
  /// decides that, not the app.
  Future<List<SiteSummary>> sites() async {
    final j = await _send('GET', 'v1/sites') as List;
    return j.map((s) => SiteSummary.fromJson(s as Map<String, dynamic>)).toList();
  }

  Future<Headcount> headcount(String siteId) async {
    final j = await _send('GET', 'v1/attendance/headcount/$siteId');
    return Headcount.fromJson(j as Map<String, dynamic>);
  }

  Future<List<ContractorScore>> contractorScores() async {
    final j = await _send('GET', 'v1/compliance/contractor-scores') as List;
    return j.map((c) => ContractorScore.fromJson(c as Map<String, dynamic>)).toList();
  }

  Future<List<FlaggedDay>> flagged({String? siteId}) async {
    final q = siteId == null ? '' : '?siteId=$siteId';
    final j = await _send('GET', 'v1/compliance/flagged$q') as Map<String, dynamic>;
    return ((j['items'] as List?) ?? const [])
        .map((f) => FlaggedDay.fromJson(f as Map<String, dynamic>))
        .toList();
  }

  /// Judge a flag.
  ///
  /// This records an opinion; it does not touch the attendance record or the
  /// wage. A correction is a reversing ledger entry, never an edit — which is
  /// why there is no "fix it" outcome here.
  Future<void> reviewFlag(
    String attendanceId,
    String workDate, {
    required String outcome,
    String? note,
  }) async {
    await _send(
      'POST',
      'v1/compliance/flagged/$attendanceId/review?workDate=$workDate',
      body: {'outcome': outcome, if (note != null && note.isNotEmpty) 'note': note},
    );
  }

  /* ── grievances ── */

  /// Raise a grievance.
  ///
  /// No worker id is sent. The server reads it from the token, so a worker
  /// cannot file under another name and this client offers no way to try.
  Future<Grievance> raiseGrievance({
    required GrievanceCategory category,
    required String description,
    String language = 'hi-IN',
  }) async {
    final j = await _send('POST', 'v1/grievances', body: {
      'category': category.wire,
      'description': description,
      'language': language,
      'channel': 'WORKER_APP',
    });
    return Grievance.fromJson(j as Map<String, dynamic>);
  }

  Future<List<Grievance>> grievances({String? status}) async {
    final q = status == null ? '' : '?status=$status';
    final j = await _send('GET', 'v1/grievances$q') as Map<String, dynamic>;
    return ((j['items'] as List?) ?? const [])
        .map((g) => Grievance.fromJson(g as Map<String, dynamic>))
        .toList();
  }

  Future<Grievance> grievance(String id) async {
    final j = await _send('GET', 'v1/grievances/$id');
    return Grievance.fromJson(j as Map<String, dynamic>);
  }

  /// Move a grievance along. The server requires a reason for any closing
  /// status — "resolved" with no words is how a backlog gets cleared without
  /// anything being fixed.
  Future<void> updateGrievance(String id, {required String status, String? note}) async {
    await _send('PATCH', 'v1/grievances/$id',
        body: {'status': status, if (note != null && note.isNotEmpty) 'note': note});
  }

  /// Show the grievance to the contractor so they can answer it. One-way.
  Future<void> discloseGrievance(String id, {String? note}) async {
    await _send('POST', 'v1/grievances/$id/disclose',
        body: {if (note != null && note.isNotEmpty) 'note': note});
  }

  /// An idempotency key derived from the batch itself.
  ///
  /// Every mutating endpoint requires the header, and it must be the SAME on a
  /// retry of the same batch — otherwise a reply lost on a bad connection is
  /// replayed as a second write. Deriving it from the content rather than
  /// generating a fresh one per attempt gives that for free: the same marks
  /// always produce the same key, and a different set never collides.
  static String _batchKey(String deviceId, List<QueuedMark> marks) {
    final refs = marks.map((m) => m.clientRef).toList()..sort();
    return sha256.convert(utf8.encode('$deviceId|${refs.join(',')}')).toString();
  }

  @override
  Future<List<MarkResult>> bulkSync(String deviceId, List<QueuedMark> marks) async {
    // Translate a refusal into the queue's own vocabulary at the boundary.
    // Left as ApiProblem it escaped sync() uncaught and stranded every row in
    // the batch as inFlight, invisible to pending() until a cold restart.
    final j = await _bulkSyncSend(
        idempotencyKey: _batchKey(deviceId, marks), body: {
      'deviceId': deviceId,
      'events': [
        for (final m in marks)
          {
            'clientRef': m.clientRef,
            'deploymentId': m.deploymentId,
            'workDate': m.workDate,
            'status': m.status,
            'hoursWorked': m.hoursWorked,
            'overtimeHours': m.overtimeHours,
            'capturedAt': m.capturedAt,
            'deviceId': deviceId,
            if (m.absenceReason != null) 'absenceReason': m.absenceReason,
            if (m.lat != null && m.lon != null)
              'geo': {'lat': m.lat, 'lon': m.lon, if (m.accuracyM != null) 'accuracyM': m.accuracyM},
          }
      ],
    });

    final results = ((j as Map<String, dynamic>)['results'] as List?) ?? const [];
    return results.map((e) {
      final r = e as Map<String, dynamic>;
      // The server reports an OUTCOME, not a boolean. Reading a non-existent
      // 'accepted' field yielded null for every row, so every mark the server
      // had actually taken was recorded here as rejected: it stayed queued,
      // consumed a retry attempt, and after twelve of them was parked as
      // failed while the server held it all along. The supervisor's "waiting
      // to send" banner would never clear.
      final outcome = r['outcome'] as String?;
      return MarkResult(
        clientRef: r['clientRef'] as String,
        accepted: outcome == 'ACCEPTED',
        eventId: r['eventId'] as String?,
        errorCode: outcome == 'DUPLICATE'
            ? (r['errorCode'] as String? ?? 'ATTENDANCE_ALREADY_MARKED')
            : r['errorCode'] as String?,
      );
    }).toList();
  }
}
