import { Module } from '@nestjs/common';
import { OnboardingController } from './onboarding.controller';
import { OnboardingService } from './onboarding.service';
import { RosterService } from './roster.service';

@Module({
  controllers: [OnboardingController],
  providers: [OnboardingService, RosterService],
  exports: [OnboardingService, RosterService],
})
export class OnboardingModule {}
