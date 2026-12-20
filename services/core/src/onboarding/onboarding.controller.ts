import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { OnboardingService } from './onboarding.service';
import { RosterService } from './roster.service';
import {
  CreateDeploymentSchema,
  CreateGangSchema,
  CreateOrganisationSchema,
  CreateProjectSchema,
  CreateSiteSchema,
  EndDeploymentSchema,
} from './onboarding.dto';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CurrentUser, Roles } from '../authz/authz.decorators';
import type { Principal } from '../auth/token.service';

/**
 * Customer setup.
 *
 * Until these existed the platform could only be configured by someone with
 * psql access, so no customer could actually be onboarded.
 */
@Controller('v1')
export class OnboardingController {
  constructor(
    private readonly onboarding: OnboardingService,
    private readonly roster: RosterService,
  ) {}

  /**
   * Everything the supervisor app needs to work offline, in one request:
   * sites, gangs, and each worker with the deployment id that attendance is
   * recorded against.
   *
   * One call rather than three because the supervisor pays for the data and
   * often has a few seconds of signal at the site gate.
   */
  @Get('roster')
  getRoster(
    @CurrentUser() principal: Principal,
    @Query('siteId') siteId?: string,
  ) {
    return this.roster.forPrincipal(principal, siteId);
  }

  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN', 'CONTRACTOR_ADMIN')
  @Post('organisations')
  createOrganisation(
    @Body(new ZodValidationPipe(CreateOrganisationSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.onboarding.createOrganisation(
      body as Parameters<OnboardingService['createOrganisation']>[0],
      principal,
    );
  }

  @Get('organisations')
  listOrganisations(@CurrentUser() principal: Principal) {
    return this.onboarding.listOrganisations(principal);
  }

  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN')
  @Post('projects')
  createProject(
    @Body(new ZodValidationPipe(CreateProjectSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.onboarding.createProject(
      body as Parameters<OnboardingService['createProject']>[0],
      principal,
    );
  }

  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN')
  @Post('sites')
  createSite(
    @Body(new ZodValidationPipe(CreateSiteSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.onboarding.createSite(
      body as Parameters<OnboardingService['createSite']>[0],
      principal,
    );
  }

  @Get('sites')
  listSites(
    @CurrentUser() principal: Principal,
    @Query('employerId') employerId?: string,
  ) {
    return this.onboarding.listSites(principal, employerId);
  }

  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN', 'CONTRACTOR_ADMIN')
  @Post('gangs')
  createGang(
    @Body(new ZodValidationPipe(CreateGangSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.onboarding.createGang(
      body as Parameters<OnboardingService['createGang']>[0],
      principal,
    );
  }

  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN', 'CONTRACTOR_ADMIN', 'SUPERVISOR')
  @Post('deployments')
  createDeployment(
    @Body(new ZodValidationPipe(CreateDeploymentSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.onboarding.createDeployment(
      body as Parameters<OnboardingService['createDeployment']>[0],
      principal,
    );
  }

  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN', 'CONTRACTOR_ADMIN', 'SUPERVISOR')
  @Post('deployments/:id/end')
  endDeployment(
    @Param('id', ParseUUIDPipe) id: string,
    @Body(new ZodValidationPipe(EndDeploymentSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    return this.onboarding.endDeployment(
      id,
      body as Parameters<OnboardingService['endDeployment']>[1],
      principal,
    );
  }
}
