/**
 * Exotel voice provider.
 *
 * Places a call and reads the code aloud. For a worker who cannot read, this
 * is not a fallback — it is the only channel that works, so it is held to the
 * same standard as SMS rather than treated as a degraded path.
 *
 * The text is passed to Exotel's TTS. Bhashini is the intended upgrade for the
 * corridor languages: it is government-backed, free, and better on Bhojpuri
 * and Maithili than commercial engines.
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
export class ExotelVoiceProvider implements DeliveryProvider {
  readonly name = 'exotel';
  readonly channel: Channel = 'VOICE';
  private readonly log = new Logger(ExotelVoiceProvider.name);

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(
      this.config.get<string>('EXOTEL_SID') &&
        this.config.get<string>('EXOTEL_TOKEN') &&
        this.config.get<string>('EXOTEL_CALLER_ID'),
    );
  }

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    const started = Date.now();
    const sid = this.config.get<string>('EXOTEL_SID')!;
    const token = this.config.get<string>('EXOTEL_TOKEN')!;
    const apiKey = this.config.get<string>('EXOTEL_API_KEY') ?? sid;
    const callerId = this.config.get<string>('EXOTEL_CALLER_ID')!;
    const subdomain = this.config.get<string>('EXOTEL_SUBDOMAIN') ?? 'api.exotel.com';
    const appId = this.config.get<string>('EXOTEL_APP_ID');

    if (!appId) {
      return {
        status: 'FAILED',
        errorCode: 'VOICE_APP_MISSING',
        errorDetail: 'EXOTEL_APP_ID is not configured; no flow to read the code.',
        latencyMs: Date.now() - started,
      };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);

    try {
      const auth = Buffer.from(`${apiKey}:${token}`).toString('base64');
      const form = new URLSearchParams({
        From: `0${req.mobile}`,
        CallerId: callerId,
        Url: `http://my.exotel.com/${sid}/exoml/start_voice/${appId}`,
        // Read by the flow's TTS step. Not logged and not persisted.
        CustomField: req.message,
        TimeLimit: '60',
        StatusCallback:
          this.config.get<string>('EXOTEL_STATUS_CALLBACK') ?? '',
      });

      const res = await fetch(
        `https://${subdomain}/v1/Accounts/${sid}/Calls/connect.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${auth}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form,
          signal: controller.signal,
        },
      );

      const latencyMs = Date.now() - started;
      const body = (await res.json().catch(() => ({}))) as {
        Call?: { Sid?: string; Status?: string };
        RestException?: { Message?: string; Status?: number };
      };

      if (!res.ok || body.RestException) {
        return {
          status: 'FAILED',
          errorCode: `HTTP_${res.status}`,
          errorDetail: body.RestException?.Message ?? res.statusText,
          latencyMs,
        };
      }
      return {
        status: 'SENT',
        providerMessageId: body.Call?.Sid,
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
