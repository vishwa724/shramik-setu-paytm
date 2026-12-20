import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import { OtpService, type OtpContext } from './otp.service';
import { TokenService, type Principal, type Role, type TokenPair } from './token.service';

export interface OtpRequestResult {
  challengeId: string;
  expiresInSec: number;
  /** The channel actually used, or null if every channel failed. */
  channel: 'SMS' | 'VOICE' | 'WHATSAPP' | 'CONSOLE' | null;
  usedFallback: boolean;
  devCode?: string;
}

@Injectable()
export class AuthService {
  private readonly log = new Logger(AuthService.name);

  constructor(
    private readonly db: DbService,
    private readonly otp: OtpService,
    private readonly tokens: TokenService,
  ) {}

  /**
   * Request a verification code.
   *
   * Deliberately does NOT reveal whether the mobile is registered. An attacker
   * must not be able to enumerate which numbers belong to workers on which
   * sites — that information is dangerous to the worker, not just to us.
   *
   * A challenge is created either way; only delivery is conditional.
   */
  async requestOtp(
    mobile: string,
    ctx: OtpContext,
    preferVoice = false,
  ): Promise<OtpRequestResult> {
    const user = await this.db.queryOne<{
      id: string;
      is_active: boolean;
      locked_until: string | null;
    }>(
      `SELECT id, is_active, locked_until FROM app_user WHERE mobile = $1`,
      [mobile],
    );

    if (user?.locked_until && new Date(user.locked_until) > new Date()) {
      // Worth being explicit here: a locked-out worker standing at a site gate
      // needs to know to wait, not to keep trying. Lockout is not a secret —
      // it is only reachable by someone who already knows the number.
      throw new ProblemException(
        'RATE_LIMITED', 429,
        'Account temporarily locked',
        'Too many failed attempts. Please try again in a little while.',
      );
    }

    const issued = await this.otp.issue(mobile, 'LOGIN', {
      ...ctx,
      channelPreference: preferVoice ? 'VOICE' : ctx.channelPreference,
    });

    if (!user || !user.is_active) {
      this.log.log(
        `OTP requested for unregistered or inactive mobile ending ${mobile.slice(-4)}`,
      );
    }

    return {
      challengeId: issued.challengeId,
      expiresInSec: issued.expiresInSec,
      // The channel that actually carried it, not the one we intended.
      channel: issued.channel,
      usedFallback: issued.usedFallback,
      ...(issued.devCode ? { devCode: issued.devCode } : {}),
    };
  }

  /** Verify a code and issue tokens. */
  async verifyOtp(
    challengeId: string,
    code: string,
    ctx: { deviceId?: string | undefined; ip?: string | undefined },
  ): Promise<TokenPair> {
    const { mobile } = await this.otp.verify(challengeId, code);

    const user = await this.db.queryOne<{
      id: string;
      role: Role;
      organisation_id: string | null;
      worker_id: string | null;
      jurisdiction: string | null;
      is_active: boolean;
      locked_until: string | null;
    }>(
      `SELECT id, role, organisation_id, worker_id, jurisdiction, is_active, locked_until
         FROM app_user WHERE mobile = $1`,
      [mobile],
    );

    // The code was correct but no account exists. Only reachable by someone
    // who controls the handset, so the generic error costs a legitimate user
    // nothing and tells an attacker nothing.
    if (!user || !user.is_active) {
      throw new ProblemException(
        'UNAUTHENTICATED', 401, 'Invalid or expired verification code',
      );
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) {
      throw new ProblemException('RATE_LIMITED', 429, 'Account temporarily locked');
    }

    // A successful login clears any lockout.
    await this.db.query(
      `UPDATE app_user SET locked_until = NULL WHERE id = $1`,
      [user.id],
    );

    const principal: Principal = {
      userId: user.id,
      role: user.role,
      organisationId: user.organisation_id,
      workerId: user.worker_id,
      jurisdiction: user.jurisdiction ?? null,
    };

    const pair = await this.tokens.issue(principal, ctx);

    await this.db.query(
      // subject_id is text and actor_id is uuid, so the same value must be
      // bound twice — Postgres cannot deduce one type for one parameter used
      // in two differently-typed columns.
      `INSERT INTO audit_log (actor_id, actor_role, action, subject_type, subject_id, detail)
       VALUES ($1::uuid, $2, 'LOGIN', 'app_user', $3::text, $4::jsonb)`,
      [
        user.id, user.role, user.id,
        JSON.stringify({ deviceId: ctx.deviceId ?? null, ip: ctx.ip ?? null }),
      ],
    );

    return pair;
  }

  refresh(token: string, ctx: { deviceId?: string | undefined; ip?: string | undefined }) {
    return this.tokens.refresh(token, ctx);
  }

  async logout(refreshToken: string): Promise<void> {
    await this.tokens.revokeFamilyForToken(refreshToken, 'LOGOUT');
  }
}
