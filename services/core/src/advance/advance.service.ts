import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import { ScopeService } from '../authz/scope.service';
import type { Principal } from '../auth/token.service';
import { RiskClient, type LimitFeatures } from './risk.client';
import { CONSENT_NOTICE_VERSION, KFS_VERSION, LOOKUP_DAYS, renderKfs } from './kfs';

/** PROTOTYPE: a MOCK lender. No real lender, account or rupee is involved. */
export const MOCK_LENDER = { code: 'MOCKLENDER', name: 'डेमो लेंडर (नकली, केवल प्रदर्शन)', nameEn: 'Demo Lender (MOCK, demonstration only)' };

const POLICY_SHARE = 0.5;           // at most 50% of eligible earned wages, ever
const MIN_ADVANCE_RUPEES = 500;
const FEE_RATE = 0.01;              // MOCK lender's flat fee, 1% of the amount
const OFFER_VALID_WORKING_DAYS = 3; // RBI KFS validity: at least 3 working days for loans of 7+ days
const KFS_FRESH_MINUTES = 30;       // the statement must have been heard recently, not merely issued

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rec = Record<string, any>;

/**
 * The worker's own words must be a clear, complete yes, and nothing else.
 * An unclear, conditional or partly negative answer means "ask again".
 */
const CLEAR_YES = new Set([
  'हाँ', 'हां', 'हाँ जी', 'हां जी', 'जी हाँ', 'जी हां', 'हँ', 'हँ जी',
  'हाँ मंज़ूर है', 'हाँ मंजूर है', 'मंज़ूर है', 'मंजूर है', 'हाँ स्वीकार है', 'स्वीकार है',
  'हाँ मैं स्वीकार करता हूँ', 'हाँ मैं स्वीकार करती हूँ', 'हाँ दे दीजिए', 'हाँ दीजिए', 'हाँ ठीक है',
  'हँ ठीक बा', 'हँ मंजूर बा',
  'haan', 'haan ji', 'han', 'ha', 'ji haan', 'yes', 'yes i accept', 'yes i agree', 'i accept', 'i agree',
]);
export function isClearYes(words: string): boolean {
  // "हाँ?" or "yes?" asks; it does not agree.
  if (/[?？]/.test(words ?? '')) return false;
  const w = (words ?? '').toLowerCase().replace(/[,.!?।"'“”]/g, ' ').replace(/\s+/g, ' ').trim();
  return CLEAR_YES.has(w);
}

/** SQL for a consent that is in force now. */
const CONSENT_IN_FORCE = `revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rupees = (p: number | string) => Math.floor(Number(p) / 100);

function addWorkingDays(from: Date, n: number): Date {
  const d = new Date(from);
  let added = 0;
  while (added < n) {
    d.setUTCDate(d.getUTCDate() + 1);
    const day = d.getUTCDay();
    if (day !== 0 && day !== 6) added++;
  }
  return d;
}

export interface OfferView {
  offerId: string;
  decision: 'OFFER' | 'DECLINE';
  limitRupees: number;
  eligibleRupees: number;
  earnedRupees: number;
  flaggedRupees: number;
  outstandingRupees: number;
  wagePeriod: string;
  lender: string;
  reasons: { code: string; hi: string; en: string }[];
  expiresAt: string;
}

@Injectable()
export class AdvanceService {
  private readonly log = new Logger('AdvanceService');

  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
    private readonly risk: RiskClient,
    private readonly config: ConfigService,
  ) {}

  /** The demo runs against a fixed business date so rehearsals are repeatable. */
  asOf(): string {
    return this.config.get<string>('DEMO_AS_OF') ?? new Date().toISOString().slice(0, 10);
  }

  /**
   * The business date: the demo's fixed date, moved forward by any simulated
   * payday. Once wages for a period have been paid in the simulation, the
   * clock is past that payday, so nobody borrows against paid wages.
   */
  async businessDate(): Promise<string> {
    const r = await this.db.queryOne<{ d: string | null }>(
      `SELECT to_char(max(occurred_on), 'YYYY-MM-DD') AS d FROM rail_event
        WHERE kind IN ('WAGE_CREDITED','AUTOPAY_DEBITED','AUTOPAY_FAILED')`);
    const base = this.asOf();
    return r?.d && r.d > base ? r.d : base;
  }

  private period(asOf: string): string {
    return asOf.slice(0, 7);
  }

  /** Payday for a monthly wage period: the 7th of the next month. */
  private payday(period: string): string {
    const [y = 1970, m = 1] = period.split('-').map(Number);
    const d = new Date(Date.UTC(m === 12 ? y + 1 : y, m === 12 ? 0 : m, 7));
    return d.toISOString().slice(0, 10);
  }

  /**
   * An offer is against one wage period's unpaid wages. Once the business date
   * has moved past that period (its payday ran), the offer's terms are stale.
   */
  private async assertCurrentPeriod(o: Rec) {
    if (o.wage_period !== this.period(await this.businessDate())) {
      throw ProblemException.unprocessable('VALIDATION_FAILED', 'Offer expired', 'Those wages have been paid; ask for a fresh offer');
    }
  }

  /** Only the worker can act on their own advance; an agent acts with their token. */
  private assertSelf(principal: Principal, workerId: string) {
    if (principal.role !== 'WORKER' || principal.workerId !== workerId) {
      throw new ProblemException('FORBIDDEN', HttpStatus.FORBIDDEN, 'Only the worker can do this for themselves');
    }
  }

  /**
   * A worker's earnings across employers, and their debt, are theirs. Employers
   * and contractors read wages through the scoped ledger API, not through here.
   */
  private async assertSelfOrPlatform(principal: Principal, workerId: string) {
    if (principal.role === 'PLATFORM_ADMIN') return;
    this.assertSelf(principal, workerId);
    await this.scope.assertCanAccessWorker(principal, workerId);
  }

  private async eligible(c: PoolClient | null, workerId: string, period: string, asOf: string): Promise<Rec> {
    const sql = `SELECT * FROM advance_eligible_paise($1, $2, $3::date)`;
    if (c) return (await c.query<Rec>(sql, [workerId, period, asOf])).rows[0] ?? {};
    return (await this.db.queryOne<Rec>(sql, [workerId, period, asOf])) ?? {};
  }

  async balance(principal: Principal, workerId: string) {
    await this.assertSelfOrPlatform(principal, workerId);
    const asOf = await this.businessDate();
    const period = this.period(asOf);
    const el = await this.eligible(null, workerId, period, asOf);
    const days = await this.db.queryOne<{ present: string; flagged: string }>(
      `SELECT count(*) FILTER (WHERE status <> 'ABSENT') AS present,
              count(*) FILTER (WHERE status <> 'ABSENT' AND attendance_on_hold(anomaly_flags, review_outcome)) AS flagged
         FROM attendance_event
        WHERE worker_id = $1 AND to_char(work_date, 'YYYY-MM') = $2 AND work_date <= $3`,
      [workerId, period, asOf]);
    const open = await this.openAdvance(workerId);
    return {
      wagePeriod: period,
      asOf,
      daysWorked: Number(days?.present ?? 0),
      daysUnderReview: Number(days?.flagged ?? 0),
      earnedRupees: rupees(el.earned_paise ?? 0),
      underReviewRupees: rupees(el.flagged_paise ?? 0),
      paidRupees: rupees(el.settled_paise ?? 0),
      payday: this.payday(period),
      openAdvance: open
        ? { amountRupees: rupees(open.principal_paise), repayRupees: rupees(Number(open.principal_paise) + Number(open.fee_paise)),
            dueDate: open.due_date, status: open.status }
        : null,
    };
  }

  private async openAdvance(workerId: string) {
    return this.db.queryOne<Rec>(
      `SELECT id, principal_paise, fee_paise, to_char(due_date,'YYYY-MM-DD') AS due_date, status
         FROM advance WHERE worker_id = $1 AND status IN ('ACCEPTED','DISBURSED','OVERDUE')`, [workerId]);
  }

  /** Everything the model sees comes from this worker's own record. */
  private async features(workerId: string, asOf: string): Promise<LimitFeatures> {
    const att = await this.db.queryOne<Rec>(
      `SELECT count(*) FILTER (WHERE status <> 'ABSENT')              AS present,
              count(*)                                                AS marked,
              count(*) FILTER (WHERE status <> 'ABSENT' AND attendance_on_hold(anomaly_flags, review_outcome)) AS flagged
         FROM attendance_event
        WHERE worker_id = $1 AND work_date > $2::date - 30 AND work_date <= $2::date`,
      [workerId, asOf]);
    const tenure = await this.db.queryOne<{ months: string }>(
      `SELECT COALESCE(($2::date - min(start_date)) / 30.0, 0) AS months
         FROM deployment WHERE worker_id = $1 AND start_date <= $2::date`, [workerId, asOf]);
    const prior = await this.db.queryOne<{ n: string; on_time: string }>(
      `SELECT count(*) AS n,
              count(*) FILTER (WHERE status = 'REPAID' AND repaid_at::date <= due_date + 3) AS on_time
         FROM advance WHERE worker_id = $1 AND status IN ('REPAID','OVERDUE')`, [workerId]);
    const present = Number(att?.present ?? 0);
    const marked = Number(att?.marked ?? 0);
    const n = Number(prior?.n ?? 0);
    return {
      days_worked_30: present,
      regularity: marked ? present / marked : 0,
      // No wage payment history in the prototype's record yet: a neutral value.
      wage_delay_days: 3,
      tenure_months: Number(tenure?.months ?? 0),
      flagged_share: present ? Number(att?.flagged ?? 0) / present : 0,
      prior_advances: n,
      prior_on_time_rate: n ? Number(prior?.on_time ?? 0) / n : 0.5,
    };
  }

  /**
   * What the worker could borrow right now, without recording an offer. The
   * offer and the lender's dashboard both use it, so they can never disagree.
   * No access check here: callers check first.
   */
  async quote(workerId: string, asOf: string) {
    const period = this.period(asOf);
    const el = await this.eligible(null, workerId, period, asOf);
    const eligible = Number(el.eligible_paise ?? 0);
    const open = await this.openAdvance(workerId);
    // What is still owed, fee included: the ceiling covers the worker's whole exposure.
    const outstanding = open ? Number(open.principal_paise) + Number(open.fee_paise) : 0;
    const ceiling = Math.max(Math.floor(eligible / 2) - outstanding, 0);

    const features = await this.features(workerId, asOf);
    const model = await this.risk.limit(features, eligible);
    // Policy over model: the model can only lower the ceiling, never raise it.
    let limit = Math.floor(Math.min(model.limit_paise, ceiling) / 10000) * 10000;
    const decision = model.decision === 'OFFER' && limit >= MIN_ADVANCE_RUPEES * 100 && !open ? 'OFFER' : 'DECLINE';
    if (decision === 'DECLINE') limit = 0;

    const reasons = [...model.reasons];
    if (open) reasons.unshift({ code: 'OPEN_ADVANCE', hi: 'पिछला एडवांस अभी चुकाना बाकी है', en: 'an earlier advance is still open', weight: 0 });
    if (Number(el.flagged_paise ?? 0) > 0) {
      reasons.push({ code: 'DAYS_UNDER_REVIEW', hi: 'जाँच वाले दिनों की मज़दूरी इसमें नहीं गिनी गई', en: 'wages for days under review are not counted', weight: 0 });
    }
    return { period, el, eligible, outstanding, ceiling, features, model, limit, decision, reasons, open } as const;
  }

  async offer(principal: Principal, workerId: string): Promise<OfferView> {
    await this.assertSelfOrPlatform(principal, workerId);
    const asOf = await this.businessDate();
    const { period, el, eligible, outstanding, ceiling, features, model, limit, decision, reasons } =
      await this.quote(workerId, asOf);

    const expires = addWorkingDays(new Date(), OFFER_VALID_WORKING_DAYS);
    const row = await this.db.queryOne<{ id: string; expires_at: string }>(
      `INSERT INTO advance_offer (worker_id, employer_id, wage_period, as_of, eligible_paise,
              outstanding_paise, ceiling_paise, limit_paise, decision, p_on_time, reasons,
              features, model_version, lender_code, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id, expires_at`,
      [workerId, el.employer_id ?? null, period, asOf, eligible, outstanding, ceiling, limit,
       decision, model.p_on_time, JSON.stringify(reasons), JSON.stringify(features),
       this.risk.modelVersion, MOCK_LENDER.code, expires.toISOString()]);

    return {
      offerId: row!.id,
      decision,
      limitRupees: rupees(limit),
      eligibleRupees: rupees(eligible),
      earnedRupees: rupees(el.earned_paise ?? 0),
      flaggedRupees: rupees(el.flagged_paise ?? 0),
      outstandingRupees: rupees(outstanding),
      wagePeriod: period,
      lender: MOCK_LENDER.nameEn,
      reasons: reasons.map(({ code, hi, en }) => ({ code, hi, en })),
      expiresAt: new Date(row!.expires_at).toISOString(),
    };
  }

  private async loadOffer(offerId: string, workerId: string) {
    const o = await this.db.queryOne<Rec>(
      `SELECT *, expires_at < now() AS expired FROM advance_offer WHERE id = $1 AND worker_id = $2`,
      [offerId, workerId]);
    if (!o) throw ProblemException.notFound('advance offer', offerId);
    if (o.decision !== 'OFFER') throw ProblemException.unprocessable('VALIDATION_FAILED', 'No advance was offered');
    if (o.expired) throw ProblemException.unprocessable('VALIDATION_FAILED', 'Offer expired', 'Ask for a fresh offer');
    await this.assertCurrentPeriod(o);
    return o;
  }

  /** Render, hash and record the KFS for a chosen amount. Returns the exact text to play. */
  async kfs(principal: Principal, workerId: string, offerId: string, amountRupees: number,
            language: string, channel: 'TEXT' | 'VOICE') {
    this.assertSelf(principal, workerId);
    const o = await this.loadOffer(offerId, workerId);
    const amount = Math.round(amountRupees);
    if (!Number.isFinite(amount) || amount < MIN_ADVANCE_RUPEES || amount % 100 !== 0) {
      throw ProblemException.validation(`Amount must be a multiple of 100 rupees, at least ${MIN_ADVANCE_RUPEES}`);
    }
    if (amount * 100 > Number(o.limit_paise)) {
      throw ProblemException.unprocessable('VALIDATION_FAILED', 'Amount is above the offered limit',
        `Limit is ${rupees(o.limit_paise)} rupees`);
    }
    const fee = Math.max(5, Math.round(amount * FEE_RATE));
    const asOf = await this.businessDate();
    const dueDate = this.payday(o.wage_period);
    const tenureDays = Math.max(1, Math.round((Date.parse(dueDate) - Date.parse(asOf)) / 86_400_000));
    const apr = Math.round((fee / amount) * (365 / tenureDays) * 1000) / 10;
    const k = renderKfs({ lenderName: language.startsWith('en') ? MOCK_LENDER.nameEn : MOCK_LENDER.name,
      amountRupees: amount, feeRupees: fee, repayRupees: amount + fee, dueDate, tenureDays, aprPercent: apr },
      language);
    const row = await this.db.queryOne<{ id: string }>(
      `INSERT INTO kfs_playback (offer_id, worker_id, amount_paise, fee_paise, kfs_version, language, text_sha256, text, channel)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [offerId, workerId, amount * 100, fee * 100, KFS_VERSION, k.language, k.sha256, k.text, channel]);
    return { kfsPlaybackId: row!.id, text: k.text, language: k.language, sha256: k.sha256,
             amountRupees: amount, feeRupees: fee, repayRupees: amount + fee, dueDate, aprPercent: apr };
  }

  /** The worker reads their loan statements again, any time. */
  async myStatements(principal: Principal, workerId: string) {
    this.assertSelf(principal, workerId);
    return this.db.query<Rec>(
      `SELECT a.id, a.status, a.principal_paise / 100 AS amount_rupees, (a.principal_paise + a.fee_paise) / 100 AS repay_rupees,
              to_char(a.due_date,'YYYY-MM-DD') AS due_date, k.text AS key_fact_statement, k.kfs_version
         FROM advance a JOIN kfs_playback k ON k.id = a.kfs_playback_id
        WHERE a.worker_id = $1 ORDER BY a.created_at DESC`, [workerId]);
  }

  /** The worker withdraws consent to share their record with the lender. Loans already taken are unaffected. */
  async withdrawConsent(principal: Principal, workerId: string, purpose: 'CREDIT' | 'INSURANCE') {
    this.assertSelf(principal, workerId);
    const rows = await this.db.query<{ id: string }>(
      `UPDATE consent_record SET revoked_at = now()
        WHERE worker_id = $1 AND purpose = $2 AND revoked_at IS NULL RETURNING id`, [workerId, purpose]);
    return { withdrawn: rows.length > 0 };
  }

  /**
   * Consent to share the worker's record with the lender (purpose CREDIT).
   * Needs a clear yes; an unclear answer records nothing.
   */
  async recordConsent(principal: Principal, workerId: string, purpose: 'CREDIT' | 'INSURANCE',
                      channel: 'TEXT' | 'VOICE', workerWords: string, language: string) {
    this.assertSelf(principal, workerId);
    if (!isClearYes(workerWords)) {
      throw ProblemException.unprocessable('CONSENT_REQUIRED', 'The worker has not clearly said yes', 'Nothing was recorded');
    }
    const existing = await this.db.queryOne<{ id: string }>(
      `SELECT id FROM consent_record WHERE worker_id = $1 AND purpose = $2 AND ${CONSENT_IN_FORCE}`, [workerId, purpose]);
    if (existing) return { consentId: existing.id, alreadyGiven: true };
    // A consent that has lapsed still holds the one-active-consent slot; close it
    // first so the new one can be recorded.
    await this.db.query(
      `UPDATE consent_record SET revoked_at = now()
        WHERE worker_id = $1 AND purpose = $2 AND revoked_at IS NULL AND expires_at IS NOT NULL AND expires_at <= now()`,
      [workerId, purpose]);
    const notice = purpose === 'CREDIT' ? CONSENT_NOTICE_VERSION : 'INSURANCE-NOMINEE-v1';
    const lang = ['hi-IN', 'bho-IN', 'en-IN'].includes(language) ? language : 'hi-IN';
    const row = await this.db.queryOne<{ id: string }>(
      // The notice shares this month's days and earnings: the consent lasts to the month's end.
      `INSERT INTO consent_record (worker_id, purpose, notice_version, language, granted_via, artefact_ref, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, date_trunc('month', now()) + interval '1 month') RETURNING id`,
      [workerId, purpose, notice, lang, channel === 'VOICE' ? 'VOICE' : 'WORKER_APP',
       `sha256:${sha(`${notice}\n${workerWords}`)}`]);
    return { consentId: row!.id, alreadyGiven: false };
  }

  /** Is there a CREDIT consent in force for this worker? */
  async hasCreditConsent(workerId: string): Promise<boolean> {
    return Boolean(await this.db.queryOne(
      `SELECT 1 FROM consent_record WHERE worker_id = $1 AND purpose = 'CREDIT' AND ${CONSENT_IN_FORCE}`, [workerId]));
  }

  /**
   * Accept: every check is repeated here, on the server, inside one
   * transaction under a per-worker lock, whatever the agent said. Then the
   * MOCK lender disburses and the ledger records the receivable.
   */
  async accept(principal: Principal, workerId: string, offerId: string, kfsPlaybackId: string,
               channel: 'TEXT' | 'VOICE', workerWords: string) {
    this.assertSelf(principal, workerId);
    if (!isClearYes(workerWords)) {
      throw ProblemException.unprocessable('VALIDATION_FAILED', 'The worker has not clearly said yes', 'Ask again, yes or no');
    }
    const asOf = await this.businessDate();

    const result = await this.db.transaction(async (c) => {
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('advance:' || $1))`, [workerId]);

      // Idempotent replay: the same offer accepted with the same statement returns the stored loan.
      const prev = (await c.query<Rec>(
        `SELECT id, status, kfs_playback_id, principal_paise, fee_paise, to_char(due_date,'YYYY-MM-DD') AS due_date
           FROM advance WHERE offer_id = $1 AND worker_id = $2`, [offerId, workerId])).rows[0];
      if (prev) {
        if (prev.kfs_playback_id !== kfsPlaybackId) {
          throw ProblemException.conflict('IDEMPOTENCY_CONFLICT', 'This offer was already accepted on different terms');
        }
        return { advance: prev, replay: true };
      }

      const o = (await c.query<Rec>(
        `SELECT *, expires_at < now() AS expired FROM advance_offer WHERE id = $1 AND worker_id = $2`, [offerId, workerId])).rows[0];
      if (!o) throw ProblemException.notFound('advance offer', offerId);
      if (o.decision !== 'OFFER') throw ProblemException.unprocessable('VALIDATION_FAILED', 'No advance was offered');
      if (o.expired) throw ProblemException.unprocessable('VALIDATION_FAILED', 'Offer expired', 'Ask for a fresh offer');
      await this.assertCurrentPeriod(o);

      const k = (await c.query<Rec>(
        `SELECT *, played_at < now() - ($3 || ' minutes')::interval AS stale
           FROM kfs_playback WHERE id = $1 AND offer_id = $2`, [kfsPlaybackId, offerId, String(KFS_FRESH_MINUTES)])).rows[0];
      if (!k) throw ProblemException.unprocessable('VALIDATION_FAILED', 'The Key Fact Statement was not played for this offer');
      if (k.stale) throw ProblemException.unprocessable('VALIDATION_FAILED', 'The Key Fact Statement must be played again');

      const open = (await c.query(`SELECT 1 FROM advance WHERE worker_id = $1 AND status IN ('ACCEPTED','DISBURSED','OVERDUE')`, [workerId])).rowCount;
      if (open) throw ProblemException.conflict('VALIDATION_FAILED', 'An earlier advance is still open');

      // FOR SHARE: a revocation cannot commit between this check and the disbursal.
      const consent = (await c.query<{ id: string }>(
        `SELECT id FROM consent_record WHERE worker_id = $1 AND purpose = 'CREDIT' AND ${CONSENT_IN_FORCE} FOR SHARE`, [workerId])).rows[0];
      if (!consent) throw ProblemException.unprocessable('CONSENT_REQUIRED', 'Consent to share the record with the lender is needed');

      // The policy ceiling, recomputed now, inside the transaction.
      const el = await this.eligible(c, workerId, o.wage_period, asOf);
      const ceiling = Math.floor(Number(el.eligible_paise ?? 0) * POLICY_SHARE);
      if (Number(k.amount_paise) > Math.min(ceiling, Number(o.limit_paise))) {
        throw ProblemException.unprocessable('VALIDATION_FAILED', 'Amount is above 50% of eligible earned wages');
      }

      const ins = await c.query<Rec>(
        `INSERT INTO advance (offer_id, kfs_playback_id, consent_id, worker_id, employer_id, wage_period,
                lender_code, principal_paise, fee_paise, acceptance_channel, acceptance_sha256, due_date)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         RETURNING id, status, principal_paise, fee_paise, to_char(due_date,'YYYY-MM-DD') AS due_date`,
        [offerId, kfsPlaybackId, consent.id, workerId, o.employer_id, o.wage_period, o.lender_code,
         k.amount_paise, k.fee_paise, channel, sha(`${k.text_sha256}\n${workerWords}`), this.payday(o.wage_period)]);
      const adv = ins.rows[0]!;
      await this.mockLenderDisburse(c, adv.id, workerId, o.employer_id, o.wage_period, Number(k.amount_paise), asOf);
      return { advance: { ...adv, status: 'DISBURSED' }, replay: false };
    });
    const a = result.advance;
    this.log.log(`advance ${a.id} ${result.replay ? 'replayed' : 'disbursed (MOCK)'}`);
    // Terms always come from the stored advance, never from this request.
    return { advanceId: a.id as string, status: a.status as string, replay: result.replay,
             amountRupees: rupees(a.principal_paise), repayRupees: rupees(Number(a.principal_paise) + Number(a.fee_paise)),
             dueDate: a.due_date as string, mock: true };
  }

  /**
   * MOCK lender: disburses to the worker's bank account by UPI and registers an
   * Autopay mandate on that account. In production these are the lender's and
   * the bank's events arriving by webhook; here we write them ourselves.
   */
  private async mockLenderDisburse(c: PoolClient, advanceId: string, workerId: string, employerId: string | null,
                                   period: string, amountPaise: number, asOf: string) {
    const loanRef = `MOCK-LOAN-${advanceId}`;
    const mandateRef = `MOCK-MANDATE-${advanceId}`;
    await c.query(
      `INSERT INTO rail_event (kind, advance_id, worker_id, wage_period, amount_paise, rail_ref, occurred_on, payload) VALUES
         ('LENDER_DISBURSED', $1, $2, $7, $3, $4, $6, '{"rail":"UPI","mock":true}'),
         ('AUTOPAY_MANDATE_ACTIVE', $1, $2, $7, 0, $5, $6, '{"mock":true}')`,
      [advanceId, workerId, amountPaise, loanRef, mandateRef, asOf, period]);
    const legs = [
      { account_type: 'WORKER_ADVANCE_RECEIVABLE', account_key: `ADV:${advanceId}:W:${workerId}`, direction: 'DR', amount_paise: amountPaise },
      { account_type: 'ESCROW_FUNDED', account_key: `LENDER:${MOCK_LENDER.code}`, direction: 'CR', amount_paise: amountPaise },
    ];
    await c.query(`SELECT post_ledger_group($1::jsonb, 'advance', $2, $3, $4, $5, $6, NULL, 'ADVANCE_DISBURSED', 'MOCK lender disbursal')`,
      [JSON.stringify(legs), advanceId, asOf, workerId, employerId, period]);
    await c.query(`UPDATE advance SET status = 'DISBURSED', lender_loan_ref = $2, mandate_ref = $3, disbursed_at = now() WHERE id = $1`,
      [advanceId, loanRef, mandateRef]);
  }

  /**
   * Look-up period: within LOOKUP_DAYS of disbursal the worker may return the
   * amount and close the loan with no fee. (The MOCK lender's policy.)
   */
  async returnInLookup(principal: Principal, workerId: string, advanceId: string, workerWords: string) {
    this.assertSelf(principal, workerId);
    if (!isClearYes(workerWords)) throw ProblemException.unprocessable('VALIDATION_FAILED', 'The worker has not clearly said yes');
    const asOf = await this.businessDate();
    return this.db.transaction(async (c) => {
      const a = (await c.query<Rec>(
        `SELECT *, ((SELECT occurred_on FROM rail_event e WHERE e.advance_id = advance.id AND e.kind = 'LENDER_DISBURSED') + $3::int) >= $4::date AS in_window FROM advance
          WHERE id = $1 AND worker_id = $2 FOR UPDATE`, [advanceId, workerId, LOOKUP_DAYS, asOf])).rows[0];
      if (!a) throw ProblemException.notFound('advance', advanceId);
      if (a.status !== 'DISBURSED') throw ProblemException.unprocessable('VALIDATION_FAILED', 'This advance is not open');
      if (!a.in_window) throw ProblemException.unprocessable('VALIDATION_FAILED', 'The look-up period has ended');
      await c.query(`INSERT INTO rail_event (kind, advance_id, worker_id, wage_period, amount_paise, rail_ref, occurred_on, payload)
                     VALUES ('WORKER_RETURNED', $1, $2, $3, $4, $5, $6, '{"rail":"UPI","mock":true}')`,
        [a.id, workerId, a.wage_period, a.principal_paise, `MOCK-RETURN-${a.id}`, asOf]);
      await this.postRepayment(c, a, asOf, 'ADVANCE_RETURNED_IN_LOOKUP');
      await c.query(`UPDATE advance SET status = 'CANCELLED', repaid_at = $2::date WHERE id = $1`, [a.id, asOf]);
      return { advanceId: a.id as string, status: 'CANCELLED', returnedRupees: rupees(a.principal_paise), feeRupees: 0, mock: true };
    });
  }

  private async postRepayment(c: PoolClient, a: Rec, date: string, reason: string) {
    const legs = [
      { account_type: 'ESCROW_FUNDED', account_key: `LENDER:${MOCK_LENDER.code}`, direction: 'DR', amount_paise: Number(a.principal_paise) },
      { account_type: 'WORKER_ADVANCE_RECEIVABLE', account_key: `ADV:${a.id}:W:${a.worker_id}`, direction: 'CR', amount_paise: Number(a.principal_paise) },
    ];
    await c.query(`SELECT post_ledger_group($1::jsonb, 'advance', $2, $3, $4, $5, $6, NULL, $7, 'MOCK repayment from worker account')`,
      [JSON.stringify(legs), a.id, date, a.worker_id, a.employer_id, a.wage_period, reason]);
  }

  /**
   * MOCK wage payment for one worker and period, once: the employer's bank
   * transfer settles the wage payable on the ledger and lands in the worker's
   * account. Idempotent by (worker, period).
   */
  private async mockWageCredit(c: PoolClient, workerId: string, period: string, date: string): Promise<number> {
    const ref = `MOCK-WAGE-${workerId}-${period}`;
    const done = await c.query(`SELECT 1 FROM rail_event WHERE rail_ref = $1`, [ref]);
    if (done.rowCount) return 0;
    const keys = await c.query<Rec>(
      `SELECT account_key, employer_id,
              SUM(CASE WHEN direction = 'CR' THEN amount_paise ELSE -amount_paise END) AS net
         FROM ledger_entry
        WHERE worker_id = $1 AND wage_period = $2 AND account_type = 'WORKER_WAGE_PAYABLE'
        GROUP BY account_key, employer_id
       HAVING SUM(CASE WHEN direction = 'CR' THEN amount_paise ELSE -amount_paise END) > 0`,
      [workerId, period]);
    let total = 0;
    for (const k of keys.rows) {
      const net = Number(k.net);
      total += net;
      const legs = [
        { account_type: 'WORKER_WAGE_PAYABLE', account_key: k.account_key, direction: 'DR', amount_paise: net },
        { account_type: 'ESCROW_FUNDED', account_key: `EMPLOYER:${k.employer_id}`, direction: 'CR', amount_paise: net },
      ];
      await c.query(`SELECT post_ledger_group($1::jsonb, 'payout', gen_random_uuid(), $2, $3, $4, $5, NULL, 'WAGES_PAID', 'MOCK employer bank transfer')`,
        [JSON.stringify(legs), date, workerId, k.employer_id, period]);
    }
    await c.query(`INSERT INTO rail_event (kind, worker_id, wage_period, amount_paise, rail_ref, occurred_on, payload)
                   VALUES ('WAGE_CREDITED', $1, $2, $3, $4, $5, '{"rail":"bank transfer from employer","mock":true}')`,
      [workerId, period, total, ref, date]);
    return total;
  }

  /**
   * MOCK payday for every disbursed advance: wages are paid, then the lender's
   * Autopay collects from the worker's own account. A worker in
   * `failWorkerIds` has an Autopay failure, so the metric responds to real events.
   */
  async simulatePayday(principal: Principal, opts: { date?: string; failWorkerIds?: string[] }) {
    if (principal.role !== 'PLATFORM_ADMIN') throw new ProblemException('FORBIDDEN', HttpStatus.FORBIDDEN, 'Platform admin only');
    if (this.config.get<string>('RAILS_MODE') !== 'mock') {
      throw ProblemException.unprocessable('VALIDATION_FAILED', 'Payday simulation runs only with RAILS_MODE=mock');
    }
    const due = await this.db.query<Rec>(`SELECT id, to_char(due_date,'YYYY-MM-DD') AS due_date FROM advance WHERE status = 'DISBURSED'`);
    const out: { advanceId: string; result: string }[] = [];
    for (const d of due) {
      const date = opts.date ?? d.due_date;
      await this.db.transaction(async (c) => {
        // Claim the advance; a concurrent run skips it.
        const a = (await c.query<Rec>(`SELECT * FROM advance WHERE id = $1 AND status = 'DISBURSED' FOR UPDATE`, [d.id])).rows[0];
        if (!a) return;
        await this.mockWageCredit(c, a.worker_id, a.wage_period, date);
        if (opts.failWorkerIds?.includes(a.worker_id)) {
          await c.query(`INSERT INTO rail_event (kind, advance_id, worker_id, wage_period, amount_paise, rail_ref, occurred_on, payload)
                         VALUES ('AUTOPAY_FAILED', $1, $2, $3, 0, $4, $5, '{"reason":"insufficient balance","mock":true}')`,
            [a.id, a.worker_id, a.wage_period, `MOCK-AP-FAIL-${a.id}`, date]);
          await c.query(`UPDATE advance SET status = 'OVERDUE' WHERE id = $1`, [a.id]);
          out.push({ advanceId: a.id, result: 'AUTOPAY_FAILED' });
          return;
        }
        const total = Number(a.principal_paise) + Number(a.fee_paise);
        await c.query(`INSERT INTO rail_event (kind, advance_id, worker_id, wage_period, amount_paise, rail_ref, occurred_on, payload)
                       VALUES ('AUTOPAY_DEBITED', $1, $2, $3, $4, $5, $6, '{"from":"worker own account","mock":true}')`,
          [a.id, a.worker_id, a.wage_period, total, `MOCK-AP-${a.id}`, date]);
        // Principal clears the receivable. The fee is the lender's revenue, not on our ledger.
        await this.postRepayment(c, a, date, 'ADVANCE_REPAID');
        await c.query(`UPDATE advance SET status = 'REPAID', repaid_at = $2::date WHERE id = $1`, [a.id, date]);
        out.push({ advanceId: a.id, result: 'REPAID' });
      });
    }
    return { processed: out.length, results: out, mock: true };
  }

  /**
   * The lender's metric, recomputed every time from ledger postings and rail
   * events up to the reporting date (the business date, or the latest
   * simulated event if later). An advance counts once it has matured:
   * cleared, Autopay failed, or 3 days past due. It is on time when its
   * receivable nets to zero, reversals included, within 3 days of the due date.
   * Advances returned in the look-up period are not loans that ran their course.
   */
  async metrics(principal: Principal, reportDate?: string) {
    if (principal.role !== 'PLATFORM_ADMIN') throw new ProblemException('FORBIDDEN', HttpStatus.FORBIDDEN, 'Platform admin only');
    const r = await this.db.queryOne<Rec>(
      `WITH rd AS (
         SELECT GREATEST($1::date, COALESCE((SELECT max(occurred_on) FROM rail_event), $1::date)) AS d
       ), post AS (
         SELECT adv.id, adv.principal_paise, adv.due_date,
                SUM(CASE WHEN le.direction = 'DR' THEN le.amount_paise ELSE -le.amount_paise END) AS net,
                bool_or(le.direction = 'DR' AND le.reverses_id IS NULL) AS disbursed,
                max(le.effective_date) AS last_posting
           FROM advance adv
           JOIN ledger_entry le ON le.source_id = adv.id AND le.account_type = 'WORKER_ADVANCE_RECEIVABLE'
           CROSS JOIN rd
          WHERE le.effective_date <= rd.d AND adv.status <> 'CANCELLED'
          GROUP BY adv.id, adv.principal_paise, adv.due_date
       ), a AS (
         SELECT post.*, (post.net = 0) AS cleared, rd.d,
                EXISTS (SELECT 1 FROM rail_event e WHERE e.advance_id = post.id
                          AND e.kind = 'AUTOPAY_FAILED' AND e.occurred_on <= rd.d) AS failed
           FROM post CROSS JOIN rd WHERE post.disbursed
       )
       SELECT to_char((SELECT d FROM rd), 'YYYY-MM-DD')                            AS report_date,
              count(*)                                                             AS disbursed,
              COALESCE(SUM(principal_paise), 0)                                    AS disbursed_paise,
              count(*) FILTER (WHERE cleared OR failed OR due_date + 3 < d)        AS due,
              count(*) FILTER (WHERE cleared AND last_posting <= due_date + 3)     AS on_time,
              count(*) FILTER (WHERE NOT cleared)                                  AS open
         FROM a`, [reportDate ?? (await this.businessDate())]);
    const due = Number(r?.due ?? 0);
    const onTime = Number(r?.on_time ?? 0);
    const rate = due ? onTime / due : null;
    return {
      reportDate: (r?.report_date as string | undefined) ?? '',
      advancesDisbursed: Number(r?.disbursed ?? 0),
      disbursedRupees: rupees(r?.disbursed_paise ?? 0),
      advancesDue: due,
      repaidWithin3Days: onTime,
      open: Number(r?.open ?? 0),
      onTimeRate: rate,
      target: 0.97,
      killLine: 0.90,
      status: rate === null ? 'NO_DATA' : rate >= 0.97 ? 'ON_TARGET' : rate >= 0.90 ? 'WATCH' : 'STOP',
      computedFrom: 'ledger postings and rail events up to the report date',
      mock: true,
    };
  }
}
