/**
 * Authorisation decorators.
 *
 * The guard is applied GLOBALLY, so a new endpoint is protected by default and
 * must opt out explicitly with @Public(). Forgetting a decorator leaves an
 * endpoint locked, not open — the safe direction to fail.
 */
import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Request } from 'express';
import type { Principal, Role } from '../auth/token.service';

export const IS_PUBLIC = 'authz:public';
export const REQUIRED_ROLES = 'authz:roles';

/** Opt an endpoint out of authentication. Use sparingly and deliberately. */
export const Public = () => SetMetadata(IS_PUBLIC, true);

/** Restrict an endpoint to specific roles. */
export const Roles = (...roles: Role[]) => SetMetadata(REQUIRED_ROLES, roles);

export interface AuthenticatedRequest extends Request {
  principal?: Principal;
}

/** The authenticated principal. Replaces the earlier X-Actor-Id placeholder. */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!req.principal) {
      // Only reachable if a handler is marked @Public but asks for a user.
      throw new Error(
        'CurrentUser requested on an endpoint with no authenticated principal',
      );
    }
    return req.principal;
  },
);

/** Convenience for audit logging and ownership columns. */
export const ActorId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    return req.principal!.userId;
  },
);
