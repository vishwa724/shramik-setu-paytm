import { Module } from '@nestjs/common';
import { JurisdictionController } from './jurisdiction.controller';
import { JurisdictionService } from './jurisdiction.service';
import { WelfareModule } from '../welfare/welfare.module';

@Module({
  imports: [WelfareModule],
  controllers: [JurisdictionController],
  providers: [JurisdictionService],
})
export class JurisdictionModule {}
