import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { fromDbBigint, formatRupees, type Paise } from '../common/money';
import { ProblemException } from '../common/problem';
import { nstr, str } from '../common/row';
import { ScopeService } from '../authz/scope.service';
import type { Principal } from '../auth/token.service';

export interface WageBalance {
  workerId: string;
  employerId: string | null;
  wagePeriod: string | null;
  grossEarnedPaise: Paise;
  deductionsPaise: Paise;
  /** Null for employer and contractor roles: an advance is the worker's loan from a lender. */
  advanceOutstandingPaise: Paise | null;
  settledPaise: Paise;
  netPayablePaise: Paise;
  netPayableDisplay: string;
}

export interface LedgerEntryView {
  id: string;
  entryGroupId: string;
  accountType: string;
  direction: 'DR' | 'CR';
  amountPaise: Paise;
  amountDisplay: string;
  sourceType: string;
  sourceId: string;
  reversesId: string | null;
  reasonCode: string | null;
  memo: string | null;
  effectiveDate: string;
  createdAt: string;
}

@Injectable()
export class LedgerService {
  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  /**
   * Balance for a worker, derived from entries — never stored.
   *
   * Scoped the same way `entries()` below is scoped, and for the same reason:
   * passing the worker gate is permission to ask about this worker, not
   * permission to read every employer he has ever had. Without the filter, a
   * contractor who engaged him for one day years ago could omit `employerId`
   * and read his balances — including `advance_outstanding_paise`, his debt —
   * at a rival.
   */
  async workerBalance(
    principal: Principal,
    workerId: string,
    period?: string,
    employerId?: string,
  ): Promise<WageBalance[]> {
    const params: unknown[] = [workerId];
    const where = ['worker_id = $1'];

    // Scope first, before any caller-supplied narrowing.
    //
    // Not simply `employer_id = ANY(visible)`: the ledger attributes an
    // accrual to the PRINCIPAL EMPLOYER who owns the site, while a supervisor
    // or contractor admin belongs to the contractor's organisation. Scoping
    // on the employer column alone would have shown a supervisor nothing at
    // all — correct isolation, useless product.
    //
    // The right set is the employers this principal is connected to FOR THIS
    // WORKER, which is the same relation `assertCanAccessWorker` uses to let
    // them through the door: a deployment of his, under my contractor or on
    // my employer's site.
    if (principal.role !== 'WORKER') {
      const visible = await this.scope.visibleOrganisations(principal);
      if (visible !== 'ALL') {
        if (visible.length === 0) return [];
        params.push(visible);
        where.push(
          `employer_id IN (
             SELECT s.employer_id
               FROM deployment d
               JOIN site s ON s.id = d.site_id
              WHERE d.worker_id = $1
                AND (d.contractor_id = ANY($${params.length}::uuid[])
                     OR s.employer_id = ANY($${params.length}::uuid[]))
           )`,
        );
      }
    }

    if (period) { params.push(period); where.push(`wage_period = $${params.length}`); }
    if (employerId) { params.push(employerId); where.push(`employer_id = $${params.length}`); }

    const rows = await this.db.query<Record<string, string | null>>(
      `SELECT worker_id, employer_id, wage_period,
              gross_earned_paise, deductions_paise,
              advance_outstanding_paise, settled_paise, net_payable_paise
         FROM worker_wage_balance
        WHERE ${where.join(' AND ')}
        ORDER BY wage_period DESC NULLS LAST`,
      params,
    );

    // An advance is a loan between the worker and a lender. The employer and
    // contractor see wages, not whether their worker has borrowed.
    const seesLoans = principal.role === 'WORKER' || principal.role === 'PLATFORM_ADMIN';
    return rows.map((r) => {
      const net = fromDbBigint(nstr(r, 'net_payable_paise'));
      return {
        workerId: str(r, 'worker_id'),
        employerId: nstr(r, 'employer_id'),
        wagePeriod: nstr(r, 'wage_period'),
        grossEarnedPaise: fromDbBigint(nstr(r, 'gross_earned_paise')),
        deductionsPaise: fromDbBigint(nstr(r, 'deductions_paise')),
        advanceOutstandingPaise: seesLoans ? fromDbBigint(nstr(r, 'advance_outstanding_paise')) : null,
        settledPaise: fromDbBigint(nstr(r, 'settled_paise')),
        netPayablePaise: net,
        netPayableDisplay: formatRupees(net),
      };
    });
  }

  /** Full entry history. Append-only, so this is the complete audit trail. */
  async entries(
    opts: {
      workerId?: string;
      employerId?: string;
      from?: string;
      to?: string;
      limit: number;
    },
    principal: Principal,
  ): Promise<{ items: LedgerEntryView[] }> {
    const params: unknown[] = [];
    const where: string[] = [];

    // Scope first, so a caller cannot read another employer's wage data by
    // omitting filters.
    if (principal.role === 'WORKER') {
      params.push(principal.workerId);
      where.push(`worker_id = $${params.length}`);
    } else {
      const visible = await this.scope.visibleOrganisations(principal);
      if (visible !== 'ALL') {
        if (visible.length === 0) return { items: [] };
        params.push(visible);
        where.push(`employer_id = ANY($${params.length}::uuid[])`);
      }
    }
    // Lender postings are the worker's and the lender's business, not the employer's.
    if (principal.role !== 'WORKER' && principal.role !== 'PLATFORM_ADMIN') where.push(`source_type <> 'advance'`);
    if (opts.workerId) { params.push(opts.workerId); where.push(`worker_id = $${params.length}`); }
    if (opts.employerId) { params.push(opts.employerId); where.push(`employer_id = $${params.length}`); }
    if (opts.from) { params.push(opts.from); where.push(`effective_date >= $${params.length}::date`); }
    if (opts.to) { params.push(opts.to); where.push(`effective_date <= $${params.length}::date`); }
    params.push(opts.limit);

    const rows = await this.db.query<Record<string, string | null>>(
      `SELECT id::text, entry_group_id, account_type, direction, amount_paise,
              source_type, source_id, reverses_id::text, reason_code, memo,
              effective_date, created_at
         FROM ledger_entry
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY id DESC
        LIMIT $${params.length}`,
      params,
    );

    return {
      items: rows.map((r) => {
        const amt = fromDbBigint(nstr(r, 'amount_paise'));
        return {
          id: str(r, 'id'),
          entryGroupId: str(r, 'entry_group_id'),
          accountType: str(r, 'account_type'),
          direction: str(r, 'direction') as 'DR' | 'CR',
          amountPaise: amt,
          amountDisplay: formatRupees(amt),
          sourceType: str(r, 'source_type'),
          sourceId: str(r, 'source_id'),
          reversesId: nstr(r, 'reverses_id'),
          reasonCode: nstr(r, 'reason_code'),
          memo: nstr(r, 'memo'),
          effectiveDate: str(r, 'effective_date'),
          createdAt: str(r, 'created_at'),
        };
      }),
    };
  }

  /**
   * Reverse a group. The only supported correction path — entries are never
   * edited, so a mistake is fixed by a visible counter-entry.
   */
  async reverseGroup(groupId: string, reason: string, actorId: string) {
    if (!reason || reason.trim().length < 3) {
      throw ProblemException.validation('A reversal reason is required');
    }
    // A lender's disbursal or repayment is corrected only through the advance
    // flow, which keeps the advance's status and the rail events in step.
    const kind = await this.db.queryOne<{ advance: boolean }>(
      `SELECT bool_or(source_type = 'advance') AS advance FROM ledger_entry WHERE entry_group_id = $1`, [groupId]);
    if (kind?.advance) {
      throw ProblemException.unprocessable('VALIDATION_FAILED', 'Lender postings cannot be reversed here',
        'An advance is corrected through the advance flow');
    }
    const row = await this.db.queryOne<{ group_id: string }>(
      `SELECT reverse_ledger_group($1, $2, $3) AS group_id`,
      [groupId, reason, actorId],
    );
    return { reversalGroupId: row?.group_id, reversedGroupId: groupId };
  }

  async chainIntegrity() {
    const { brokenLinks } = await this.db.verifyLedgerChain();
    return { intact: brokenLinks === 0, brokenLinks };
  }
}
