import { Controller, Get, Param, ParseUUIDPipe, Query } from '@nestjs/common';
import { WelfareService } from './welfare.service';
import { CurrentUser, Roles } from '../authz/authz.decorators';
import type { Principal } from '../auth/token.service';
import { ProblemException } from '../common/problem';

const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

@Controller('v1/welfare')
export class WelfareController {
  constructor(private readonly welfare: WelfareService) {}

  /**
   * Who a welfare board could register, for one site and one month.
   *
   * The ombudsman is included because a board's own question — "who worked on
   * this site" — has to be answerable by someone who does not work for the
   * employer being asked about.
   */
  @Roles('EMPLOYER_ADMIN', 'COMPLIANCE_MANAGER', 'CONTRACTOR_ADMIN', 'OMBUDSMAN', 'PLATFORM_ADMIN')
  @Get('beneficiaries')
  beneficiaries(
    @CurrentUser() principal: Principal,
    @Query('siteId', ParseUUIDPipe) siteId: string,
    @Query('period') period: string,
  ) {
    if (!PERIOD.test(period ?? '')) {
      throw ProblemException.validation('period must be YYYY-MM');
    }
    return this.welfare.beneficiaries(principal, siteId, period);
  }

  /**
   * Evidence for an accident or death claim.
   *
   * A field agent is included deliberately: the person who reaches a family
   * after an accident is rarely sitting at a compliance desk.
   */
  @Roles('EMPLOYER_ADMIN', 'COMPLIANCE_MANAGER', 'FIELD_AGENT', 'OMBUDSMAN', 'PLATFORM_ADMIN')
  @Get('claims/:workerId')
  claim(
    @Param('workerId', ParseUUIDPipe) workerId: string,
    @CurrentUser() principal: Principal,
    @Query('incidentDate') incidentDate: string,
  ) {
    if (!DATE.test(incidentDate ?? '')) {
      throw ProblemException.validation('incidentDate must be YYYY-MM-DD');
    }
    return this.welfare.claimEvidence(principal, workerId, incidentDate);
  }
}
