import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ScopeService } from '../authz/scope.service';
import { ProblemException } from '../common/problem';
import type { Principal } from '../auth/token.service';
import type { CreateUserDto, ListUsersDto, UpdateUserDto } from './admin.dto';
import { CROSS_TENANT_ROLES } from './admin.dto';

export interface AdminUser {
  id: string;
  mobile: string;
  fullName: string;
  role: string;
  organisationId: string | null;
  organisationName: string | null;
  workerId: string | null;
  language: string;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

/**
 * User administration.
 *
 * Until this existed the only way to give somebody a login was to INSERT a row
 * by hand, which meant no customer could be onboarded without a DBA.
 *
 * Two rules run through everything here:
 *
 *   1. An administrator may only act within their own organisation subtree.
 *      A contractor admin creating users for a rival contractor is the
 *      cross-tenant hole this service exists to not have.
 *   2. Users are deactivated, never deleted. A user id appears on attendance
 *      marks, ledger entries and the audit log; deleting the row would either
 *      break those references or orphan the evidence they exist to provide.
 */
@Injectable()
export class AdminService {
  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  private static readonly SELECT = `
    SELECT u.id, u.mobile, u.full_name, u.role, u.organisation_id,
           o.display_name AS organisation_name, u.worker_id, u.language,
           u.is_active, u.last_login_at, u.created_at
      FROM app_user u
      LEFT JOIN organisation o ON o.id = u.organisation_id`;

  async list(principal: Principal, filter: ListUsersDto): Promise<{
    items: AdminUser[];
    total: number;
  }> {
    const scoped = await this.scope.sqlFilter(principal, 'u.organisation_id', 1);

    const where: string[] = [scoped.sql];
    const params: unknown[] = [...scoped.params];
    const add = (sql: string, value: unknown) => {
      params.push(value);
      where.push(sql.replace('$?', `$${params.length}`));
    };

    if (filter.organisationId) add('u.organisation_id = $?', filter.organisationId);
    if (filter.role) add('u.role = $?', filter.role);
    if (!filter.includeInactive) where.push('u.is_active');
    if (filter.q) {
      // Name or mobile. A support call starts with one or the other.
      params.push(`%${filter.q}%`);
      where.push(`(u.full_name ILIKE $${params.length} OR u.mobile LIKE $${params.length})`);
    }

    const clause = where.filter(Boolean).join(' AND ');

    const rows = await this.db.query<Record<string, unknown>>(
      `${AdminService.SELECT}
        WHERE ${clause}
        ORDER BY u.is_active DESC, u.full_name
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, filter.limit, filter.offset],
    );

    const counted = await this.db.queryOne<{ n: string }>(
      `SELECT count(*)::text AS n FROM app_user u WHERE ${clause}`,
      params,
    );

    return {
      items: rows.map(AdminService.toUser),
      total: Number(counted?.n ?? 0),
    };
  }

  /**
   * A role that reads across every tenant may only be granted by a platform
   * administrator.
   *
   * Without this, any EMPLOYER_ADMIN or CONTRACTOR_ADMIN reaching
   * PATCH /admin/users/:id could set a user they control to OMBUDSMAN, which
   * ScopeService resolves to 'ALL' organisations — a complete tenant-isolation
   * bypass in a single call. The DTO alone is not enough: input validation is
   * not authorisation, and the enum is the kind of list that grows.
   */
  private assertMayAssignRole(principal: Principal, role: string | undefined): void {
    if (role === undefined) return;
    if (!(CROSS_TENANT_ROLES as readonly string[]).includes(role)) return;
    if (principal.role === 'PLATFORM_ADMIN') return;
    throw new ProblemException(
      'FORBIDDEN',
      403,
      'Not permitted to assign this role',
      `${role} can read across every employer. Only a platform administrator may grant it.`,
    );
  }

  /**
   * A worker's login may only be created on a number that worker already has.
   *
   * Being allowed to SEE a worker is not being allowed to BE him. Without
   * this, an administrator could create a WORKER login carrying someone
   * else's worker id and a mobile they control, collect the one-time code on
   * their own handset, and sign in as that worker: his wages, his days, and
   * the ability to confirm or dispute his attendance on his behalf. The
   * worker-gate check above does not help, because it asks whether the
   * administrator may see the worker, which they can.
   *
   * The anchor is the number recorded on the worker at enrolment, taken by a
   * field agent against a consent artefact. If it has genuinely changed, the
   * worker record is corrected first — which leaves a trail, and is the point.
   */
  private async assertMobileBelongsToWorker(workerId: string, mobile: string): Promise<void> {
    const row = await this.db.queryOne<{ ok: boolean }>(
      `SELECT (mobile = $2 OR alternate_mobile = $2) AS ok
         FROM worker WHERE id = $1`,
      [workerId, mobile],
    );
    if (!row) throw ProblemException.notFound('Worker', workerId);
    if (!row.ok) {
      throw new ProblemException(
        'FORBIDDEN',
        403,
        'That mobile number is not on this worker\u2019s record',
        'A worker signs in on his own number. Correct the worker record first '
          + 'if it has changed.',
      );
    }
  }

  async create(principal: Principal, dto: CreateUserDto): Promise<AdminUser> {
    this.assertMayAssignRole(principal, dto.role);

    if (dto.organisationId) {
      await this.assertOrganisationInScope(principal, dto.organisationId);
    } else if (principal.role !== 'PLATFORM_ADMIN') {
      // Only a platform admin may create a user belonging to nobody. For
      // anyone else an omitted organisation means their own.
      dto = { ...dto, organisationId: principal.organisationId ?? undefined };
    }

    if (dto.workerId) {
      // Reuses the same check the rest of the system uses, so a login cannot
      // be attached to a worker the administrator cannot otherwise see.
      await this.scope.assertCanAccessWorker(principal, dto.workerId);
      await this.assertMobileBelongsToWorker(dto.workerId, dto.mobile);
    }

    const row = await this.db
      .queryOne<Record<string, unknown>>(
        `WITH inserted AS (
           INSERT INTO app_user
             (mobile, full_name, role, organisation_id, worker_id, language, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, true)
           RETURNING *
         )
         SELECT i.id, i.mobile, i.full_name, i.role, i.organisation_id,
                o.display_name AS organisation_name, i.worker_id, i.language,
                i.is_active, i.last_login_at, i.created_at
           FROM inserted i
           LEFT JOIN organisation o ON o.id = i.organisation_id`,
        [
          dto.mobile,
          dto.fullName,
          dto.role,
          dto.organisationId ?? null,
          dto.workerId ?? null,
          dto.language,
        ],
      )
      .catch((err: unknown) => {
        // One mobile, one login. Say so plainly rather than leaking a
        // constraint name — but do NOT reveal whose it is.
        if (String(err).includes('app_user_mobile_key')) {
          throw new ProblemException(
            'MOBILE_ALREADY_REGISTERED',
            409,
            'That mobile number already has a login',
            'Each mobile number can hold one login. Deactivate the existing one first.',
          );
        }
        throw err;
      });

    if (!row) throw new ProblemException('INTERNAL_ERROR', 500, 'Could not create the user');

    await this.audit(principal, 'user.create', row['id'] as string, {
      role: dto.role,
      organisationId: dto.organisationId ?? null,
    });

    return AdminService.toUser(row);
  }

  async update(principal: Principal, userId: string, dto: UpdateUserDto): Promise<AdminUser> {
    const existing = await this.db.queryOne<{ organisation_id: string | null; role: string }>(
      `SELECT organisation_id, role FROM app_user WHERE id = $1`,
      [userId],
    );
    if (!existing) throw new ProblemException('NOT_FOUND', 404, 'No such user');

    // Scope is checked against where the user is NOW, so an administrator
    // cannot reach outside their subtree by editing someone into it.
    if (existing.organisation_id) {
      await this.assertOrganisationInScope(principal, existing.organisation_id);
    } else if (principal.role !== 'PLATFORM_ADMIN') {
      throw new ProblemException('FORBIDDEN', 403, 'Not permitted to change this user');
    }

    if (dto.organisationId) {
      await this.assertOrganisationInScope(principal, dto.organisationId);
    }

    // A platform admin's row is not editable through this API, for the same
    // reason the role is not assignable through it.
    if (existing.role === 'PLATFORM_ADMIN') {
      throw new ProblemException(
        'FORBIDDEN',
        403,
        'Platform administrator accounts are not editable here',
      );
    }

    // The same reasoning applies to anyone already holding a cross-tenant
    // role: a tenant administrator must not be able to edit, move or rename
    // the account that reads every employer.
    if (
      (CROSS_TENANT_ROLES as readonly string[]).includes(existing.role) &&
      principal.role !== 'PLATFORM_ADMIN'
    ) {
      throw new ProblemException(
        'FORBIDDEN',
        403,
        'Not permitted to change this user',
      );
    }

    // Nobody changes their own role. Promotion is something another
    // administrator does to you, never something you do to yourself — and it
    // closes the shortest path to the escalation guarded above.
    if (userId === principal.userId && dto.role !== undefined) {
      throw new ProblemException(
        'CANNOT_CHANGE_OWN_ROLE',
        409,
        'You cannot change your own role',
        'Ask another administrator to do it.',
      );
    }

    // Granting a cross-tenant role is the escalation path; refuse it here too,
    // not only on create.
    this.assertMayAssignRole(principal, dto.role);

    // Nobody may switch off their own account. It is always a mistake, and it
    // is a mistake that locks the person who made it out of fixing it.
    if (userId === principal.userId && dto.isActive === false) {
      throw new ProblemException(
        'CANNOT_DEACTIVATE_SELF',
        409,
        'You cannot deactivate your own account',
        'Ask another administrator to do it.',
      );
    }

    const sets: string[] = [];
    const params: unknown[] = [];
    const set = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };

    if (dto.fullName !== undefined) set('full_name', dto.fullName);
    if (dto.role !== undefined) set('role', dto.role);
    if (dto.organisationId !== undefined) set('organisation_id', dto.organisationId);
    if (dto.language !== undefined) set('language', dto.language);
    if (dto.isActive !== undefined) set('is_active', dto.isActive);

    params.push(userId);
    const row = await this.db.queryOne<Record<string, unknown>>(
      `WITH updated AS (
         UPDATE app_user SET ${sets.join(', ')} WHERE id = $${params.length} RETURNING *
       )
       SELECT u.id, u.mobile, u.full_name, u.role, u.organisation_id,
              o.display_name AS organisation_name, u.worker_id, u.language,
              u.is_active, u.last_login_at, u.created_at
         FROM updated u
         LEFT JOIN organisation o ON o.id = u.organisation_id`,
      params,
    );

    if (!row) throw new ProblemException('NOT_FOUND', 404, 'No such user');

    await this.audit(principal, 'user.update', userId, dto as Record<string, unknown>);
    return AdminService.toUser(row);
  }

  /**
   * An administrator's own organisation subtree.
   *
   * Uses the same recursive CTE the rest of the system scopes on, so there is
   * one definition of "beneath me" rather than two that can drift apart.
   */
  private async assertOrganisationInScope(
    principal: Principal,
    organisationId: string,
  ): Promise<void> {
    const visible = await this.scope.visibleOrganisations(principal);
    if (visible === 'ALL') return;
    if (!visible.includes(organisationId)) {
      // 404 rather than 403: confirming that an organisation exists is itself
      // a disclosure to somebody outside its chain.
      throw new ProblemException('NOT_FOUND', 404, 'No such organisation');
    }
  }

  private async audit(
    principal: Principal,
    action: string,
    subjectId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await this.db.query(
      `INSERT INTO audit_log (actor_id, actor_role, action, subject_type, subject_id, detail)
       VALUES ($1::uuid, $2, $3, 'app_user', $4::uuid, $5::jsonb)`,
      [principal.userId, principal.role, action, subjectId, JSON.stringify(detail)],
    );
  }

  private static toUser(row: Record<string, unknown>): AdminUser {
    return {
      id: row['id'] as string,
      mobile: row['mobile'] as string,
      fullName: row['full_name'] as string,
      role: row['role'] as string,
      organisationId: (row['organisation_id'] as string | null) ?? null,
      organisationName: (row['organisation_name'] as string | null) ?? null,
      workerId: (row['worker_id'] as string | null) ?? null,
      language: row['language'] as string,
      isActive: row['is_active'] as boolean,
      lastLoginAt: (row['last_login_at'] as string | null) ?? null,
      createdAt: row['created_at'] as string,
    };
  }
}
