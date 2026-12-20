/**
 * Shared application configuration.
 *
 * Used by both `main.ts` and the integration tests so the two can never drift.
 * A test that runs against a differently-configured app is worse than no test:
 * it reports green while production fails.
 */
import { INestApplication } from '@nestjs/common';
import { json, urlencoded } from 'express';
import { ProblemFilter } from './common/problem';

/**
 * Body size limit.
 *
 * /v1/attendance/bulk-sync accepts up to 500 events. A single event with geo,
 * liveness and a client ref runs to roughly 300 bytes, so a full batch is
 * ~150 KB — comfortably over Express's 100 KB default, which would reject a
 * legitimate week-long offline sync with an opaque error.
 *
 * 2 MB gives headroom for larger payloads without inviting abuse. Keep this in
 * step with the 500-event cap in attendance.dto.ts.
 */
export const MAX_BODY_SIZE = '2mb';

export function configureApp(app: INestApplication): void {
  app.use(json({ limit: MAX_BODY_SIZE }));
  app.use(urlencoded({ extended: true, limit: MAX_BODY_SIZE }));
  app.useGlobalFilters(new ProblemFilter());
  // No global ValidationPipe. Validation is per-endpoint via ZodValidationPipe
  // so request schemas can be shared with the web client; Nest's built-in pipe
  // would pull in class-validator for nothing.
  app.enableShutdownHooks();
}
