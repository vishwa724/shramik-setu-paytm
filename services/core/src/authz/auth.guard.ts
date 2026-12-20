import {
  CanActivate,
  ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TokenService, type Role } from '../auth/token.service';
import { ProblemException } from '../common/problem';
import { IS_PUBLIC, REQUIRED_ROLES, type AuthenticatedRequest } from './authz.decorators';

/**
 * Global guard: authenticate, then check roles.
 *
 * Registered with APP_GUARD so every route is protected unless it opts out.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
  ) {}

  canActivate(ctx: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (isPublic) return true;

    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    const header = req.headers.authorization;

    if (!header?.startsWith('Bearer ')) {
      throw new ProblemException(
        'UNAUTHENTICATED', 401, 'Authentication required',
        'Provide a bearer token in the Authorization header.',
      );
    }

    const claims = this.tokens.verifyAccessToken(header.slice(7));
    req.principal = {
      userId: claims.sub,
      role: claims.role,
      organisationId: claims.org,
      workerId: claims.wid,
      // Only present when there is one. A null on every principal would put a
      // field most roles have no use for onto an existing contract, and /me is
      // read by clients that predate jurisdictions entirely.
      ...(claims.jur ? { jurisdiction: claims.jur } : {}),
    };

    const required = this.reflector.getAllAndOverride<Role[]>(REQUIRED_ROLES, [
      ctx.getHandler(),
      ctx.getClass(),
    ]);
    if (required?.length && !required.includes(claims.role)) {
      throw new ProblemException(
        'FORBIDDEN', 403, 'Not permitted',
        `This action requires one of: ${required.join(', ')}.`,
      );
    }
    return true;
  }
}
