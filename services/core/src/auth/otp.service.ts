/**
 * One-time passcodes.
 *
 * Every decision here is a security decision. The notes explain why, because
 * a future change that looks harmless can quietly remove a control.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import { DeliveryService } from '../delivery/delivery.service';
import type { LanguageCode } from '../delivery/templates';
import { DemoLogin } from './demo-login';

export type OtpPurpose = 'LOGIN' | 'DEVICE_BINDING' | 'STEP_UP';

export interface OtpIssued {
  challengeId: string;
  expiresInSec: number;
  /** The channel the code was actually sent on, or null if all failed. */
  channel: 'SMS' | 'VOICE' | 'WHATSAPP' | 'CONSOLE' | null;
  /** True when the first-choice channel failed and a fallback carried it. */
  usedFallback: boolean;
  /** Present ONLY in non-production, so tests and local dev can proceed. */
  devCode?: string;
}

export interface OtpContext {
  ip?: string | undefined;
  userAgent?: string | undefined;
  deviceId?: string | undefined;
  /** Overrides the language-derived default. */
  channelPreference?: 'SMS' | 'VOICE' | undefined;
}

/** Policy constants, gathered so they are auditable in one place. */
export const OTP_POLICY = {
  DIGITS: 6,
  TTL_SECONDS: 300, // 5 minutes
  MAX_ATTEMPTS: 5,
  /** Per mobile, per window. Protects a worker from SMS bombing. */
  MAX_REQUESTS_PER_MOBILE: 3,
  /** Per source IP, per window. Protects the SMS budget from a script. */
  MAX_REQUESTS_PER_IP: 15,
  RATE_WINDOW_MINUTES: 15,
  /** Account lock after repeated total failures across challenges. */
  LOCKOUT_MINUTES: 30,
} as const;

/**
 * The per-network cap, raisable for an event where many people sign in from
 * one shared connection (OTP_MAX_REQUESTS_PER_IP). Never lowered below the
 * policy default by a bad value.
 */
export function maxRequestsPerIp(): number {
  const raw = Number(process.env['OTP_MAX_REQUESTS_PER_IP']);
  return Number.isInteger(raw) && raw > OTP_POLICY.MAX_REQUESTS_PER_IP
    ? raw
    : OTP_POLICY.MAX_REQUESTS_PER_IP;
}

@Injectable()
export class OtpService {
  private readonly log = new Logger(OtpService.name);
  private readonly pepper: string;
  private readonly exposeDevCode: boolean;

  constructor(
    private readonly db: DbService,
    private readonly config: ConfigService,
    private readonly delivery: DeliveryService,
  ) {
    const secret = this.config.get<string>('OTP_PEPPER');
    const env = this.config.get<string>('NODE_ENV') ?? 'development';

    if (!secret) {
      if (env === 'production') {
        // Refuse to boot rather than run with a predictable pepper.
        throw new Error(
          'OTP_PEPPER must be set in production. Refusing to start with a default.',
        );
      }
      this.log.warn('OTP_PEPPER unset — using a development default. Never do this in production.');
    }
    this.pepper = secret ?? 'dev-only-pepper-do-not-use-in-production';
    this.exposeDevCode = env !== 'production';
  }

  /**
   * HMAC rather than a bare hash: a 6-digit space is trivially rainbow-tabled,
   * so the server secret is what makes a stolen database useless on its own.
   */
  private hash(code: string, mobile: string): Buffer {
    return createHmac('sha256', this.pepper).update(`${mobile}:${code}`).digest();
  }

  /** crypto.randomInt, never Math.random — the latter is predictable. */
  private generateCode(): string {
    const max = 10 ** OTP_POLICY.DIGITS;
    return String(randomInt(0, max)).padStart(OTP_POLICY.DIGITS, '0');
  }

  /**
   * Issue a challenge.
   *
   * The caller must NOT vary its response on whether the mobile is registered.
   * See AuthService.requestOtp.
   */
  async issue(
    mobile: string,
    purpose: OtpPurpose,
    ctx: OtpContext,
  ): Promise<OtpIssued> {
    await this.enforceRateLimits(mobile, ctx.ip);

    const code = this.generateCode();
    const codeHash = this.hash(code, mobile);
    const expiresAt = new Date(Date.now() + OTP_POLICY.TTL_SECONDS * 1000);

    // A new request supersedes any live challenge, so only one code is ever
    // valid at a time. Consuming rather than deleting preserves the audit trail.
    const row = await this.db.transaction(async (client) => {
      await client.query(
        `UPDATE otp_challenge
            SET consumed_at = now()
          WHERE mobile = $1 AND purpose = $2 AND consumed_at IS NULL`,
        [mobile, purpose],
      );
      const res = await client.query<{ id: string }>(
        `INSERT INTO otp_challenge
           (mobile, purpose, code_hash, max_attempts, request_ip, user_agent,
            device_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          mobile, purpose, codeHash, OTP_POLICY.MAX_ATTEMPTS,
          ctx.ip ?? null, ctx.userAgent ?? null, ctx.deviceId ?? null, expiresAt,
        ],
      );
      return res.rows[0]!;
    });

    // The code goes to the delivery channel and nowhere else. It is never
    // logged, never returned in production, never written unhashed.
    const language = await this.languageFor(mobile);
    const outcome = await this.delivery.deliverOtp(
      row.id, mobile, code, language, ctx.channelPreference,
    );

    return {
      challengeId: row.id,
      expiresInSec: OTP_POLICY.TTL_SECONDS,
      channel: outcome.channel,
      usedFallback: outcome.usedFallback,
      // Outside production the code is always returned, so a developer need
      // not wait for an SMS. In production it is returned ONLY for the
      // reserved demo block — see demo-login.ts for why that exists and what
      // stops it applying to a real worker's number.
      ...(this.exposeDevCode || DemoLogin.isDemoMobile(this.config, mobile)
        ? { devCode: code }
        : {}),
    };
  }

  /**
   * The recipient's language.
   *
   * Taken from their profile where one exists. An unknown number gets Hindi,
   * which is the safest default in the pilot corridor — and because the
   * response must look identical whether or not the account exists, an
   * unregistered number still gets a rendered message.
   */
  private async languageFor(mobile: string): Promise<LanguageCode> {
    const row = await this.db.queryOne<{ language: string }>(
      `SELECT COALESCE(u.language, w.language, 'hi-IN') AS language
         FROM app_user u
         LEFT JOIN worker w ON w.id = u.worker_id
        WHERE u.mobile = $1`,
      [mobile],
    );
    return (row?.language ?? 'hi-IN') as LanguageCode;
  }

  /**
   * Verify a code against a challenge.
   *
   * Failure modes are deliberately indistinguishable to the caller: wrong
   * code, expired challenge and unknown challenge all return the same error.
   */
  async verify(challengeId: string, code: string): Promise<{ mobile: string }> {
    const challenge = await this.db.queryOne<{
      id: string;
      mobile: string;
      code_hash: Buffer;
      attempts: number;
      max_attempts: number;
      expired: boolean;
      consumed: boolean;
    }>(
      `SELECT id, mobile, code_hash, attempts, max_attempts,
              (expires_at <= now())      AS expired,
              (consumed_at IS NOT NULL)  AS consumed
         FROM otp_challenge WHERE id = $1`,
      [challengeId],
    );

    if (!challenge || challenge.consumed || challenge.expired) {
      throw this.invalidOtp();
    }
    if (challenge.attempts >= challenge.max_attempts) {
      await this.consume(challengeId);
      throw this.invalidOtp();
    }

    const expected = Buffer.from(challenge.code_hash);
    const actual = this.hash(code, challenge.mobile);

    // Constant time. A length check first, because timingSafeEqual throws on
    // a length mismatch — though both are SHA-256 so this is belt and braces.
    const ok =
      expected.length === actual.length && timingSafeEqual(expected, actual);

    if (!ok) {
      const remaining = await this.recordFailure(challengeId);
      if (remaining <= 0) {
        await this.lockAccount(challenge.mobile);
      }
      throw this.invalidOtp();
    }

    await this.consume(challengeId);
    return { mobile: challenge.mobile };
  }

  private async consume(challengeId: string): Promise<void> {
    await this.db.query(
      `UPDATE otp_challenge SET consumed_at = now() WHERE id = $1`,
      [challengeId],
    );
  }

  /** Returns attempts remaining. */
  private async recordFailure(challengeId: string): Promise<number> {
    const row = await this.db.queryOne<{ remaining: number }>(
      `UPDATE otp_challenge
          SET attempts = attempts + 1
        WHERE id = $1
        RETURNING (max_attempts - attempts) AS remaining`,
      [challengeId],
    );
    return row?.remaining ?? 0;
  }

  private async lockAccount(mobile: string): Promise<void> {
    await this.db.query(
      `UPDATE app_user
          SET locked_until = now() + ($2 || ' minutes')::interval
        WHERE mobile = $1`,
      [mobile, String(OTP_POLICY.LOCKOUT_MINUTES)],
    );
    this.log.warn(
      `Account for mobile ending ${mobile.slice(-4)} locked for ` +
        `${OTP_POLICY.LOCKOUT_MINUTES}m after exhausting OTP attempts`,
    );
  }

  private async enforceRateLimits(mobile: string, ip?: string): Promise<void> {
    const window = `${OTP_POLICY.RATE_WINDOW_MINUTES} minutes`;

    const byMobile = await this.db.queryOne<{ n: string }>(
      `SELECT count(*)::text AS n FROM otp_challenge
        WHERE mobile = $1 AND created_at > now() - $2::interval`,
      [mobile, window],
    );
    if (Number(byMobile?.n ?? 0) >= OTP_POLICY.MAX_REQUESTS_PER_MOBILE) {
      throw new ProblemException(
        'RATE_LIMITED', 429,
        'Too many verification codes requested',
        `Please wait ${OTP_POLICY.RATE_WINDOW_MINUTES} minutes before requesting another code.`,
      );
    }

    if (ip) {
      const byIp = await this.db.queryOne<{ n: string }>(
        `SELECT count(*)::text AS n FROM otp_challenge
          WHERE request_ip = $1::inet AND created_at > now() - $2::interval`,
        [ip, window],
      );
      if (Number(byIp?.n ?? 0) >= maxRequestsPerIp()) {
        this.log.warn(`IP ${ip} exceeded OTP request rate limit`);
        throw new ProblemException(
          'RATE_LIMITED', 429,
          'Too many requests from this network',
          'Please try again later.',
        );
      }
    }
  }

  /** One error for every failure mode. Do not add detail here. */
  private invalidOtp(): ProblemException {
    return new ProblemException(
      'UNAUTHENTICATED', 401,
      'Invalid or expired verification code',
      'Request a new code and try again.',
    );
  }

}
