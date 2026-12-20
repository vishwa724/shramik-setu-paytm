import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProblemException } from '../common/problem';

export interface LimitFeatures {
  days_worked_30: number;
  regularity: number;
  wage_delay_days: number;
  tenure_months: number;
  flagged_share: number;
  prior_advances: number;
  prior_on_time_rate: number;
}

export interface AnomalyFeatures {
  minutes_after_gate: number;
  metres_outside_fence: number;
  marks_same_device: number;
  days_since_enrolment: number;
  liveness_failed: number;
  sync_delay_hours: number;
}

export interface LimitReason { code: string; hi: string; en: string; weight: number }

export interface LimitResult {
  p_on_time: number;
  share: number;
  limit_paise: number;
  decision: 'OFFER' | 'DECLINE';
  reasons: LimitReason[];
}

/** Client for the local risk service (services/risk). Core is its only caller. */
@Injectable()
export class RiskClient {
  private readonly log = new Logger('RiskClient');
  readonly modelVersion = 'limit-logreg-synthetic-v1';

  constructor(private readonly config: ConfigService) {}

  private get base(): string {
    return this.config.get<string>('RISK_URL') ?? 'http://127.0.0.1:8090';
  }

  readonly anomalyModelVersion = 'anomaly-iforest-synthetic-v1';

  /** Score attendance marks; 1 is most unlike normal. Same order as the input. */
  async anomaly(marks: AnomalyFeatures[]): Promise<{ scores: { score: number; flag: boolean }[]; threshold: number }> {
    if (!marks.length) return { scores: [], threshold: 0.8 };
    let res: Response;
    try {
      res = await fetch(`${this.base}/anomaly`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ marks }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (err) {
      this.log.error(`risk service unreachable: ${(err as Error).message}`);
      throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Risk service unavailable');
    }
    const body = ((await res.json().catch(() => null)) ?? { error: 'invalid JSON' }) as
      { scores?: { score: number; flag: boolean }[]; threshold?: number; error?: string };
    const valid = Array.isArray(body.scores) && body.scores.length === marks.length
      && body.scores.every((s) => s && typeof s.score === 'number' && s.score >= 0 && s.score <= 1 && typeof s.flag === 'boolean')
      && typeof body.threshold === 'number' && body.threshold > 0 && body.threshold <= 1;
    if (!res.ok || body.error || !valid) {
      throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Risk service error', body.error ?? 'malformed anomaly response');
    }
    return { scores: body.scores!, threshold: body.threshold! };
  }

  async limit(features: LimitFeatures, eligiblePaise: number): Promise<LimitResult> {
    let res: Response;
    try {
      res = await fetch(`${this.base}/limit`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ features, eligible_paise: eligiblePaise }),
        signal: AbortSignal.timeout(5000),
      });
    } catch (err) {
      this.log.error(`risk service unreachable: ${(err as Error).message}`);
      throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Risk service unavailable');
    }
    const body = ((await res.json().catch(() => null)) ?? { error: 'invalid JSON' }) as Partial<LimitResult> & { error?: string };
    const valid = typeof body.p_on_time === 'number' && body.p_on_time >= 0 && body.p_on_time <= 1
      && Number.isInteger(body.limit_paise) && (body.limit_paise ?? -1) >= 0
      && (body.decision === 'OFFER' || body.decision === 'DECLINE') && Array.isArray(body.reasons)
      && body.reasons.every((r) => r && typeof r.code === 'string' && typeof r.hi === 'string' && typeof r.en === 'string');
    if (!res.ok || body.error || !valid) {
      throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Risk service error', body.error ?? 'malformed limit response');
    }
    return body as LimitResult;
  }
}
