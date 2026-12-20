import { Module } from '@nestjs/common';
import { AgentModule } from '../agent/agent.module';
import { VoiceController } from './voice.controller';
import { VoiceService } from './voice.service';

@Module({
  imports: [AgentModule],
  controllers: [VoiceController],
  providers: [VoiceService],
})
export class VoiceModule {}
