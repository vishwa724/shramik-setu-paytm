import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { CurrentUser } from '../authz/authz.decorators';
import type { Principal } from '../auth/token.service';
import { ProblemException } from '../common/problem';
import { AdvanceService } from './advance.service';
import { LendingService } from './lending.service';

/**
 * Earned-wage advance through a lender. The worker-facing routes are the same
 * ones the conversational agent calls, with the worker's own token.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Ids and dates from the body are checked here, so a bad one is a 422, never a database error. */
function uuid(v: unknown, name: string): string {
  if (typeof v !== 'string' || !UUID.test(v)) throw ProblemException.validation(`${name} must be an id`);
  return v;
}
function isoDate(v: unknown, name: string): string | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))
      || new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v) {
    throw ProblemException.validation(`${name} must be a date, YYYY-MM-DD`);
  }
  return v;
}
/**
 * Offer, statement, consent and acceptance are reached through the agent,
 * whose gates make sure the worker heard the notice and the statement and
 * answered yes in the very next turn. The direct routes skip those gates, so
 * they exist only for the API test harness: ADVANCE_DIRECT_API=on.
 */
function assertDirectApi() {
  if (process.env['ADVANCE_DIRECT_API'] !== 'on') {
    throw ProblemException.notFound('route', 'direct advance API (use the assistant)');
  }
}
const lang = (v: unknown) => (typeof v === 'string' && v ? v : 'hi-IN');

@Controller('v1/advance')
export class AdvanceController {
  constructor(private readonly advance: AdvanceService, private readonly lending: LendingService) {}

  @Get('workers/:id/balance')
  balance(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() p: Principal) {
    return this.advance.balance(p, id);
  }

  @Post('workers/:id/offer')
  offer(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() p: Principal) {
    assertDirectApi();
    return this.advance.offer(p, id);
  }

  @Post('workers/:id/kfs')
  kfs(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() p: Principal,
      @Body() b: { offerId: string; amountRupees: number; language?: string; channel?: 'TEXT' | 'VOICE' }) {
    assertDirectApi();
    return this.advance.kfs(p, id, uuid(b?.offerId, 'offerId'), Number(b?.amountRupees), lang(b?.language), b?.channel === 'VOICE' ? 'VOICE' : 'TEXT');
  }

  @Post('workers/:id/consent')
  consent(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() p: Principal,
          @Body() b: { purpose: 'CREDIT' | 'INSURANCE'; workerWords: string; language?: string; channel?: 'TEXT' | 'VOICE' }) {
    assertDirectApi();
    return this.advance.recordConsent(p, id, b?.purpose === 'INSURANCE' ? 'INSURANCE' : 'CREDIT', b?.channel === 'VOICE' ? 'VOICE' : 'TEXT', String(b?.workerWords ?? ''), lang(b?.language));
  }

  @Post('workers/:id/accept')
  accept(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() p: Principal,
         @Body() b: { offerId: string; kfsPlaybackId: string; workerWords: string; channel?: 'TEXT' | 'VOICE' }) {
    assertDirectApi();
    return this.advance.accept(p, id, uuid(b?.offerId, 'offerId'), uuid(b?.kfsPlaybackId, 'kfsPlaybackId'), b?.channel === 'VOICE' ? 'VOICE' : 'TEXT', String(b?.workerWords ?? ''));
  }

  @Get('workers/:id/statements')
  statements(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() p: Principal) {
    return this.advance.myStatements(p, id);
  }

  /** Look-up period: return the money and close the loan with no fee. */
  @Post('workers/:id/advances/:advanceId/return')
  returnInLookup(@Param('id', ParseUUIDPipe) id: string, @Param('advanceId', ParseUUIDPipe) advanceId: string,
                 @CurrentUser() p: Principal, @Body() b: { workerWords: string }) {
    return this.advance.returnInLookup(p, id, advanceId, String(b?.workerWords ?? ''));
  }

  /** MOCK rails only: run payday collection for every disbursed advance. */
  @Post('sandbox/payday')
  payday(@CurrentUser() p: Principal, @Body() b: { date?: string; failWorkerIds?: string[] }) {
    const fail = Array.isArray(b?.failWorkerIds) ? b.failWorkerIds.map((x) => uuid(x, 'failWorkerIds')) : undefined;
    return this.advance.simulatePayday(p, { date: isoDate(b?.date, 'date'), failWorkerIds: fail });
  }

  @Get('metrics')
  metrics(@CurrentUser() p: Principal, @Query('date') date?: string) {
    return this.advance.metrics(p, isoDate(date, 'date'));
  }

  /** Lending dashboard: the lender's book, consented workers only. */
  @Get('lending/book')
  book(@CurrentUser() p: Principal) {
    return this.lending.book(p);
  }

  /** Lending dashboard: the platform's attendance risk, never shared with the lender. */
  @Get('lending/attendance-risk')
  attendanceRisk(@CurrentUser() p: Principal) {
    return this.lending.attendanceRisk(p);
  }

  /** Run the anomaly model over this wage period's attendance marks. */
  @Post('lending/score-attendance')
  scoreAttendance(@CurrentUser() p: Principal) {
    return this.lending.scoreAttendance(p);
  }
}
