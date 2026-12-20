import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from './auth.service';
import { RequestOtpSchema, VerifyOtpSchema, RefreshSchema } from './auth.dto';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CurrentUser, Public } from '../authz/authz.decorators';
import type { Principal } from './token.service';

@Controller('v1/auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  private ctx(req: Request) {
    return {
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    };
  }

  @Public()
  @Post('otp')
  @HttpCode(202)
  requestOtp(
    @Body(new ZodValidationPipe(RequestOtpSchema)) body: unknown,
    @Req() req: Request,
  ) {
    const dto = body as { mobile: string; preferVoice: boolean; deviceId?: string };
    return this.auth.requestOtp(
      dto.mobile,
      { ...this.ctx(req), deviceId: dto.deviceId },
      dto.preferVoice,
    );
  }

  @Public()
  @Post('verify')
  @HttpCode(200)
  verify(
    @Body(new ZodValidationPipe(VerifyOtpSchema)) body: unknown,
    @Req() req: Request,
  ) {
    const dto = body as { challengeId: string; code: string; deviceId?: string };
    return this.auth.verifyOtp(dto.challengeId, dto.code, {
      ip: req.ip,
      deviceId: dto.deviceId,
    });
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(
    @Body(new ZodValidationPipe(RefreshSchema)) body: unknown,
    @Req() req: Request,
  ) {
    const dto = body as { refreshToken: string; deviceId?: string };
    return this.auth.refresh(dto.refreshToken, {
      ip: req.ip,
      deviceId: dto.deviceId,
    });
  }

  @Public()
  @Post('logout')
  @HttpCode(204)
  async logout(@Body(new ZodValidationPipe(RefreshSchema)) body: unknown) {
    await this.auth.logout((body as { refreshToken: string }).refreshToken);
  }

  /** Who am I. Useful to a client after a cold start. */
  @Get('me')
  me(@CurrentUser() principal: Principal) {
    return principal;
  }
}
