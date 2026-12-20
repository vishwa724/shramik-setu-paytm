import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { ProblemException } from './problem';

/** Required on every mutating endpoint. See DbService.withIdempotency. */
export const IdempotencyKey = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string => {
    const req = ctx.switchToHttp().getRequest<Request>();
    const key = req.headers['idempotency-key'];
    if (typeof key !== 'string' || key.length === 0) {
      throw ProblemException.validation(
        'Idempotency-Key header is required for mutating requests',
      );
    }
    return key;
  },
);
