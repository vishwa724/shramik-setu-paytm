import { Module } from '@nestjs/common';
import { AdvanceModule } from '../advance/advance.module';
import { GrievanceModule } from '../grievance/grievance.module';
import { AgentController } from './agent.controller';
import { AgentService } from './agent.service';

@Module({
  imports: [AdvanceModule, GrievanceModule],
  controllers: [AgentController],
  providers: [AgentService],
  exports: [AgentService],
})
export class AgentModule {}
