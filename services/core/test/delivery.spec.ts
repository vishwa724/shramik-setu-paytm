/**
 * OTP delivery: SMS, voice, and fallback between them.
 *
 * The assertion that matters most is that a worker who cannot receive an SMS
 * still gets their code. For a large share of this workforce voice is not a
 * degraded path — it is the only channel that works at all, so it is tested
 * as a first-class route in both directions.
 */
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { Pool } from 'pg';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import {
  SMS_PROVIDER,
  VOICE_PROVIDER,
  type DeliveryProvider,
  type DeliveryRequest,
  type DeliveryResult,
} from '../src/delivery/delivery.types';
import {
  renderSms,
  renderVoice,
  spaceDigits,
  preferredChannel,
  smsPartCount,
  SMS_TEMPLATES,
  SMS_VARIABLE,
  VOICE_TEMPLATES,
} from '../src/delivery/templates';
import { Msg91SmsProvider } from '../src/delivery/providers/msg91.provider';
import {
  TEST_DATABASE_URL,
  rebuildTestDatabase,
  truncateTransactional,
} from './setup';

/** A provider whose outcome the test controls, and which records what it saw. */
class StubProvider implements DeliveryProvider {
  sent: DeliveryRequest[] = [];
  shouldFail = false;
  configured = true;

  constructor(
    readonly name: string,
    readonly channel: 'SMS' | 'VOICE',
  ) {}

  isConfigured(): boolean {
    return this.configured;
  }

  async send(req: DeliveryRequest): Promise<DeliveryResult> {
    this.sent.push(req);
    if (this.shouldFail) {
      return {
        status: 'FAILED',
        errorCode: 'STUB_FORCED_FAILURE',
        errorDetail: 'forced by test',
        latencyMs: 3,
      };
    }
    return { status: 'SENT', providerMessageId: `${this.name}-1`, latencyMs: 3 };
  }

  reset(): void {
    this.sent = [];
    this.shouldFail = false;
    this.configured = true;
  }
}

describe('OTP delivery', () => {
  let app: INestApplication;
  let pool: Pool;
  let http: () => request.Agent;
  const sms = new StubProvider('stub-sms', 'SMS');
  const voice = new StubProvider('stub-voice', 'VOICE');

  const HINDI_MOBILE = '9810000001';   // prefers SMS
  const BHOJPURI_MOBILE = '9810000002'; // prefers VOICE
  const BENGALI_MOBILE = '9810000003';

  beforeAll(async () => {
    rebuildTestDatabase();
    pool = new Pool({ connectionString: TEST_DATABASE_URL });

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(SMS_PROVIDER)
      .useValue(sms)
      .overrideProvider(VOICE_PROVIDER)
      .useValue(voice)
      .compile();

    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = () => request(app.getHttpServer());
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
  });

  beforeEach(async () => {
    await truncateTransactional(pool);
    sms.reset();
    voice.reset();
    await pool.query(
      `INSERT INTO app_user (mobile, full_name, role, language) VALUES
         ($1,'Hindi Speaker','SUPERVISOR','hi-IN'),
         ($2,'Bhojpuri Speaker','SUPERVISOR','bho-IN'),
         ($3,'Bengali Speaker','SUPERVISOR','bn-IN')`,
      [HINDI_MOBILE, BHOJPURI_MOBILE, BENGALI_MOBILE],
    );
  });

  const deliveries = async (challengeId: string) =>
    (
      await pool.query(
        `SELECT channel, provider, status, attempt, language, error_code, template_id
           FROM otp_delivery WHERE challenge_id = $1 ORDER BY attempt`,
        [challengeId],
      )
    ).rows;

  /* ─────────────────── templates ─────────────────── */

  describe('templates', () => {
    it('renders SMS in every supported language', () => {
      for (const lang of Object.keys(SMS_TEMPLATES) as (keyof typeof SMS_TEMPLATES)[]) {
        const r = renderSms(lang, '482913');
        expect(r.rendered).toContain('482913');
        expect(r.rendered).not.toContain('{code}');
      }
    });

    it('speaks digits individually and repeats the code', () => {
      const script = renderVoice('hi-IN', '482913');
      // "4, 8, 2, 9, 1, 3" — never "four hundred eighty-two thousand..."
      expect(script).toContain('4, 8, 2, 9, 1, 3');
      // Spoken twice, because a listener on a noisy site gets one chance.
      const occurrences = script.split('4, 8, 2, 9, 1, 3').length - 1;
      expect(occurrences).toBe(2);
    });

    it('has a voice script for every language that has an SMS template', () => {
      expect(Object.keys(VOICE_TEMPLATES).sort()).toEqual(
        Object.keys(SMS_TEMPLATES).sort(),
      );
    });

    it('keeps every body within a single SMS part', () => {
      // A code split across two parts arrives out of order often enough to be
      // unusable. smsPartCount owns the GSM-7/UCS-2 rule so a template edit
      // cannot quietly push a language onto two messages.
      for (const lang of Object.keys(SMS_TEMPLATES) as (keyof typeof SMS_TEMPLATES)[]) {
        const { rendered } = renderSms(lang, '482913');
        expect({ lang, parts: smsPartCount(rendered) }).toEqual({ lang, parts: 1 });
      }
    });

    it('supplies the code as a template variable, not as a body', () => {
      // Under DLT the carrier substitutes into the REGISTERED body. A provider
      // that sends rendered text delivers an SMS with no code in it.
      for (const lang of Object.keys(SMS_TEMPLATES) as (keyof typeof SMS_TEMPLATES)[]) {
        expect(renderSms(lang, '482913').variables).toEqual({ [SMS_VARIABLE]: '482913' });
      }
    });

    it('defaults to voice for languages whose speakers least often read script', () => {
      expect(preferredChannel('bho-IN')).toBe('VOICE');
      expect(preferredChannel('mai-IN')).toBe('VOICE');
      expect(preferredChannel('hi-IN')).toBe('SMS');
      // An explicit preference always wins.
      expect(preferredChannel('bho-IN', 'SMS')).toBe('SMS');
      expect(preferredChannel('hi-IN', 'VOICE')).toBe('VOICE');
    });

    it('separates digits for TTS', () => {
      expect(spaceDigits('123456', ', ')).toBe('1, 2, 3, 4, 5, 6');
    });
  });

  /* ─────────────────── channel selection ─────────────────── */

  it('sends SMS for a Hindi speaker', async () => {
    const res = await http()
      .post('/v1/auth/otp')
      .send({ mobile: HINDI_MOBILE })
      .expect(202);

    expect(res.body.channel).toBe('SMS');
    expect(res.body.usedFallback).toBe(false);
    expect(sms.sent).toHaveLength(1);
    expect(voice.sent).toHaveLength(0);
    expect(sms.sent[0]!.language).toBe('hi-IN');
    expect(sms.sent[0]!.message).toContain(res.body.devCode);
    // The value an Indian carrier actually substitutes into the registered
    // body. Without it the SMS is delivered with a blank where the code goes.
    expect(sms.sent[0]!.variables).toEqual({ [SMS_VARIABLE]: res.body.devCode });
  });

  it('gives a voice provider a script and no template variables', async () => {
    await http().post('/v1/auth/otp').send({ mobile: BHOJPURI_MOBILE }).expect(202);

    expect(voice.sent[0]!.variables).toBeUndefined();
    expect(voice.sent[0]!.templateId).toBeUndefined();
  });

  it('calls a Bhojpuri speaker instead of texting them', async () => {
    const res = await http()
      .post('/v1/auth/otp')
      .send({ mobile: BHOJPURI_MOBILE })
      .expect(202);

    expect(res.body.channel).toBe('VOICE');
    expect(res.body.usedFallback).toBe(false);
    expect(voice.sent).toHaveLength(1);
    expect(sms.sent).toHaveLength(0);
    // Voice must carry a spoken script, not the SMS body.
    expect(voice.sent[0]!.message).toContain(spaceDigits(res.body.devCode, ', '));
  });

  it('honours an explicit request for a voice call', async () => {
    const res = await http()
      .post('/v1/auth/otp')
      .send({ mobile: HINDI_MOBILE, preferVoice: true })
      .expect(202);

    expect(res.body.channel).toBe('VOICE');
    expect(voice.sent).toHaveLength(1);
    expect(sms.sent).toHaveLength(0);
  });

  it('renders in the recipient’s own language', async () => {
    await http().post('/v1/auth/otp').send({ mobile: BENGALI_MOBILE }).expect(202);
    expect(sms.sent[0]!.language).toBe('bn-IN');
    expect(sms.sent[0]!.message).toContain('শ্রমিক সেতু');
  });

  /* ─────────────────── fallback ─────────────────── */

  it('falls back to a voice call when SMS fails', async () => {
    sms.shouldFail = true;

    const res = await http()
      .post('/v1/auth/otp')
      .send({ mobile: HINDI_MOBILE })
      .expect(202);

    expect(res.body.channel).toBe('VOICE');
    expect(res.body.usedFallback).toBe(true);
    expect(sms.sent).toHaveLength(1);
    expect(voice.sent).toHaveLength(1);

    // Both attempts recorded, in order, with the failure reason.
    const rows = await deliveries(res.body.challengeId);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ channel: 'SMS', status: 'FAILED', attempt: 1 });
    expect(rows[0].error_code).toBe('STUB_FORCED_FAILURE');
    expect(rows[1]).toMatchObject({ channel: 'VOICE', status: 'SENT', attempt: 2 });
  });

  it('falls back to SMS when a voice call fails', async () => {
    voice.shouldFail = true;

    const res = await http()
      .post('/v1/auth/otp')
      .send({ mobile: BHOJPURI_MOBILE })
      .expect(202);

    expect(res.body.channel).toBe('SMS');
    expect(res.body.usedFallback).toBe(true);

    const rows = await deliveries(res.body.challengeId);
    expect(rows[0]).toMatchObject({ channel: 'VOICE', status: 'FAILED' });
    expect(rows[1]).toMatchObject({ channel: 'SMS', status: 'SENT' });
  });

  it('skips an unconfigured provider without consuming an attempt slot', async () => {
    sms.configured = false;

    const res = await http()
      .post('/v1/auth/otp')
      .send({ mobile: HINDI_MOBILE })
      .expect(202);

    expect(res.body.channel).toBe('VOICE');
    expect(sms.sent).toHaveLength(0); // never called

    const rows = await deliveries(res.body.challengeId);
    expect(rows[0].error_code).toBe('PROVIDER_NOT_CONFIGURED');
    expect(rows[1]).toMatchObject({ channel: 'VOICE', status: 'SENT' });
  });

  it('still issues a challenge when every channel fails', async () => {
    sms.shouldFail = true;
    voice.shouldFail = true;

    const res = await http()
      .post('/v1/auth/otp')
      .send({ mobile: HINDI_MOBILE })
      .expect(202);

    // A challenge is returned regardless: telling a caller that delivery
    // failed is itself a signal about which numbers are real.
    expect(res.body.challengeId).toBeTruthy();
    expect(res.body.channel).toBeNull();

    const rows = await deliveries(res.body.challengeId);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === 'FAILED')).toBe(true);

    // And the code still verifies, so a support call can read it out.
    await http()
      .post('/v1/auth/verify')
      .send({ challengeId: res.body.challengeId, code: res.body.devCode })
      .expect(200);
  });

  /* ─────────────────── the code must not leak ─────────────────── */

  it('never stores the message body or the code', async () => {
    const res = await http()
      .post('/v1/auth/otp')
      .send({ mobile: HINDI_MOBILE })
      .expect(202);

    const code = res.body.devCode as string;

    // otp_delivery holds metadata only — no column carries the body.
    const { rows: cols } = await pool.query(
      `SELECT column_name FROM information_schema.columns
        WHERE table_name = 'otp_delivery'`,
    );
    const names = cols.map((c: { column_name: string }) => c.column_name);
    expect(names).not.toContain('message');
    expect(names).not.toContain('body');

    // And no row anywhere in the delivery record contains the code.
    const { rows } = await pool.query(
      `SELECT to_jsonb(d)::text AS blob FROM otp_delivery d
        WHERE challenge_id = $1`,
      [res.body.challengeId],
    );
    for (const r of rows) {
      expect(r.blob).not.toContain(code);
    }

    // The challenge itself stores only the HMAC.
    const { rows: ch } = await pool.query(
      `SELECT encode(code_hash,'hex') AS hex FROM otp_challenge WHERE id = $1`,
      [res.body.challengeId],
    );
    expect(ch[0].hex).toHaveLength(64);
    expect(ch[0].hex).not.toContain(code);
  });

  /* ─────────────────── operational visibility ─────────────────── */

  it('reports delivery health by channel', async () => {
    await http().post('/v1/auth/otp').send({ mobile: HINDI_MOBILE }).expect(202);
    sms.shouldFail = true;
    await http().post('/v1/auth/otp').send({ mobile: BENGALI_MOBILE }).expect(202);

    interface HealthRow {
      channel: string;
      attempts: string;
      succeeded: string;
      failed: string;
      success_pct: string;
    }
    const { rows } = await pool.query<HealthRow>(
      `SELECT channel, attempts, succeeded, failed, success_pct
         FROM otp_delivery_health ORDER BY channel`,
    );
    const byChannel = new Map(rows.map((r) => [r.channel, r]));

    // One SMS succeeded, one failed → 50%.
    const smsRow = byChannel.get('SMS')!;
    expect(Number(smsRow.attempts)).toBe(2);
    expect(Number(smsRow.succeeded)).toBe(1);
    expect(Number(smsRow.success_pct)).toBe(50);
    // The fallback voice call carried the second one.
    expect(Number(byChannel.get('VOICE')!.succeeded)).toBe(1);
  });

  it('records the DLT template used for an SMS', async () => {
    const res = await http()
      .post('/v1/auth/otp')
      .send({ mobile: HINDI_MOBILE })
      .expect(202);

    const rows = await deliveries(res.body.challengeId);
    // Recorded so a carrier rejection is diagnosable rather than mysterious.
    expect(rows[0].template_id).toBe(SMS_TEMPLATES['hi-IN'].dltTemplateId);
  });

  /* ─────────────────── the MSG91 provider itself ─────────────────── */

  describe('MSG91 provider', () => {
    const provider = (over: Record<string, string> = {}) => {
      const values: Record<string, string> = {
        MSG91_AUTH_KEY: 'k', MSG91_SENDER_ID: 'SHRMSU', ...over,
      };
      return new Msg91SmsProvider({
        get: (k: string) => values[k],
      } as unknown as ConfigService);
    };
    const req = (over: Partial<DeliveryRequest> = {}): DeliveryRequest => ({
      mobile: '9810000001',
      message: '482913 is your Shramik Setu code.',
      language: 'en-IN',
      templateId: 'REGISTERED_ID',
      variables: { [SMS_VARIABLE]: '482913' },
      ...over,
    });

    const realFetch = global.fetch;
    afterEach(() => { global.fetch = realFetch; });

    it('refuses to send against an unregistered template', async () => {
      // Carriers drop unregistered transactional SMS silently, which is
      // indistinguishable from a worker ignoring the app.
      const r = await provider().send(req({ templateId: 'DLT_PLACEHOLDER_EN' }));
      expect(r.status).toBe('FAILED');
      expect(r.errorCode).toBe('DLT_TEMPLATE_MISSING');
    });

    it('refuses to send with no template variables', async () => {
      // The regression this guards: passing a rendered body to a template
      // endpoint delivers a message with a BLANK where the code belongs, and
      // the carrier reports it as a success.
      const r = await provider().send(req({ variables: undefined }));
      expect(r.status).toBe('FAILED');
      expect(r.errorCode).toBe('DLT_VARIABLES_MISSING');
    });

    it('posts variable values, never a rendered body', async () => {
      let body: any;
      global.fetch = (async (_url: string, init: RequestInit) => {
        body = JSON.parse(String(init.body));
        return { ok: true, status: 200, json: async () => ({ request_id: 'r1' }) };
      }) as unknown as typeof fetch;

      const r = await provider().send(req());

      expect(r.status).toBe('SENT');
      expect(body.template_id).toBe('REGISTERED_ID');
      expect(body.recipients[0]).toEqual({ mobiles: '919810000001', code: '482913' });
      // The DLT-registered body is the message. Sending our own text alongside
      // a template id is the bug this asserts against.
      expect(body.recipients[0].message).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain('Shramik Setu code');
    });
  });
});
