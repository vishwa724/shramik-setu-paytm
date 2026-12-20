import { Module } from '@nestjs/common';
import { ComplianceController } from './compliance.controller';
import { ComplianceService } from './compliance.service';
import { ReviewService } from './review.service';

@Module({
  controllers: [ComplianceController],
  providers: [ComplianceService, ReviewService],
  exports: [ComplianceService, ReviewService],
})
export class ComplianceModule {}
