import { Inject, Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import {
  SMS_PROVIDER,
  VOICE_PROVIDER,
  type Channel,
  type DeliveryProvider,
  type DeliveryResult,
} from './delivery.types';
import {
  preferredChannel,
  renderSms,
  renderVoice,
  type LanguageCode,
} from './templates';

export interface DeliveryOutcome {
  /** The channel that actually reached the recipient, if any did. */
  channel: Channel | null;
  delivered: boolean;
  attempts: number;
  /** True when the first choice failed and a fallback carried it. */
  usedFallback: boolean;
}

@Injectable()
export class DeliveryService {
  private readonly log = new Logger(DeliveryService.name);

  constructor(
    private readonly db: DbService,
    @Inject(SMS_PROVIDER) private readonly sms: DeliveryProvider,
    @Inject(VOICE_PROVIDER) private readonly voice: DeliveryProvider,
  ) {}

  /**
   * Deliver a code, falling back across channels.
   *
   * Both directions are supported: SMS→voice for a failed send, and
   * voice→SMS for a call that does not connect. Voice is the FIRST choice for
   * some languages, so treating it only as a fallback would be wrong — see
   * `preferredChannel`.
   *
   * The code is passed in and rendered here. It is never persisted, never
   * logged outside the development provider, and never returned.
   */
  async deliverOtp(
    challengeId: string,
    mobile: string,
    code: string,
    language: LanguageCode,
    explicitPreference?: 'SMS' | 'VOICE',
  ): Promise<DeliveryOutcome> {
    const first = preferredChannel(language, explicitPreference);
    const order: Array<'SMS' | 'VOICE'> = first === 'SMS' ? ['SMS', 'VOICE'] : ['VOICE', 'SMS'];

    let attempt = 0;
    for (const channel of order) {
      attempt += 1;
      const provider = channel === 'SMS' ? this.sms : this.voice;

      if (!provider.isConfigured()) {
        await this.record(challengeId, channel, provider.name, language, attempt, {
          status: 'FAILED',
          errorCode: 'PROVIDER_NOT_CONFIGURED',
          errorDetail: `No credentials for ${provider.name}`,
          latencyMs: 0,
        }, undefined);
        continue;
      }

      // SMS carries variables for carrier-side substitution into the
      // registered DLT body; voice carries the spoken script itself.
      const { message, templateId, variables } =
        channel === 'SMS'
          ? (() => {
              const r = renderSms(language, code);
              return {
                message: r.rendered,
                templateId: r.dltTemplateId,
                variables: r.variables,
              };
            })()
          : {
              message: renderVoice(language, code),
              templateId: undefined,
              variables: undefined,
            };

      const result = await provider.send({
        mobile, message, language, templateId, variables,
      });
      await this.record(
        challengeId, channel, provider.name, language, attempt, result, templateId,
      );

      if (result.status === 'SENT' || result.status === 'DELIVERED') {
        if (attempt > 1) {
          this.log.warn(
            `Delivery for ${mobile.slice(-4)} fell back to ${channel} ` +
              `after ${order[0]} failed`,
          );
        }
        return {
          channel: provider.channel,
          delivered: true,
          attempts: attempt,
          usedFallback: attempt > 1,
        };
      }

      this.log.warn(
        `${channel} delivery to ${mobile.slice(-4)} failed ` +
          `(${result.errorCode ?? 'unknown'}); trying next channel`,
      );
    }

    // Every channel failed. The caller still returns a challenge, because
    // telling an attacker that delivery failed is itself a signal — but this
    // is logged loudly for operations.
    this.log.error(
      `All delivery channels failed for challenge ${challengeId}. ` +
        `Check otp_delivery_health.`,
    );
    return { channel: null, delivered: false, attempts: attempt, usedFallback: attempt > 1 };
  }

  private async record(
    challengeId: string,
    channel: Channel,
    provider: string,
    language: LanguageCode,
    attempt: number,
    result: DeliveryResult,
    templateId: string | undefined,
  ): Promise<void> {
    try {
      await this.db.query(
        `INSERT INTO otp_delivery
           (challenge_id, channel, provider, language, attempt, status,
            provider_message_id, error_code, error_detail, template_id,
            completed_at, latency_ms)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now(), $11)`,
        [
          challengeId, channel, provider, language, attempt, result.status,
          result.providerMessageId ?? null, result.errorCode ?? null,
          result.errorDetail ?? null, templateId ?? null, result.latencyMs,
        ],
      );
    } catch (err) {
      // Never let a bookkeeping failure block a login.
      this.log.error(
        `Failed to record delivery attempt for ${challengeId}`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  /** Operational summary, for a pilot dashboard or an on-call check. */
  async health(hours = 24) {
    return this.db.query(
      `SELECT * FROM otp_delivery_health
        WHERE hour > now() - ($1 || ' hours')::interval
        ORDER BY hour DESC, channel`,
      [String(hours)],
    );
  }
}
