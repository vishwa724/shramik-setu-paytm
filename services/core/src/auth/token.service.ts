/**
 * Token issuance.
 *
 * Access tokens are short-lived JWTs; refresh tokens are opaque random values
 * stored hashed and ROTATED on every use.
 *
 * The important property is family-based reuse detection. Rotation alone does
 * not stop a thief — it just means one of the two parties loses the race. But
 * whoever loses will eventually present a token that has already been used,
 * and that is unambiguous evidence of theft. At that point the entire family
 * is revoked and both parties are logged out, which is the correct outcome:
 * better to interrupt the legitimate user than to leave a session hijacked.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';

export type Role =
  | 'WORKER'
  | 'SUPERVISOR'
  | 'CONTRACTOR_ADMIN'
  | 'EMPLOYER_ADMIN'
  | 'COMPLIANCE_MANAGER'
  | 'FIELD_AGENT'
  | 'PLATFORM_ADMIN'
  | 'OMBUDSMAN'
  // A state government reading by geography rather than by employer. See
  // docs/adr/0009-state-jurisdictions.md.
  | 'STATE_LABOUR_DESTINATION'
  | 'STATE_LABOUR_SOURCE';

export interface Principal {
  userId: string;
  role: Role;
  organisationId: string | null;
  workerId: string | null;
  /** The state this officer reads for. Null for every non-jurisdiction role. */
  jurisdiction?: string | null;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  expiresInSec: number;
  principal: Principal;
}

export interface AccessTokenClaims {
  sub: string;
  role: Role;
  org: string | null;
  wid: string | null;
  /** State code for a jurisdiction role. Absent otherwise. */
  jur?: string | null;
}

export const TOKEN_POLICY = {
  ACCESS_TTL_SECONDS: 15 * 60,
  REFRESH_TTL_DAYS: 30,
  REFRESH_BYTES: 32,
} as const;

@Injectable()
export class TokenService {
  private readonly log = new Logger(TokenService.name);

  constructor(
    private readonly db: DbService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {
    const env = this.config.get<string>('NODE_ENV') ?? 'development';
    if (env === 'production' && !this.config.get<string>('JWT_SECRET')) {
      throw new Error('JWT_SECRET must be set in production. Refusing to start.');
    }
  }

  private hashToken(token: string): Buffer {
    // A 256-bit random token needs no key stretching; SHA-256 is sufficient
    // and keeps refresh verification cheap.
    return createHash('sha256').update(token).digest();
  }

  /** Issue a fresh pair, starting a new token family. */
  async issue(
    principal: Principal,
    ctx: { deviceId?: string | undefined; ip?: string | undefined },
  ): Promise<TokenPair> {
    const familyId = randomUUID();
    return this.mint(principal, familyId, ctx, null);
  }

  /**
   * Rotate. Verifies the presented token, revokes it, and issues a successor
   * in the same family.
   */
  async refresh(
    presented: string,
    ctx: { deviceId?: string | undefined; ip?: string | undefined },
  ): Promise<TokenPair> {
    const hash = this.hashToken(presented);

    const row = await this.db.queryOne<{
      id: string;
      user_id: string;
      family_id: string;
      already_revoked: boolean;
      expired: boolean;
      role: Role;
      organisation_id: string | null;
      worker_id: string | null;
      jurisdiction: string | null;
      is_active: boolean;
    }>(
      `SELECT rt.id, rt.user_id, rt.family_id,
              (rt.revoked_at IS NOT NULL) AS already_revoked,
              (rt.expires_at <= now())    AS expired,
              u.role, u.organisation_id, u.worker_id, u.jurisdiction, u.is_active
         FROM refresh_token rt
         JOIN app_user u ON u.id = rt.user_id
        WHERE rt.token_hash = $1`,
      [hash],
    );

    if (!row) throw this.invalidRefresh();

    // Reuse detected. The token was already rotated away, so somebody has a
    // copy. Kill the family — every session descended from that login.
    if (row.already_revoked) {
      const revoked = await this.db.queryOne<{ n: number }>(
        `SELECT revoke_token_family($1, 'REUSE_DETECTED') AS n`,
        [row.family_id],
      );
      this.log.error(
        `Refresh token reuse detected for user ${row.user_id}; ` +
          `revoked family ${row.family_id} (${revoked?.n ?? 0} tokens)`,
      );
      await this.db.query(
        `INSERT INTO audit_log (actor_id, action, subject_type, subject_id, detail)
         VALUES ($1::uuid, 'WRITE', 'refresh_token', $2::text, $3::jsonb)`,
        [
          row.user_id, row.family_id,
          JSON.stringify({ event: 'refresh_reuse_detected', ip: ctx.ip ?? null }),
        ],
      );
      throw this.invalidRefresh();
    }

    if (row.expired || !row.is_active) throw this.invalidRefresh();

    return this.mint(
      {
        userId: row.user_id,
        role: row.role,
        organisationId: row.organisation_id,
        workerId: row.worker_id,
        jurisdiction: row.jurisdiction ?? null,
      },
      row.family_id,
      ctx,
      row.id,
    );
  }

  /** Revoke an entire family — logout, or an administrative kill. */
  async revokeFamilyForToken(presented: string, reason: string): Promise<void> {
    const row = await this.db.queryOne<{ family_id: string }>(
      `SELECT family_id FROM refresh_token WHERE token_hash = $1`,
      [this.hashToken(presented)],
    );
    if (row) {
      await this.db.query(`SELECT revoke_token_family($1, $2)`, [row.family_id, reason]);
    }
    // Silent on an unknown token: revealing which tokens exist is a leak.
  }

  async revokeAllForUser(userId: string, reason: string): Promise<number> {
    const row = await this.db.queryOne<{ n: string }>(
      `WITH revoked AS (
         UPDATE refresh_token SET revoked_at = now(), revoked_reason = $2
          WHERE user_id = $1 AND revoked_at IS NULL
          RETURNING 1)
       SELECT count(*)::text AS n FROM revoked`,
      [userId, reason],
    );
    return Number(row?.n ?? 0);
  }

  verifyAccessToken(token: string): AccessTokenClaims {
    try {
      return this.jwt.verify<AccessTokenClaims>(token);
    } catch {
      throw new ProblemException(
        'UNAUTHENTICATED', 401, 'Invalid or expired access token',
      );
    }
  }

  private async mint(
    principal: Principal,
    familyId: string,
    ctx: { deviceId?: string | undefined; ip?: string | undefined },
    supersedes: string | null,
  ): Promise<TokenPair> {
    const claims: AccessTokenClaims = {
      sub: principal.userId,
      role: principal.role,
      org: principal.organisationId,
      wid: principal.workerId,
      jur: principal.jurisdiction ?? null,
    };
    const accessToken = this.jwt.sign(claims);

    const refreshToken = randomBytes(TOKEN_POLICY.REFRESH_BYTES).toString('base64url');
    const expiresAt = new Date(
      Date.now() + TOKEN_POLICY.REFRESH_TTL_DAYS * 86_400_000,
    );

    await this.db.transaction(async (client) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO refresh_token
           (user_id, family_id, token_hash, device_id, issued_ip, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [
          principal.userId, familyId, this.hashToken(refreshToken),
          ctx.deviceId ?? null, ctx.ip ?? null, expiresAt,
        ],
      );
      if (supersedes) {
        await client.query(
          `UPDATE refresh_token
              SET revoked_at = now(), revoked_reason = 'ROTATED', replaced_by = $2
            WHERE id = $1`,
          [supersedes, inserted.rows[0]!.id],
        );
      }
      await client.query(
        `UPDATE app_user SET last_login_at = now() WHERE id = $1`,
        [principal.userId],
      );
    });

    return {
      accessToken,
      refreshToken,
      expiresInSec: TOKEN_POLICY.ACCESS_TTL_SECONDS,
      principal,
    };
  }

  private invalidRefresh(): ProblemException {
    return new ProblemException(
      'UNAUTHENTICATED', 401, 'Invalid or expired refresh token',
      'Sign in again.',
    );
  }
}
