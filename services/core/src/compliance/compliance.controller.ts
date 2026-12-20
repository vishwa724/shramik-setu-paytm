import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import type { Response, Request } from 'express';
import { Req } from '@nestjs/common';
import { ComplianceService } from './compliance.service';
import { ReviewService, type ReviewOutcome } from './review.service';
import {
  CreateInspectionLinkSchema,
  GenerateRegisterQuerySchema,
  type RegisterType,
} from './compliance.dto';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { CurrentUser, Public, Roles } from '../authz/authz.decorators';
import { toCsv, toHtml } from './register-render';
import { inspectionErrorHtml, inspectionIndexHtml } from './inspection-render';
import type { Principal } from '../auth/token.service';

@Controller('v1/compliance')
export class ComplianceController {
  constructor(
    private readonly compliance: ComplianceService,
    private readonly review: ReviewService,
  ) {}

  /**
   * The anomaly review queue — the compliance manager's daily work.
   *
   * A flag nobody looks at is worse than no flag: it lets the platform claim
   * it detects ghost workers while detecting nothing.
   */
  @Get('flagged')
  flagged(
    @CurrentUser() principal: Principal,
    @Query('siteId') siteId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('includeReviewed') includeReviewed?: string,
    @Query('limit') limit?: string,
  ) {
    return this.review.flagged(principal, {
      siteId,
      from,
      to,
      includeReviewed: includeReviewed === 'true',
      limit: Math.min(Number(limit ?? 100) || 100, 500),
    });
  }

  /**
   * Record a judgement about a flag. Does not change the attendance record or
   * the wage — a correction is a reversing ledger entry, not an edit.
   */
  @Roles('COMPLIANCE_MANAGER', 'EMPLOYER_ADMIN', 'CONTRACTOR_ADMIN', 'PLATFORM_ADMIN')
  @Post('flagged/:id/review')
  reviewFlag(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() principal: Principal,
    @Query('workDate') workDate: string,
    @Body('outcome') outcome: ReviewOutcome,
    @Body('note') note?: string,
  ) {
    return this.review.review(principal, id, workDate, outcome, note);
  }

  /** Contractor scorecard: which vendor is the exposure. */
  @Get('contractor-scores')
  contractorScores(
    @CurrentUser() principal: Principal,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    const end = to ?? new Date().toISOString().slice(0, 10);
    const start =
      from ?? new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10);
    return this.review.contractorScores(principal, start, end);
  }

  /**
   * The wedge. A compliance manager asked for the muster roll by an inspector
   * gets it in seconds, generated from the ledger rather than reconstructed.
   */
  @Get('registers')
  async register(
    @Query(new ZodValidationPipe(GenerateRegisterQuerySchema)) query: unknown,
    @CurrentUser() principal: Principal,
    @Res() res: Response,
  ) {
    const q = query as {
      siteId: string; type: RegisterType; period: string;
      format: 'json' | 'csv' | 'html';
    };
    const reg = await this.compliance.generate(q.type, q.siteId, q.period, principal);
    const stem = `${q.type.toLowerCase()}-${q.period}`;

    if (q.format === 'csv') {
      res.status(200)
        .type('text/csv; charset=utf-8')
        .setHeader('Content-Disposition', `attachment; filename="${stem}.csv"`)
        .send(toCsv(reg));
      return;
    }
    if (q.format === 'html') {
      res.status(200).type('text/html; charset=utf-8').send(toHtml(reg));
      return;
    }
    res.status(200).json(reg);
  }

  @Roles('PLATFORM_ADMIN', 'EMPLOYER_ADMIN', 'COMPLIANCE_MANAGER', 'CONTRACTOR_ADMIN')
  @Post('inspection-links')
  createLink(
    @Body(new ZodValidationPipe(CreateInspectionLinkSchema)) body: unknown,
    @CurrentUser() principal: Principal,
  ) {
    const b = body as {
      siteId: string; expiresInHours: number;
      registerTypes: RegisterType[]; label?: string;
    };
    return this.compliance.createInspectionLink(
      b.siteId, b.expiresInHours, b.registerTypes, b.label, principal,
    );
  }

  /**
   * Unauthenticated read for an inspector or auditor. The token IS the
   * authorisation: it is single-site, expiring, revocable, limited to named
   * register types, and every access is counted and logged.
   */
  @Public()
  @Get('inspect')
  async inspect(
    @Query('token') token: string,
    @Query('type') type: RegisterType | undefined,
    @Query('period') period: string | undefined,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    const html = (status: number, body: string) =>
      res.status(status).type('text/html; charset=utf-8').send(body);

    // Everything an inspector sees is HTML, including failures. They have no
    // account, no console and no reason to know what a Problem Details
    // envelope is — shown one, they reasonably conclude the system is broken.
    try {
      if (!token) {
        return html(400, inspectionErrorHtml(
          'This link is incomplete',
          'The address is missing its access token, so there is nothing to open.',
        ));
      }

      // A bare token is the normal case: it is what was handed over. Show what
      // the link covers and let the inspector choose, rather than demanding
      // query parameters they have no way of knowing.
      if (!type || !period) {
        const idx = await this.compliance.inspectionIndex(token, req.ip);
        return html(200, inspectionIndexHtml(idx, token));
      }

      const reg = await this.compliance.generateForInspection(
        token, type, period, req.ip,
      );
      return html(200, toHtml(reg));
    } catch (err) {
      const problem = err as { status?: number; title?: string; detail?: string };
      return html(
        problem.status ?? 500,
        inspectionErrorHtml(
          problem.title ?? 'This link cannot be opened',
          problem.detail ?? 'The link may have expired or been withdrawn.',
        ),
      );
    }
  }
}
