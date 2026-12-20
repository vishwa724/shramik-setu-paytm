import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { LedgerService } from './ledger.service';
import { ActorId, CurrentUser, Roles } from '../authz/authz.decorators';
import { ScopeService } from '../authz/scope.service';
import type { Principal } from '../auth/token.service';

@Controller('v1/ledger')
export class LedgerController {
  constructor(
    private readonly ledger: LedgerService,
    private readonly scope: ScopeService,
  ) {}

  @Get('workers/:id/balance')
  async balance(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() principal: Principal,
    @Query('period') period?: string,
    @Query('employerId') employerId?: string,
  ) {
    // A worker checking their own wages is the single most important read in
    // the product. It must work for them and for nobody else's worker.
    await this.scope.assertCanAccessWorker(principal, id);
    return this.ledger.workerBalance(principal, id, period, employerId);
  }

  @Get('entries')
  async entries(
    @CurrentUser() principal: Principal,
    @Query('workerId') workerId?: string,
    @Query('employerId') employerId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('limit') limit?: string,
  ) {
    if (workerId) await this.scope.assertCanAccessWorker(principal, workerId);
    return this.ledger.entries({
      workerId, employerId, from, to,
      limit: Math.min(Number(limit ?? 50) || 50, 200),
    }, principal);
  }

  // Reversal moves money. Restricted to roles accountable for wage decisions.
  @Roles('COMPLIANCE_MANAGER', 'EMPLOYER_ADMIN', 'PLATFORM_ADMIN')
  @Post('groups/:groupId/reverse')
  async reverse(
    @Param('groupId', ParseUUIDPipe) groupId: string,
    @Body('reason') reason: string,
    @ActorId() actorId: string,
    @CurrentUser() principal: Principal,
  ) {
    // Reversal moves money. The group must belong to this caller's chain.
    await this.scope.assertCanAccessLedgerGroup(principal, groupId);
    return this.ledger.reverseGroup(groupId, reason, actorId);
  }

  @Roles('PLATFORM_ADMIN', 'COMPLIANCE_MANAGER')
  @Get('integrity')
  integrity() {
    return this.ledger.chainIntegrity();
  }
}
