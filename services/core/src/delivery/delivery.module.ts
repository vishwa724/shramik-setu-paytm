import { Global, Logger, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DeliveryService } from './delivery.service';
import { Msg91SmsProvider } from './providers/msg91.provider';
import { ExotelVoiceProvider } from './providers/exotel.provider';
import { ConsoleDeliveryProvider } from './providers/console.provider';
import { SMS_PROVIDER, VOICE_PROVIDER, type DeliveryProvider } from './delivery.types';
import { DemoLogin } from '../auth/demo-login';

/**
 * Provider selection.
 *
 * A configured real provider is preferred; otherwise the console provider
 * stands in, which is refused outright in production. The effect is that a
 * production deployment missing MSG91 or Exotel credentials fails loudly at
 * the first send rather than silently logging codes nobody reads.
 */
function pick(
  real: DeliveryProvider,
  fallback: ConsoleDeliveryProvider,
  config: ConfigService,
  kind: string,
): DeliveryProvider {
  const env = config.get<string>('NODE_ENV') ?? 'development';
  if (real.isConfigured()) return real;

  if (env === 'production' && DemoLogin.prefix(config) !== null) {
    // A demo block is configured. Fall through to the console provider, which
    // will carry codes for that block and refuse every other number.
    return fallback;
  }

  if (env === 'production') {
    // Return the real one anyway: its send() reports a clear
    // PROVIDER_NOT_CONFIGURED, which is far better than a code written to a
    // log file in production.
    new Logger('DeliveryModule').error(
      `${kind} provider "${real.name}" is not configured in production. ` +
        `Codes will NOT be delivered.`,
    );
    return real;
  }
  return fallback;
}

@Global()
@Module({
  providers: [
    Msg91SmsProvider,
    ExotelVoiceProvider,
    ConsoleDeliveryProvider,
    {
      provide: SMS_PROVIDER,
      useFactory: (m: Msg91SmsProvider, c: ConsoleDeliveryProvider, cfg: ConfigService) =>
        pick(m, c, cfg, 'SMS'),
      inject: [Msg91SmsProvider, ConsoleDeliveryProvider, ConfigService],
    },
    {
      provide: VOICE_PROVIDER,
      useFactory: (e: ExotelVoiceProvider, c: ConsoleDeliveryProvider, cfg: ConfigService) =>
        pick(e, c, cfg, 'Voice'),
      inject: [ExotelVoiceProvider, ConsoleDeliveryProvider, ConfigService],
    },
    DeliveryService,
  ],
  exports: [DeliveryService, SMS_PROVIDER, VOICE_PROVIDER],
})
export class DeliveryModule {}
