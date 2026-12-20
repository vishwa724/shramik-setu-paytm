/**
 * The demo login block, and what stops it becoming a way in.
 *
 * This is the only mechanism in the system that returns a verification code in
 * an API response while running production configuration. The tests that
 * matter here are not the ones proving it works — they are the ones proving
 * how narrowly it works, and that every misconfiguration fails toward "nobody
 * can demo" rather than "anyone can log in".
 */
import { ConfigService } from '@nestjs/config';
import { DemoLogin } from '../src/auth/demo-login';
import { ConsoleDeliveryProvider } from '../src/delivery/providers/console.provider';

const config = (values: Record<string, string | undefined>) =>
  ({ get: (k: string) => values[k] }) as unknown as ConfigService;

const req = (mobile: string) => ({
  mobile,
  message: '482913 is your code',
  language: 'en-IN' as const,
});

describe('Demo login', () => {
  beforeEach(() => DemoLogin.resetAnnouncement());

  /* ───────────────────────── off by default ───────────────────────── */

  it('is off when nothing is configured', () => {
    expect(DemoLogin.prefix(config({}))).toBeNull();
    expect(DemoLogin.isDemoMobile(config({}), '9000000001')).toBe(false);
  });

  it('is off for an empty or whitespace prefix', () => {
    expect(DemoLogin.prefix(config({ DEMO_LOGIN_PREFIX: '' }))).toBeNull();
    expect(DemoLogin.prefix(config({ DEMO_LOGIN_PREFIX: '   ' }))).toBeNull();
  });

  /* ───────────────────── misconfiguration fails safe ──────────────── */

  it('refuses a prefix short enough to cover real numbers', () => {
    // "9" would cover most mobile numbers in India. The feature must switch
    // OFF, not widen, when someone sets something careless.
    for (const bad of ['9', '90', '900', '9000', '90000']) {
      DemoLogin.resetAnnouncement();
      expect(DemoLogin.prefix(config({ DEMO_LOGIN_PREFIX: bad }))).toBeNull();
    }
  });

  it('refuses a prefix that is not a mobile prefix at all', () => {
    for (const bad of ['abcdef', '123456', '000000', '9000ab', '-90000']) {
      DemoLogin.resetAnnouncement();
      expect(DemoLogin.prefix(config({ DEMO_LOGIN_PREFIX: bad }))).toBeNull();
    }
  });

  it('refuses a prefix longer than a mobile number', () => {
    expect(DemoLogin.prefix(config({ DEMO_LOGIN_PREFIX: '90000000011' }))).toBeNull();
  });

  it('accepts the reserved demo block', () => {
    expect(DemoLogin.prefix(config({ DEMO_LOGIN_PREFIX: '900000' }))).toBe('900000');
  });

  /* ────────────────────────── scope of effect ─────────────────────── */

  it('covers the demo block and nothing outside it', () => {
    const c = config({ DEMO_LOGIN_PREFIX: '900000' });

    expect(DemoLogin.isDemoMobile(c, '9000000001')).toBe(true);
    expect(DemoLogin.isDemoMobile(c, '9000009999')).toBe(true);

    // Real-looking numbers, including ones a digit away from the block.
    expect(DemoLogin.isDemoMobile(c, '9000019999')).toBe(false);
    expect(DemoLogin.isDemoMobile(c, '9810000001')).toBe(false);
    expect(DemoLogin.isDemoMobile(c, '8000000001')).toBe(false);
    expect(DemoLogin.isDemoMobile(c, '6000000001')).toBe(false);
    expect(DemoLogin.isDemoMobile(c, undefined)).toBe(false);
  });

  /* ─────────────── the console provider under production ──────────── */

  it('in production, carries a code for the demo block only', async () => {
    const provider = new ConsoleDeliveryProvider(
      config({ NODE_ENV: 'production', DEMO_LOGIN_PREFIX: '900000' }),
    );

    expect(provider.isConfigured()).toBe(true);

    const demo = await provider.send(req('9000000001'));
    expect(demo.status).toBe('SENT');

    // The assertion this file exists for: a real worker's number still gets a
    // hard failure in production, never a code written to a log.
    const real = await provider.send(req('9810000001'));
    expect(real.status).toBe('FAILED');
    expect(real.errorCode).toBe('CONSOLE_PROVIDER_IN_PRODUCTION');
  });

  it('in production without a demo block, refuses everything', () => {
    const provider = new ConsoleDeliveryProvider(config({ NODE_ENV: 'production' }));
    expect(provider.isConfigured()).toBe(false);
  });

  it('a bad prefix in production refuses everything, including the demo block', async () => {
    // Fails toward nobody-can-demo. The dangerous direction would be for a
    // malformed prefix to be treated as "match everything".
    const provider = new ConsoleDeliveryProvider(
      config({ NODE_ENV: 'production', DEMO_LOGIN_PREFIX: '9' }),
    );

    expect(provider.isConfigured()).toBe(false);
    const res = await provider.send(req('9000000001'));
    expect(res.status).toBe('FAILED');
  });

  it('outside production it behaves as before, with or without a prefix', async () => {
    const provider = new ConsoleDeliveryProvider(config({ NODE_ENV: 'development' }));
    expect(provider.isConfigured()).toBe(true);
    expect((await provider.send(req('9810000001'))).status).toBe('SENT');
  });
});
