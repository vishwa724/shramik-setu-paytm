import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { JurisdictionService } from './jurisdiction.service';
import { LookupSchema } from './jurisdiction.dto';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CurrentUser, Roles } from '../authz/authz.decorators';
import type { Principal } from '../auth/token.service';
import { ProblemException } from '../common/problem';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What a state government reads.
 *
 * Every route here is a READ. A jurisdiction can see; acting on what it sees
 * runs through whatever process that state already has.
 */
// PLATFORM_ADMIN is deliberately absent. Every route calls assertJurisdiction,
// which returns a state only for the two state roles, so advertising it here
// promised a platform admin an entry that the service then refused — a
// confusing 403 on a route the guard had just allowed. If a platform admin
// ever needs this view it needs a deliberate, separately scoped path.
@Roles('STATE_LABOUR_DESTINATION', 'STATE_LABOUR_SOURCE')
@Controller('v1/jurisdiction')
export class JurisdictionController {
  constructor(private readonly jurisdiction: JurisdictionService) {}

  private window(from?: string, to?: string): [string, string] {
    const end = to ?? new Date().toISOString().slice(0, 10);
    const start =
      from ?? new Date(Date.parse(end) - 90 * 86_400_000).toISOString().slice(0, 10);
    if (!DATE.test(start) || !DATE.test(end)) {
      throw ProblemException.validation('from and to must be YYYY-MM-DD');
    }
    return [start, end];
  }

  /** What this state has: workers, sites, days, wages. Aggregate. */
  @Get('overview')
  overview(
    @CurrentUser() principal: Principal,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const [f, t] = this.window(from, to);
    return this.jurisdiction.overview(principal, f, t);
  }

  /**
   * Where this state's citizens go, or where its workers come from.
   *
   * The question a source state has never been able to answer.
   */
  @Get('corridor')
  corridor(
    @CurrentUser() principal: Principal,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const [f, t] = this.window(from, to);
    return this.jurisdiction.corridor(principal, f, t);
  }

  /**
   * Name one worker, against a recorded lawful basis.
   *
   * The asking is written down before the record is returned.
   */
  @Post('lookups')
  lookup(
    @Body(new ZodValidationPipe(LookupSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.jurisdiction.lookup(
      principal,
      body as Parameters<JurisdictionService['lookup']>[1],
    );
  }

  /** Every lookup this state has made. Append-only, and meant to be read. */
  @Get('lookups')
  history(
    @CurrentUser() principal: Principal,
    @Query('limit') limit?: string,
  ) {
    return this.jurisdiction.lookupHistory(
      principal,
      Math.min(Number(limit ?? 100) || 100, 500),
    );
  }
}
