import { HttpStatus, Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import type { Principal } from '../auth/token.service';
import { AdvanceService, MOCK_LENDER } from './advance.service';
import { RiskClient, type AnomalyFeatures } from './risk.client';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

const rupees = (p: number | string) => Math.floor(Number(p) / 100);

/** The supervisor's gate opens at 07:20 site time; minutes after it feed the model. */
const GATE_OPENS = '07:20';

/**
 * The lending dashboard. Two views with different audiences, kept apart:
 *  - the lender's book: only workers with CREDIT consent in force, and only
 *    what the consent notice names (work days and earnings), by Shramik ID;
 *  - the platform's attendance risk: anomaly scores over every mark, with
 *    names, for the platform's own review queue. The lender never sees it.
 */
@Injectable()
export class LendingService {
  constructor(
    private readonly db: DbService,
    private readonly advance: AdvanceService,
    private readonly risk: RiskClient,
  ) {}

  private assertPlatform(principal: Principal) {
    if (principal.role !== 'PLATFORM_ADMIN') throw new ProblemException('FORBIDDEN', HttpStatus.FORBIDDEN, 'Platform admin only');
  }

  async book(principal: Principal) {
    this.assertPlatform(principal);
    const asOf = await this.advance.businessDate();
    const period = asOf.slice(0, 7);
    const consented = await this.db.query<Rec>(
      `SELECT w.id, w.shramik_id, min(c.granted_at) AS consented_at
         FROM consent_record c JOIN worker w ON w.id = c.worker_id
        WHERE c.purpose = 'CREDIT' AND c.revoked_at IS NULL AND (c.expires_at IS NULL OR c.expires_at > now())
        GROUP BY w.id, w.shramik_id ORDER BY w.shramik_id`);

    const rows = [];
    for (const w of consented) {
      const q = await this.advance.quote(w.id, asOf);
      const days = await this.db.queryOne<Rec>(
        `SELECT count(*) FILTER (WHERE status IN ('PRESENT','HALF_DAY')) AS present,
                count(*) FILTER (WHERE status IN ('PRESENT','HALF_DAY') AND attendance_on_hold(anomaly_flags, review_outcome)) AS flagged
           FROM attendance_event WHERE worker_id = $1 AND to_char(work_date,'YYYY-MM') = $2 AND work_date <= $3`,
        [w.id, period, asOf]);
      const last = await this.db.queryOne<Rec>(
        `SELECT status, principal_paise, fee_paise, to_char(due_date,'YYYY-MM-DD') AS due_date
           FROM advance WHERE worker_id = $1 AND status <> 'CANCELLED' ORDER BY created_at DESC LIMIT 1`, [w.id]);
      rows.push({
        shramikId: w.shramik_id as string,
        consentedOn: new Date(w.consented_at).toISOString().slice(0, 10),
        daysWorked: Number(days?.present ?? 0),
        daysUnderReview: Number(days?.flagged ?? 0),
        earnedRupees: rupees(q.el.earned_paise ?? 0),
        underReviewRupees: rupees(q.el.flagged_paise ?? 0),
        eligibleRupees: rupees(q.eligible),
        policyCeilingRupees: rupees(q.ceiling),
        limitRupees: rupees(q.limit),
        decision: q.decision,
        pOnTime: Math.round(q.model.p_on_time * 1000) / 1000,
        reasons: q.reasons.map(({ code, en }) => ({ code, en })),
        advance: last
          ? { status: last.status as string, amountRupees: rupees(last.principal_paise),
              repayRupees: rupees(Number(last.principal_paise) + Number(last.fee_paise)), dueDate: last.due_date as string }
          : null,
      });
    }
    return {
      asOf,
      wagePeriod: period,
      lender: MOCK_LENDER.nameEn,
      // What crosses to the lender is the consented record and the offer made
      // on it. Review holds, flags and the model's inputs are worked out on the
      // platform and shown here to the platform's own staff only.
      shared: 'this month\'s work days and earnings, by Shramik ID, for workers whose CREDIT consent is in force, ' +
        'and the offer made on them (limit and reasons) with the lender\'s own advances. Review holds and the model\'s inputs stay on the platform',
      metric: await this.advance.metrics(principal),
      workers: rows,
      mock: true,
    };
  }

  /** The features for every worked mark in the wage period, up to the business date. */
  private async marks(asOf: string) {
    return this.db.query<Rec>(
      `SELECT a.id, a.worker_id, to_char(a.work_date,'YYYY-MM-DD') AS work_date,
              GREATEST(0, EXTRACT(epoch FROM (a.captured_at AT TIME ZONE 'Asia/Kolkata')::time - TIME '${GATE_OPENS}') / 60) AS minutes_after_gate,
              CASE WHEN a.geo_lon IS NULL OR a.geo_lat IS NULL THEN 0
                   ELSE (point(a.geo_lon, a.geo_lat) <-> box(s.geofence)) * 111000 END                 AS metres_outside_fence,
              count(*) OVER (PARTITION BY a.device_id, a.work_date)                                      AS marks_same_device,
              GREATEST(0, a.work_date - d.start_date)                                                    AS days_since_enrolment,
              CASE WHEN a.liveness_score IS NOT NULL AND a.liveness_score < 0.5 THEN 1 ELSE 0 END       AS liveness_failed,
              GREATEST(0, EXTRACT(epoch FROM a.synced_at - a.captured_at) / 3600)                       AS sync_delay_hours
         FROM attendance_event a
         JOIN site s ON s.id = a.site_id
         JOIN deployment d ON d.id = a.deployment_id
        WHERE a.status IN ('PRESENT','HALF_DAY') AND to_char(a.work_date,'YYYY-MM') = $1 AND a.work_date <= $2`,
      [asOf.slice(0, 7), asOf]);
  }

  /**
   * Run the anomaly model over the wage period's marks. A mark at or over the
   * threshold gets MODEL_ANOMALY: it joins the human review queue and its wages
   * leave the advance base until a reviewer clears it. Nothing is deleted.
   */
  async scoreAttendance(principal: Principal) {
    this.assertPlatform(principal);
    const asOf = await this.advance.businessDate();
    const marks = await this.marks(asOf);
    const features: AnomalyFeatures[] = marks.map((m) => ({
      minutes_after_gate: Number(m.minutes_after_gate),
      metres_outside_fence: Number(m.metres_outside_fence),
      marks_same_device: Number(m.marks_same_device),
      days_since_enrolment: Number(m.days_since_enrolment),
      liveness_failed: Number(m.liveness_failed),
      sync_delay_hours: Number(m.sync_delay_hours),
    }));
    const { scores, threshold } = await this.risk.anomaly(features);
    let newlyFlagged = 0;
    await this.db.transaction(async (c) => {
      // Flagging a mark changes a worker's advance base. Take the same per-worker
      // lock an acceptance takes, so no loan is disbursed on a base this run is
      // changing. In a fixed order, so two scoring runs cannot deadlock.
      const flaggedWorkers = [...new Set(marks.filter((_, i) => scores[i]!.flag).map((m) => String(m.worker_id)))].sort();
      for (const w of flaggedWorkers) {
        await c.query(`SELECT pg_advisory_xact_lock(hashtext('advance:' || $1))`, [w]);
      }
      for (let i = 0; i < marks.length; i++) {
        const m = marks[i]!;
        const s = scores[i]!;
        await c.query(
          `INSERT INTO attendance_anomaly_score (attendance_event_id, work_date, score, flagged, features, model_version)
           VALUES ($1, $6::date, $2, $3, $4, $5)
           ON CONFLICT (attendance_event_id) DO UPDATE
             SET score = EXCLUDED.score, flagged = EXCLUDED.flagged, features = EXCLUDED.features,
                 model_version = EXCLUDED.model_version, scored_at = now()`,
          [m.id, s.score, s.flag, JSON.stringify(features[i]), this.risk.anomalyModelVersion, m.work_date]);
        // A mark a person has already reviewed keeps their decision: re-scoring
        // records the new score but does not send it back to the queue.
        if (s.flag) {
          const r = await c.query(
            `UPDATE attendance_event SET anomaly_flags = array_append(anomaly_flags, 'MODEL_ANOMALY')
              WHERE id = $1 AND work_date = $2::date AND reviewed_at IS NULL AND NOT ('MODEL_ANOMALY' = ANY(anomaly_flags))`,
            [m.id, m.work_date]);
          newlyFlagged += r.rowCount ?? 0;
        }
      }
    });
    return { asOf, scored: marks.length, flagged: scores.filter((s) => s.flag).length, newlyFlagged, threshold,
             modelVersion: this.risk.anomalyModelVersion };
  }

  /** Platform view: workers ranked by their most anomalous mark this period. */
  async attendanceRisk(principal: Principal) {
    this.assertPlatform(principal);
    const asOf = await this.advance.businessDate();
    const rows = await this.db.query<Rec>(
      `SELECT w.shramik_id, w.full_name, s.name AS site,
              count(*)                                     AS marks,
              count(*) FILTER (WHERE x.flagged)            AS model_flagged,
              max(x.score)                                 AS max_score,
              round(avg(x.score), 3)                       AS avg_score,
              count(*) FILTER (WHERE EXISTS (SELECT 1 FROM unnest(a.anomaly_flags) f WHERE f <> 'MODEL_ANOMALY')) AS rule_flagged,
              max(x.scored_at)                             AS scored_at,
              (array_agg(x.features ORDER BY x.score DESC))[1] AS top_features
         FROM attendance_anomaly_score x
         JOIN attendance_event a ON a.id = x.attendance_event_id AND a.work_date = x.work_date
         JOIN worker w ON w.id = a.worker_id
         JOIN site s ON s.id = a.site_id
        WHERE to_char(a.work_date,'YYYY-MM') = $1 AND a.work_date <= $2
        GROUP BY w.shramik_id, w.full_name, s.name
        ORDER BY max(x.score) DESC, w.shramik_id
        LIMIT 12`, [asOf.slice(0, 7), asOf]);
    return {
      asOf,
      scoredAt: rows[0]?.scored_at ? new Date(rows[0].scored_at).toISOString() : null,
      workers: rows.map((r) => ({
        shramikId: r.shramik_id as string,
        name: r.full_name as string,
        site: r.site as string,
        marks: Number(r.marks),
        modelFlagged: Number(r.model_flagged),
        ruleFlagged: Number(r.rule_flagged),
        maxScore: Number(r.max_score),
        avgScore: Number(r.avg_score),
        topFeatures: r.top_features as AnomalyFeatures,
      })),
    };
  }
}
