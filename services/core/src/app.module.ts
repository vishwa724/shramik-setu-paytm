import { Controller, Get, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { DbModule } from './db/db.module';
import { DeliveryModule } from './delivery/delivery.module';
import { DbService } from './db/db.service';
import { AuthModule } from './auth/auth.module';
import { AuthzModule } from './authz/authz.module';
import { AuthGuard } from './authz/auth.guard';
import { Public } from './authz/authz.decorators';
import { WorkersModule } from './workers/workers.module';
import { AttendanceModule } from './attendance/attendance.module';
import { LedgerModule } from './ledger/ledger.module';
import { OnboardingModule } from './onboarding/onboarding.module';
import { ComplianceModule } from './compliance/compliance.module';
import { GrievanceModule } from './grievance/grievance.module';
import { WelfareModule } from './welfare/welfare.module';
import { JurisdictionModule } from './jurisdiction/jurisdiction.module';
import { AdminModule } from './admin/admin.module';
import { AdvanceModule } from './advance/advance.module';
import { AgentModule } from './agent/agent.module';
import { VoiceModule } from './voice/voice.module';

@Controller()
class HealthController {
  constructor(private readonly db: DbService) {}

  @Public()
  @Get('health')
  async health() {
    const dbUp = await this.db.healthy();
    return { status: dbUp ? 'ok' : 'degraded', database: dbUp ? 'up' : 'down' };
  }

  /**
   * Ledger chain integrity. Public so an uptime monitor can watch it without
   * holding a credential — it exposes a boolean and a count, nothing more.
   */
  @Public()
  @Get('health/ledger')
  async ledger() {
    const { brokenLinks } = await this.db.verifyLedgerChain();
    return { chainIntact: brokenLinks === 0, brokenLinks };
  }
}

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, envFilePath: ['.env.local', '.env'] }),
    DbModule,
    DeliveryModule,
    AuthzModule,
    AuthModule,
    WorkersModule,
    AttendanceModule,
    LedgerModule,
    OnboardingModule,
    ComplianceModule,
    GrievanceModule,
    WelfareModule,
    JurisdictionModule,
    AdminModule,
    AdvanceModule,
    AgentModule,
    VoiceModule,
  ],
  controllers: [HealthController],
  providers: [
    // Global. Every route requires authentication unless marked @Public(),
    // so a new endpoint fails closed rather than open.
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class AppModule {}
