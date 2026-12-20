import { Injectable } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { ScopeService } from '../authz/scope.service';
import { str, nstr } from '../common/row';
import type { Principal } from '../auth/token.service';

export interface RosterWorker {
  deploymentId: string;
  workerId: string;
  shramikId: string;
  fullName: string;
  trade: string | null;
  skillGrade: string;
  ratePaise: number;
  inductionCompleted: boolean;
}

export interface RosterGang {
  id: string;
  name: string;
  trade: string | null;
  contractorId: string;
  contractorName: string;
  workers: RosterWorker[];
}

export interface RosterSite {
  id: string;
  name: string;
  district: string;
  state: string;
  employerName: string;
  gangs: RosterGang[];
  /** Workers deployed to the site but not attached to any gang. */
  unassigned: RosterWorker[];
}

export interface Roster {
  sites: RosterSite[];
  workerCount: number;
  generatedAt: string;
}

/**
 * The supervisor app's one download.
 *
 * Everything needed to mark attendance offline, in a single request: sites,
 * their gangs, and each worker with the **deployment id** that attendance is
 * actually recorded against.
 *
 * One call rather than several because the supervisor pays for the data and
 * often has one bar of signal for a few seconds at the site gate. Three
 * chained requests means three chances to fail.
 */
@Injectable()
export class RosterService {
  constructor(
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  /** Has anyone actually assigned this supervisor to a gang? */
  private async hasAssignedGangs(userId: string): Promise<boolean> {
    const row = await this.db.queryOne<{ ok: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM gang WHERE supervisor_id = $1 AND is_active
       ) AS ok`,
      [userId],
    );
    return row?.ok === true;
  }

  async forPrincipal(principal: Principal, siteId?: string): Promise<Roster> {
    if (siteId) {
      await this.scope.assertCanAccessSite(principal, siteId);
    }

    const params: unknown[] = [];
    const conditions: string[] = [];

    if (siteId) {
      params.push(siteId);
      conditions.push(`s.id = $${params.length}`);
    }

    // Same visibility rule as elsewhere: an employer sees their own sites, a
    // contractor sees the sites they are engaged on via a gang or a worker.
    const filter = await this.scope.sqlFilter(principal, 's.employer_id', params.length + 1);
    if (filter.sql === 'FALSE') {
      return { sites: [], workerCount: 0, generatedAt: new Date().toISOString() };
    }
    // Which DEPLOYMENTS may be read once a site is visible. A contractor
    // reaches a large site through one gang of their own, alongside however
    // many rivals work the same site; without this the roster returned every
    // active deployment there — names, shramik ids and rate_paise, which is
    // the number a competitor bids against.
    let depScope = '';
    if (filter.sql === 'TRUE') {
      conditions.push('TRUE');
    } else {
      params.push(...filter.params);
      const idx = params.length;
      depScope = `AND (d.contractor_id = ANY($${idx}::uuid[])
                       OR s.employer_id = ANY($${idx}::uuid[]))`;
      conditions.push(
        `(${filter.sql}
           OR EXISTS (SELECT 1 FROM gang g2
                       WHERE g2.site_id = s.id
                         AND g2.contractor_id = ANY($${idx}::uuid[])
                         AND g2.is_active)
           OR EXISTS (SELECT 1 FROM deployment d2
                       WHERE d2.site_id = s.id
                         AND d2.contractor_id = ANY($${idx}::uuid[])
                         AND d2.status = 'ACTIVE'))`,
      );
    }

    // A supervisor should see their own gangs, not every gang on a large site.
    //
    // But if nobody has assigned them a gang yet, showing nothing would mean a
    // supervisor opens the app to a blank screen at 7am and cannot work, with
    // no way to tell a misconfiguration from an empty site. So an unassigned
    // supervisor falls back to their contractor's gangs: seeing slightly more
    // than ideal is a far better failure than being locked out.
    const supervisorOnly =
      principal.role === 'SUPERVISOR' && (await this.hasAssignedGangs(principal.userId));
    if (supervisorOnly) {
      params.push(principal.userId);
      const sup = params.length;
      conditions.push(
        `EXISTS (SELECT 1 FROM gang g3
                  WHERE g3.site_id = s.id AND g3.supervisor_id = $${sup})`,
      );
      // ...and the ROWS too, not only the sites. The condition above decides
      // which sites appear; without this the roster then listed every
      // deployment at those sites belonging to the same contractor branch,
      // including gangs assigned to other supervisors — which is precisely
      // what the comment above says it is avoiding.
      depScope += ` AND d.gang_id IN (SELECT id FROM gang
                                       WHERE supervisor_id = $${sup}
                                         AND is_active)`;
    }

    const rows = await this.db.query<Record<string, unknown>>(
      `SELECT s.id   AS site_id,
              s.name AS site_name,
              s.district, s.state,
              emp.legal_name AS employer_name,
              g.id   AS gang_id,
              g.name AS gang_name,
              g.trade AS gang_trade,
              g.contractor_id,
              con.legal_name AS contractor_name,
              d.id   AS deployment_id,
              d.worker_id,
              d.trade AS worker_trade,
              d.skill_grade,
              d.rate_paise::text AS rate_paise,
              (d.induction_completed_at IS NOT NULL) AS induction_completed,
              w.shramik_id,
              w.full_name
         FROM site s
         JOIN organisation emp ON emp.id = s.employer_id
         LEFT JOIN deployment d
                ON d.site_id = s.id
               AND d.status = 'ACTIVE'
               ${depScope}
         LEFT JOIN worker w       ON w.id = d.worker_id
         LEFT JOIN gang g         ON g.id = d.gang_id AND g.is_active
         LEFT JOIN organisation con ON con.id = d.contractor_id
        WHERE s.status = 'ACTIVE'
          AND ${conditions.join(' AND ')}
        ORDER BY s.name, g.name NULLS LAST, w.full_name`,
      params,
    );

    const sites = new Map<string, RosterSite>();
    let workerCount = 0;

    for (const r of rows) {
      const sid = str(r, 'site_id');
      let site = sites.get(sid);
      if (!site) {
        site = {
          id: sid,
          name: str(r, 'site_name'),
          district: str(r, 'district'),
          state: str(r, 'state'),
          employerName: str(r, 'employer_name'),
          gangs: [],
          unassigned: [],
        };
        sites.set(sid, site);
      }

      // A site with no active deployments still appears, so a supervisor can
      // see the site exists and is simply empty rather than assuming a bug.
      const deploymentId = nstr(r, 'deployment_id');
      if (!deploymentId) continue;

      // A supervisor's roster excludes gangs that are not theirs.
      const gangId = nstr(r, 'gang_id');

      const worker: RosterWorker = {
        deploymentId,
        workerId: str(r, 'worker_id'),
        shramikId: str(r, 'shramik_id'),
        fullName: str(r, 'full_name'),
        trade: nstr(r, 'worker_trade'),
        skillGrade: str(r, 'skill_grade'),
        ratePaise: Number(nstr(r, 'rate_paise') ?? 0),
        inductionCompleted: r['induction_completed'] === true,
      };
      workerCount += 1;

      if (!gangId) {
        site.unassigned.push(worker);
        continue;
      }

      let gang = site.gangs.find((g) => g.id === gangId);
      if (!gang) {
        gang = {
          id: gangId,
          name: str(r, 'gang_name'),
          trade: nstr(r, 'gang_trade'),
          contractorId: str(r, 'contractor_id'),
          contractorName: str(r, 'contractor_name'),
          workers: [],
        };
        site.gangs.push(gang);
      }
      gang.workers.push(worker);
    }

    return {
      sites: [...sites.values()],
      workerCount,
      generatedAt: new Date().toISOString(),
    };
  }
}
