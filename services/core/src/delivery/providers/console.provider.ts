/**
 * Console provider — development and tests only.
 *
 * Refuses to operate when NODE_ENV is production. Silently "delivering" a code
 * to a log file in production would mean nobody can log in and nothing looks
 * broken, which is the worst possible failure.
 */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DemoLogin } from '../../auth/demo-login';
import type {
  Channel,
  DeliveryProvider,
  DeliveryRequest,
  DeliveryResult,
} from '../delivery.types';

@Injectable()
export class ConsoleDeliveryProvider implements DeliveryProvider {
  readonly name = 'console';
  readonly channel: Channel = 'CONSOLE';
  private readonly log = new Logger(ConsoleDeliveryProvider.name);

  constructor(private readonly config: ConfigService) {}

  isConfigured(): boolean {
    if ((this.config.get<string>('NODE_ENV') ?? 'development') !== 'production') return true;
    // In production this provider stands in only when a demo block is
    // configured, and send() still refuses any number outside it.
    return DemoLogin.prefix(this.config) !== null;
  }

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    const started = Date.now();
    const isProduction =
      (this.config.get<string>('NODE_ENV') ?? 'development') === 'production';

    // The rule that matters: in production this provider will carry a code for
    // a reserved demo number and for nothing else. A real worker's number
    // still gets a hard failure rather than a code written to a log file,
    // which is the whole reason the guard exists.
    if (isProduction && !DemoLogin.isDemoMobile(this.config, req.mobile)) {
      return {
        status: 'FAILED',
        errorCode: 'CONSOLE_PROVIDER_IN_PRODUCTION',
        errorDetail: 'The console provider must never be used in production.',
        latencyMs: Date.now() - started,
      };
    }
    // The message contains the code, so this is a development-only line.
    this.log.debug(`[dev delivery → ${req.mobile}] ${req.message}`);
    return { status: 'SENT', providerMessageId: `console-${Date.now()}`, latencyMs: 0 };
  }
}
