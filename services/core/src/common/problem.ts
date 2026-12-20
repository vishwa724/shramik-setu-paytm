/**
 * RFC 9457 Problem Details, plus translation of database-enforced rules into
 * stable API error codes.
 *
 * The schema enforces the important invariants (see db/migrations). When one
 * fires, the client must receive a meaningful, stable code — not "500 internal
 * error". A compliance manager who tries to set a wage below the notified
 * minimum should be told exactly that.
 *
 * Error codes match openapi_v2.yaml #/components/schemas/ErrorCode.
 */
import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Request, Response } from 'express';

export type ErrorCode =
  | 'VALIDATION_FAILED'
  | 'UNAUTHENTICATED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'DUPLICATE_WORKER'
  | 'ATTENDANCE_ALREADY_MARKED'
  | 'MINIMUM_WAGE_BREACH'
  | 'MINIMUM_WAGE_UNKNOWN'
  | 'DEDUCTION_CAP_EXCEEDED'
  | 'LEDGER_UNBALANCED'
  | 'PERIOD_NOT_CLOSED'
  | 'INSUFFICIENT_ESCROW_FUNDING'
  | 'APPROVAL_INCOMPLETE'
  | 'BANK_ACCOUNT_UNVERIFIED'
  | 'CONSENT_REQUIRED'
  | 'CONSENT_WITHDRAWN'
  | 'WORKER_UNDER_AGE'
  | 'CONCURRENT_DEPLOYMENT'
  | 'PARTNER_UNAVAILABLE'
  | 'RATE_LIMITED'
  | 'IDEMPOTENCY_CONFLICT'
  | 'MOBILE_ALREADY_REGISTERED'
  | 'CANNOT_DEACTIVATE_SELF'
  | 'CANNOT_CHANGE_OWN_ROLE'
  | 'INTERNAL_ERROR';

export interface Violation {
  field: string;
  message: string;
}

export class ProblemException extends HttpException {
  constructor(
    readonly errorCode: ErrorCode,
    status: HttpStatus,
    readonly title: string,
    readonly detail?: string,
    readonly violations?: Violation[],
  ) {
    super(title, status);
  }

  static validation(detail: string, violations?: Violation[]) {
    return new ProblemException(
      'VALIDATION_FAILED',
      HttpStatus.UNPROCESSABLE_ENTITY,
      'Validation failed',
      detail,
      violations,
    );
  }

  static notFound(what: string, id?: string) {
    return new ProblemException(
      'NOT_FOUND',
      HttpStatus.NOT_FOUND,
      `${what} not found`,
      id ? `No ${what} with identifier ${id}` : undefined,
    );
  }

  static conflict(code: ErrorCode, title: string, detail?: string) {
    return new ProblemException(code, HttpStatus.CONFLICT, title, detail);
  }

  static unprocessable(code: ErrorCode, title: string, detail?: string) {
    return new ProblemException(code, HttpStatus.UNPROCESSABLE_ENTITY, title, detail);
  }
}

/* ────────────────── database rule → API error translation ────────────────── */

interface PgError {
  code?: string;
  message?: string;
  constraint?: string;
  detail?: string;
}

/**
 * Map a PostgreSQL error onto a ProblemException.
 *
 * Two sources are recognised:
 *   1. explicit RAISE from a trigger, prefixed with a machine code
 *      (e.g. 'MINIMUM_WAGE_BREACH: agreed Rs 300.00/day is below ...')
 *   2. constraint violations, matched on constraint name
 *
 * Anything unrecognised becomes a 500 and is logged — deliberately, so an
 * unmapped rule surfaces as a bug rather than a misleading 4xx.
 */
export function translatePgError(err: unknown): ProblemException | null {
  const e = err as PgError;
  if (!e || typeof e !== 'object') return null;

  const message = e.message ?? '';
  const constraint = e.constraint ?? '';

  // 1. Explicit RAISE from a trigger.
  const raised: Array<[RegExp, ErrorCode, HttpStatus, string]> = [
    [/^MINIMUM_WAGE_BREACH/, 'MINIMUM_WAGE_BREACH', HttpStatus.UNPROCESSABLE_ENTITY,
      'Agreed wage is below the notified statutory minimum'],
    [/^MINIMUM_WAGE_UNKNOWN/, 'MINIMUM_WAGE_UNKNOWN', HttpStatus.UNPROCESSABLE_ENTITY,
      'No notified minimum wage on file for this context'],
    [/^LEDGER_UNBALANCED/, 'LEDGER_UNBALANCED', HttpStatus.INTERNAL_SERVER_ERROR,
      'Ledger entries do not balance'],
    [/^ATTENDANCE_NOT_FOUND/, 'NOT_FOUND', HttpStatus.NOT_FOUND,
      'Attendance record not found'],
    [/^LEDGER_NOT_FOUND/, 'NOT_FOUND', HttpStatus.NOT_FOUND,
      'Ledger group not found'],
    [/^LEDGER_INVALID/, 'LEDGER_UNBALANCED', HttpStatus.UNPROCESSABLE_ENTITY,
      'Invalid ledger posting'],
  ];
  for (const [pattern, code, status, title] of raised) {
    if (pattern.test(message)) {
      return new ProblemException(code, status, title, message);
    }
  }

  // 2. Constraint violations.
  const byConstraint: Record<string, [ErrorCode, HttpStatus, string]> = {
    worker_is_adult: ['WORKER_UNDER_AGE', HttpStatus.UNPROCESSABLE_ENTITY,
      'Worker must be at least 18 years old'],
    worker_dob_plausible: ['VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY,
      'Date of birth is implausible'],
    deployment_no_concurrent_active: ['CONCURRENT_DEPLOYMENT', HttpStatus.CONFLICT,
      'Worker already has an active deployment over these dates'],
    attendance_event_deployment_id_work_date_key: ['ATTENDANCE_ALREADY_MARKED',
      HttpStatus.CONFLICT, 'Attendance already marked for this deployment and date'],
    consent_one_active_per_purpose: ['VALIDATION_FAILED', HttpStatus.CONFLICT,
      'An active consent already exists for this purpose'],
    consent_artefact_present: ['VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY,
      'A consent artefact is required'],
    identity_masked_is_short: ['VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY,
      'Only the last four digits of an identity document may be stored'],
    bank_one_primary_per_worker: ['VALIDATION_FAILED', HttpStatus.CONFLICT,
      'Worker already has a primary bank account'],
    bank_ifsc_format: ['VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY,
      'Malformed IFSC code'],
    ledger_amount_positive: ['VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY,
      'Ledger amounts must be positive; direction carries the sign'],
    att_present_has_hours: ['VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY,
      'A present day must record hours worked'],
    att_absent_has_no_hours: ['VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY,
      'An absent day must not record hours'],
    minwage_no_overlap: ['VALIDATION_FAILED', HttpStatus.CONFLICT,
      'Overlapping minimum wage validity period'],
  };

  // Partition names carry a suffix, e.g. attendance_event_2026_07_*.
  for (const [name, [code, status, title]] of Object.entries(byConstraint)) {
    if (constraint === name || constraint.startsWith(name)) {
      return new ProblemException(code, status, title, e.detail ?? message);
    }
  }
  if (/attendance_event_.*_deployment_id_work_date_key/.test(constraint)) {
    const [code, status, title] =
      byConstraint['attendance_event_deployment_id_work_date_key']!;
    return new ProblemException(code, status, title, e.detail ?? message);
  }

  // Generic unique violation.
  if (e.code === '23505' || e.code === '23P01') {
    return new ProblemException('VALIDATION_FAILED', HttpStatus.CONFLICT,
      'Uniqueness or exclusion constraint violated', e.detail ?? message);
  }
  return null;
}

/* ────────────────────────────── filter ────────────────────────────── */

@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly log = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const res = ctx.getResponse<Response>();
    const req = ctx.getRequest<Request>();
    const traceId = (req.headers['x-request-id'] as string) ?? undefined;

    let problem = exception instanceof ProblemException ? exception : null;
    if (!problem) problem = translatePgError(exception);

    if (problem) {
      res
        .status(problem.getStatus())
        .type('application/problem+json')
        .json({
          type: `https://errors.shramiksetu.in/${problem.errorCode.toLowerCase()}`,
          title: problem.title,
          status: problem.getStatus(),
          detail: problem.detail,
          instance: req.originalUrl,
          errorCode: problem.errorCode,
          traceId,
          ...(problem.violations ? { violations: problem.violations } : {}),
        });
      return;
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      res.status(status).type('application/problem+json').json({
        type: 'https://errors.shramiksetu.in/http',
        title: exception.message,
        status,
        instance: req.originalUrl,
        errorCode: status === 404 ? 'NOT_FOUND' : 'VALIDATION_FAILED',
        traceId,
      });
      return;
    }

    // Unmapped. Log loudly — an unmapped database rule is a bug, and a
    // misleading 4xx would hide it.
    this.log.error(
      `Unhandled error on ${req.method} ${req.originalUrl}`,
      exception instanceof Error ? exception.stack : String(exception),
    );
    res.status(HttpStatus.INTERNAL_SERVER_ERROR).type('application/problem+json').json({
      type: 'https://errors.shramiksetu.in/internal_error',
      title: 'Internal server error',
      status: 500,
      instance: req.originalUrl,
      errorCode: 'INTERNAL_ERROR' satisfies ErrorCode,
      traceId,
    });
  }
}
