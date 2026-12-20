import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AttendanceService } from './attendance.service';
import {
  AttendanceMarkSchema,
  BulkSyncSchema,
  WorkerConfirmationSchema,
} from './attendance.dto';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { IdempotencyKey } from '../common/idempotency.decorator';
import { ActorId, CurrentUser, Roles } from '../authz/authz.decorators';
import { ScopeService } from '../authz/scope.service';
import type { Principal } from '../auth/token.service';
import { DbService } from '../db/db.service';

@Controller('v1/attendance')
export class AttendanceController {
  constructor(
    private readonly attendance: AttendanceService,
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  @Roles('SUPERVISOR', 'CONTRACTOR_ADMIN', 'FIELD_AGENT', 'PLATFORM_ADMIN')
  @Post()
  async mark(
    @Body(new ZodValidationPipe(AttendanceMarkSchema)) body: unknown,
    @ActorId() actorId: string,
    @CurrentUser() principal: Principal,
    @IdempotencyKey() key: string,
    @Res() res: Response,
  ) {
    const dto = body as Parameters<AttendanceService['mark']>[0];
    // Before anything else: this deployment must be inside the caller's chain.
    // Without this, any authenticated supervisor could write attendance — and
    // therefore wages — against another employer's worker.
    await this.scope.assertCanAccessDeployment(principal, dto.deploymentId);
    const result = await this.db.withIdempotency(
      key, 'POST /v1/attendance', dto, actorId,
      async () => ({ statusCode: 201, body: await this.attendance.mark(dto, actorId) }),
    );
    res
      .status(result.statusCode)
      .setHeader('Idempotent-Replay', String(result.replayed))
      .json(result.body);
  }

  /**
   * Offline batch sync. Returns 207 Multi-Status with per-item outcomes: a
   * partial failure must never reject the whole batch.
   */
  @Roles('SUPERVISOR', 'CONTRACTOR_ADMIN', 'FIELD_AGENT', 'PLATFORM_ADMIN')
  @Post('bulk-sync')
  async bulkSync(
    @Body(new ZodValidationPipe(BulkSyncSchema)) body: unknown,
    @ActorId() actorId: string,
    @CurrentUser() principal: Principal,
    @IdempotencyKey() key: string,
    @Res() res: Response,
  ) {
    const dto = body as Parameters<AttendanceService['bulkSync']>[0];

    // Scope the whole batch in ONE query rather than 500. Events outside the
    // caller's chain are rejected per-item, preserving the partial-success
    // contract instead of failing a legitimate week of work over one bad id.
    const allowed = await this.scope.filterAccessibleDeployments(
      principal,
      dto.events.map((e) => e.deploymentId),
    );

    const result = await this.db.withIdempotency(
      key, 'POST /v1/attendance/bulk-sync', dto, actorId,
      async () => ({
        statusCode: 207,
        body: await this.attendance.bulkSync(dto, actorId, allowed),
      }),
    );
    res
      .status(result.statusCode)
      .setHeader('Idempotent-Replay', String(result.replayed))
      .json(result.body);
  }

  /**
   * The worker confirms or disputes their own record, usually from the
   * end-of-day IVR or WhatsApp prompt. A field agent may also record it on
   * their behalf when the worker has no handset.
   */
  @Roles('WORKER', 'FIELD_AGENT', 'SUPERVISOR', 'CONTRACTOR_ADMIN', 'PLATFORM_ADMIN')
  @Post(':id/worker-confirmation')
  async confirm(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() principal: Principal,
    @Query('workDate') workDate: string,
    @Body(new ZodValidationPipe(WorkerConfirmationSchema)) body: unknown,
  ) {
    await this.scope.assertCanAccessAttendance(principal, id, workDate);
    return this.attendance.recordWorkerConfirmation(
      id, workDate,
      body as Parameters<AttendanceService['recordWorkerConfirmation']>[2],
    );
  }

  /**
   * The signed-in worker's own days — SRS R10.
   *
   * Deliberately has no worker id in it. The id comes from the token, so the
   * route offers nothing to tamper with, and a worker with no linked worker
   * record gets an empty list rather than somebody else's month.
   *
   * There is no GET on ':id', so this literal route cannot be shadowed by one.
   */
  @Roles('WORKER', 'FIELD_AGENT', 'PLATFORM_ADMIN')
  @Get('my-days')
  async myDays(
    @CurrentUser() principal: Principal,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    if (!principal.workerId) return { days: [] };
    const end = to ?? new Date().toISOString().slice(0, 10);
    const start =
      from ??
      new Date(Date.parse(end) - 30 * 86_400_000).toISOString().slice(0, 10);
    return { days: await this.attendance.workerOwnDays(principal.workerId, start, end) };
  }

  @Get('headcount/:siteId')
  async headcount(
    @Param('siteId', ParseUUIDPipe) siteId: string,
    @CurrentUser() principal: Principal,
    @Query('date') date?: string,
  ) {
    await this.scope.assertCanAccessSite(principal, siteId);
    const d = date ?? new Date().toISOString().slice(0, 10);
    return this.attendance.siteHeadcount(siteId, d);
  }
}
