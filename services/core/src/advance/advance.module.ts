import { Module } from '@nestjs/common';
import { AdvanceController } from './advance.controller';
import { AdvanceService } from './advance.service';
import { RiskClient } from './risk.client';
import { LendingService } from './lending.service';

@Module({
  controllers: [AdvanceController],
  providers: [AdvanceService, RiskClient, LendingService],
  exports: [AdvanceService],
})
export class AdvanceModule {}
