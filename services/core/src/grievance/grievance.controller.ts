import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { GrievanceService } from './grievance.service';
import { RaiseGrievanceSchema, UpdateGrievanceSchema } from './grievance.dto';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CurrentUser, Roles } from '../authz/authz.decorators';
import type { Principal } from '../auth/token.service';

@Controller('v1/grievances')
export class GrievanceController {
  constructor(private readonly grievances: GrievanceService) {}

  /**
   * Raise a grievance.
   *
   * Open to a worker for himself, and to the roles that legitimately act for
   * someone who has no handset — a field agent at a site, an operator on the
   * telephone line. A contractor cannot file one, because a complaint filed by
   * the party being complained about is not a complaint.
   */
  @Roles('WORKER', 'FIELD_AGENT', 'COMPLIANCE_MANAGER', 'OMBUDSMAN', 'PLATFORM_ADMIN')
  @Post()
  raise(
    @Body(new ZodValidationPipe(RaiseGrievanceSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.grievances.raise(
      body as Parameters<GrievanceService['raise']>[0],
      principal,
    );
  }

  @Get()
  list(
    @CurrentUser() principal: Principal,
    @Query('status') status?: string,
    @Query('siteId') siteId?: string,
    @Query('limit') limit?: string,
  ) {
    return this.grievances.list(principal, {
      status,
      siteId,
      limit: Math.min(Number(limit ?? 100) || 100, 500),
    });
  }

  @Get(':id')
  byId(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() principal: Principal) {
    return this.grievances.byId(principal, id);
  }

  @Patch(':id')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(UpdateGrievanceSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.grievances.update(
      principal, id,
      body as Parameters<GrievanceService['update']>[2],
    );
  }

  /** Show it to the contractor, so they can answer it. */
  @Roles('EMPLOYER_ADMIN', 'COMPLIANCE_MANAGER', 'OMBUDSMAN', 'PLATFORM_ADMIN')
  @Post(':id/disclose')
  disclose(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() principal: Principal,
    @Body('note') note?: string,
  ) {
    return this.grievances.discloseToContractor(principal, id, note);
  }
}
