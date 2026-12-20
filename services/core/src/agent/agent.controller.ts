import { Body, Controller, Post } from '@nestjs/common';
import { CurrentUser } from '../authz/authz.decorators';
import type { Principal } from '../auth/token.service';
import { AgentService } from './agent.service';

@Controller('v1/agent')
export class AgentController {
  constructor(private readonly agent: AgentService) {}

  /** One conversational turn, typed or transcribed, as the signed-in worker. */
  @Post('turn')
  turn(@CurrentUser() p: Principal,
       @Body() b: { text: string; sessionId?: string; channel?: 'TEXT' | 'VOICE' }) {
    return this.agent.turn(p, b.text, b.sessionId, b.channel === 'VOICE' ? 'VOICE' : 'TEXT');
  }
}
