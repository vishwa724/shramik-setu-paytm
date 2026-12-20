/**
 * Database access. A thin, explicit layer over `pg` — no ORM.
 *
 * The schema carries the important invariants (deferred constraint triggers,
 * rules, exclusion constraints). An ORM would abstract exactly the things that
 * must not be abstracted here, and would tempt someone into an `UPDATE` on the
 * ledger that silently does nothing.
 */
import {
  Injectable,
  Logger,
  OnApplicationShutdown,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool, PoolClient, types } from 'pg';
import { createHash, randomUUID } from 'node:crypto';
import { ProblemException } from '../common/problem';

// bigint (OID 20) arrives as a string. Leave it that way — parsing it to a JS
// number here would silently lose precision on large paise amounts. Money is
// converted deliberately via fromDbBigint().
types.setTypeParser(types.builtins.INT8, (v) => v);
// numeric (OID 1700) likewise stays a string.
types.setTypeParser(types.builtins.NUMERIC, (v) => v);
// DATE as a plain 'YYYY-MM-DD' string, never a JS Date. A work_date is a
// calendar day; turning it into a timestamp invites timezone bugs.
types.setTypeParser(types.builtins.DATE, (v) => v);

export type Row = Record<string, unknown>;

export interface IdempotentResult<T> {
  replayed: boolean;
  statusCode: number;
  body: T;
}

@Injectable()
export class DbService implements OnModuleInit, OnApplicationShutdown {
  private readonly log = new Logger(DbService.name);
  private pool!: Pool;

  constructor(private readonly config: ConfigService) {}

  onModuleInit(): void {
    const url =
      this.config.get<string>('DATABASE_URL') ??
      'postgres://localhost:5432/shramik_dev';
    this.pool = new Pool({
      connectionString: url,
      max: Number(this.config.get('DB_POOL_MAX') ?? 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      // Statements that run long are a bug, and on a payday burst they are an
      // outage. Fail fast and loudly.
      statement_timeout: 15_000,
    });
    this.pool.on('error', (err) => this.log.error('idle client error', err.stack));
  }

  async onApplicationShutdown(): Promise<void> {
    await this.pool?.end();
  }

  async query<T extends Row = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pool.query<T>(sql, params);
    return res.rows;
  }

  async queryOne<T extends Row = Row>(
    sql: string,
    params: unknown[] = [],
  ): Promise<T | null> {
    const rows = await this.query<T>(sql, params);
    return rows[0] ?? null;
  }

  /**
   * Run work in a transaction. Deferred constraint triggers (the ledger
   * balance assertion) fire at COMMIT, so a group that fails to balance
   * throws here rather than at the INSERT.
   */
  async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackErr) {
        this.log.error('ROLLBACK failed', rollbackErr as Error);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Execute `fn` at most once for a given idempotency key.
   *
   * A replay with the same key returns the stored response. A replay with the
   * same key but a different body is a client bug and is rejected — silently
   * serving the earlier response would hide it.
   *
   * The key row is committed in its own transaction before the work begins, so
   * a concurrent duplicate request loses the race on the primary key rather
   * than both proceeding.
   */
  async withIdempotency<T>(
    key: string,
    endpoint: string,
    requestBody: unknown,
    actorId: string | null,
    fn: () => Promise<{ statusCode: number; body: T }>,
  ): Promise<IdempotentResult<T>> {
    const hash = createHash('sha256')
      .update(JSON.stringify(requestBody ?? null))
      .digest();

    const claimed = await this.queryOne<{ claimed: boolean }>(
      `INSERT INTO idempotency_key (key, endpoint, request_hash, actor_id)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (key) DO NOTHING
       RETURNING true AS claimed`,
      [key, endpoint, hash, actorId],
    );

    if (!claimed) {
      const existing = await this.queryOne<{
        endpoint: string;
        request_hash: Buffer;
        status: string;
        response_code: number | null;
        response_body: unknown;
        actor_id: string | null;
      }>(
        `SELECT endpoint, request_hash, status, response_code, response_body, actor_id
           FROM idempotency_key WHERE key = $1`,
        [key],
      );

      if (!existing) {
        // Purged between the two statements. Vanishingly rare; treat as fresh.
        return this.runAndRecord(key, fn);
      }
      // An idempotency record belongs to the actor who created it.
      //
      // Without this, a replay from a DIFFERENT caller with the same key and
      // the same body hash is served the original caller's cached response —
      // which for a bulk sync contains their attendance event ids. Exploiting
      // it needs the victim's deployment uuids, so it is not easy, but a
      // cached response crossing a tenant boundary is not something to leave
      // resting on how hard the ids are to guess.
      if (existing.actor_id !== actorId) {
        throw ProblemException.conflict(
          'IDEMPOTENCY_CONFLICT',
          'Idempotency key belongs to a different caller',
          'Use a key of your own.',
        );
      }
      if (
        existing.endpoint !== endpoint ||
        !hash.equals(Buffer.from(existing.request_hash))
      ) {
        throw ProblemException.conflict(
          'IDEMPOTENCY_CONFLICT',
          'Idempotency key reused with a different request',
          'This key was already used for a different endpoint or payload.',
        );
      }
      if (existing.status === 'IN_PROGRESS') {
        throw ProblemException.conflict(
          'IDEMPOTENCY_CONFLICT',
          'A request with this idempotency key is still in progress',
          'Retry shortly.',
        );
      }
      return {
        replayed: true,
        statusCode: existing.response_code ?? 200,
        body: existing.response_body as T,
      };
    }

    return this.runAndRecord(key, fn);
  }

  private async runAndRecord<T>(
    key: string,
    fn: () => Promise<{ statusCode: number; body: T }>,
  ): Promise<IdempotentResult<T>> {
    try {
      const { statusCode, body } = await fn();
      await this.query(
        `UPDATE idempotency_key
            SET status = 'COMPLETED', response_code = $2,
                response_body = $3, completed_at = now()
          WHERE key = $1`,
        [key, statusCode, JSON.stringify(body)],
      );
      return { replayed: false, statusCode, body };
    } catch (err) {
      // Mark FAILED and release the key, so a corrected retry can proceed.
      await this.query(`DELETE FROM idempotency_key WHERE key = $1`, [key]).catch(
        () => undefined,
      );
      throw err;
    }
  }

  newId(): string {
    return randomUUID();
  }

  async healthy(): Promise<boolean> {
    try {
      await this.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  /** Ledger chain integrity. Wired to a scheduled check; see ADR 0003. */
  async verifyLedgerChain(): Promise<{ brokenLinks: number }> {
    const row = await this.queryOne<{ n: string }>(
      'SELECT count(*)::text AS n FROM verify_ledger_chain()',
    );
    return { brokenLinks: Number(row?.n ?? 0) };
  }
}
