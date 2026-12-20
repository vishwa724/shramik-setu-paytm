import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { WorkersService } from './workers.service';
import { EnrolWorkerSchema, ListWorkersQuerySchema } from './workers.dto';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { IdempotencyKey } from '../common/idempotency.decorator';
import { ActorId, CurrentUser, Roles } from '../authz/authz.decorators';
import { ScopeService } from '../authz/scope.service';
import type { Principal } from '../auth/token.service';
import { DbService } from '../db/db.service';

@Controller('v1/workers')
export class WorkersController {
  constructor(
    private readonly workers: WorkersService,
    private readonly db: DbService,
    private readonly scope: ScopeService,
  ) {}

  // Enrolment is done BY a supervisor or field agent, never by the worker.
  @Roles('SUPERVISOR', 'CONTRACTOR_ADMIN', 'FIELD_AGENT', 'EMPLOYER_ADMIN', 'PLATFORM_ADMIN')
  @Post()
  async enrol(
    @Body(new ZodValidationPipe(EnrolWorkerSchema)) body: unknown,
    @ActorId() actorId: string,
    @IdempotencyKey() key: string,
    @Res() res: Response,
  ) {
    const dto = body as Parameters<WorkersService['enrol']>[0];
    const result = await this.db.withIdempotency(
      key, 'POST /v1/workers', dto, actorId,
      async () => ({ statusCode: 201, body: await this.workers.enrol(dto, actorId) }),
    );
    res
      .status(result.statusCode)
      .setHeader('Idempotent-Replay', String(result.replayed))
      .json(result.body);
  }

  @Get(':id')
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() principal: Principal,
  ) {
    // A worker may read their own record; anyone else must have the worker
    // inside their organisation chain.
    await this.scope.assertCanAccessWorker(principal, id);
    return this.workers.findById(id);
  }

  @Get()
  list(
    @Query(new ZodValidationPipe(ListWorkersQuerySchema)) query: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.workers.list(
      query as Parameters<WorkersService['list']>[0],
      principal,
    );
  }
}
