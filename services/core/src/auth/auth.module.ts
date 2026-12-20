import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OtpService } from './otp.service';
import { TokenService, TOKEN_POLICY } from './token.service';

@Module({
  imports: [
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret:
          config.get<string>('JWT_SECRET') ??
          // Development only. TokenService refuses to boot in production
          // without a real secret.
          'dev-only-jwt-secret-do-not-use-in-production',
        signOptions: {
          expiresIn: TOKEN_POLICY.ACCESS_TTL_SECONDS,
          issuer: 'shramik-setu-os',
        },
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, OtpService, TokenService],
  exports: [TokenService, AuthService],
})
export class AuthModule {}
