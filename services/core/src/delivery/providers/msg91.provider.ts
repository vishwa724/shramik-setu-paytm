/**
 * MSG91 SMS provider.
 *
 * Chosen for India: DLT-aware, good carrier reach into tier-2/3 circles, and
 * per-message delivery reports. Karix is the intended second provider — see
 * the two-providers rule in delivery.types.ts.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  PROVIDER_TIMEOUT_MS,
  type Channel,
  type DeliveryProvider,
  type DeliveryRequest,
  type DeliveryResult,
} from '../delivery.types';

@Injectable()
export class Msg91SmsProvider implements DeliveryProvider {
  readonly name = 'msg91';
  readonly channel: Channel = 'SMS';
  private readonly log = new Logger(Msg91SmsProvider.name);

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('MSG91_AUTH_KEY') &&
        this.config.get<string>('MSG91_SENDER_ID'),
    );
  }

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    const started = Date.now();
    const authKey = this.config.get<string>('MSG91_AUTH_KEY')!;
    const senderId = this.config.get<string>('MSG91_SENDER_ID')!;
    const route = this.config.get<string>('MSG91_ROUTE') ?? '4'; // transactional

    // An unregistered DLT template is silently dropped by the carrier, which
    // is indistinguishable from a worker "not getting the OTP". Refuse to
    // send rather than produce that failure mode.
    if (!req.templateId || req.templateId.startsWith('DLT_PLACEHOLDER')) {
      return {
        status: 'FAILED',
        errorCode: 'DLT_TEMPLATE_MISSING',
        errorDetail:
          'No registered DLT template for this language. Carriers drop ' +
          'unregistered transactional SMS without reporting an error.',
        latencyMs: Date.now() - started,
      };
    }

    // Under DLT the registered template IS the message. The flow endpoint
    // substitutes variables into it carrier-side; it does not accept a body.
    // Sending a rendered `message` here delivers an SMS with an EMPTY code —
    // the worst failure mode available, because the carrier reports success
    // and the worker sees a message with a blank where the digits should be.
    const variables = req.variables;
    if (!variables || Object.keys(variables).length === 0) {
      return {
        status: 'FAILED',
        errorCode: 'DLT_VARIABLES_MISSING',
        errorDetail:
          'No template variables supplied. The registered DLT template ' +
          'would be sent with an empty code.',
        latencyMs: Date.now() - started,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);

    try {
      const res = await fetch('https://api.msg91.com/api/v5/flow/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          authkey: authKey,
        },
        body: JSON.stringify({
          template_id: req.templateId,
          sender: senderId,
          short_url: '0',
          route,
          recipients: [{ mobiles: `91${req.mobile}`, ...variables }],
        }),
        signal: controller.signal,
      });

      const latencyMs = Date.now() - started;
      const body = (await res.json().catch(() => ({}))) as {
        type?: string; message?: string; request_id?: string;
      };

      if (!res.ok || body.type === 'error') {
        return {
          status: 'FAILED',
          errorCode: `HTTP_${res.status}`,
          errorDetail: body.message ?? res.statusText,
          latencyMs,
        };
      }
      return {
        status: 'SENT',
        providerMessageId: body.request_id,
        latencyMs,
      };
    } catch (err) {
      const latencyMs = Date.now() - started;
      const aborted = err instanceof Error && err.name === 'AbortError';
      return {
        status: 'FAILED',
        errorCode: aborted ? 'TIMEOUT' : 'NETWORK_ERROR',
        errorDetail: err instanceof Error ? err.message : String(err),
        latencyMs,
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
