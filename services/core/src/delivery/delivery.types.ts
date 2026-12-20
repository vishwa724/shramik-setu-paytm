/**
 * Delivery provider contract.
 *
 * Deliberately narrow. A provider takes a rendered message and a number,
 * attempts delivery, and reports what happened — it never sees the challenge,
 * the user, or anything else.
 *
 * Two providers per critical capability is the standing rule (see
 * 03_TECHNICAL_ARCHITECTURE.md §7.3). Single-vendor dependency on OTP delivery
 * means a provider outage locks every worker out of the platform simultaneously.
 */
import type { LanguageCode } from './templates';

export type Channel = 'SMS' | 'VOICE' | 'WHATSAPP' | 'CONSOLE';

export type DeliveryStatus =
  | 'PENDING'
  | 'SENT'
  | 'DELIVERED'
  | 'FAILED'
  | 'UNDELIVERED';

export interface DeliveryRequest {
  mobile: string;
  /**
   * Already rendered in the recipient's language. Never stored or logged.
   *
   * Voice providers speak this. SMS providers in India generally do NOT send
   * it: a DLT-registered template is substituted carrier-side from `variables`
   * (see below), and the rendered text is carried only so the console provider
   * can show what the recipient would have received.
   */
  message: string;
  language: LanguageCode;
  /** DLT template id, for SMS in India. */
  templateId?: string | undefined;
  /**
   * Values for the registered template's variables, keyed by variable name.
   *
   * India's DLT regime registers the message BODY with the carrier and accepts
   * only variable values at send time — the sender does not get to supply the
   * text. Passing a rendered body to a template-based endpoint means the
   * variable arrives empty and the worker receives an SMS with no code in it,
   * which is worse than no SMS at all because it looks delivered.
   */
  variables?: Record<string, string> | undefined;
}

export interface DeliveryResult {
  status: DeliveryStatus;
  providerMessageId?: string | undefined;
  errorCode?: string | undefined;
  errorDetail?: string | undefined;
  latencyMs: number;
}

export interface DeliveryProvider {
  /** Stable identifier recorded against every attempt. */
  readonly name: string;
  readonly channel: Channel;
  /** False when credentials are absent, so the service can skip it cleanly. */
  isConfigured(): boolean;
  send(request: DeliveryRequest): Promise<DeliveryResult>;
}

/** Injection tokens. */
export const SMS_PROVIDER = Symbol('SMS_PROVIDER');
export const VOICE_PROVIDER = Symbol('VOICE_PROVIDER');

/**
 * How long to wait on a provider before giving up and trying the next channel.
 *
 * A supervisor standing at a site gate at 7am will not wait fifteen seconds
 * for an SMS that is not coming. Fail fast, fall back, and tell them which
 * channel was actually used.
 */
export const PROVIDER_TIMEOUT_MS = 6_000;
