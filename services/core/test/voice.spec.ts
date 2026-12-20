import { ConfigService } from '@nestjs/config';
import { VoiceService, chunkForSpeech, speechLanguage } from '../src/voice/voice.service';
import { VoiceController } from '../src/voice/voice.controller';

const cfg = (env: Record<string, string | undefined>) => ({ get: (k: string) => env[k] }) as unknown as ConfigService;
const audio = Buffer.alloc(4000, 1).toString('base64');

describe('voice helpers', () => {
  it('speaks Hindi for Hindi, Bhojpuri and Maithili, English for English', () => {
    expect(speechLanguage('bho-IN')).toBe('hi-IN');
    expect(speechLanguage('hi-IN')).toBe('hi-IN');
    expect(speechLanguage('en-IN')).toBe('en-IN');
  });
  it('splits long text under the limit at sentence ends, losing nothing', () => {
    const text = Array.from({ length: 60 }, (_, i) => `यह वाक्य संख्या ${i} है।`).join(' ');
    const parts = chunkForSpeech(text, 200);
    expect(parts.every((p) => p.length <= 200)).toBe(true);
    expect(parts.join(' ')).toBe(text);
  });
});

describe('VoiceService against a stubbed Sarvam', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  it('refuses without a key, and never calls out', async () => {
    const f = jest.fn(); global.fetch = f as never;
    const v = new VoiceService(cfg({}));
    await expect(v.speak('नमस्ते', 'hi-IN')).rejects.toThrow('Voice is not configured');
    expect(f).not.toHaveBeenCalled();
  });

  it('sends the audio as a multipart file with the key header and Hindi', async () => {
    const f = jest.fn(async (_url: string, _init: RequestInit) =>
      new Response(JSON.stringify({ transcript: 'हाँ', language_code: 'hi-IN' }), { status: 200 }));
    global.fetch = f as never;
    const v = new VoiceService(cfg({ SARVAM_API_KEY: 'test-key' }));
    expect(await v.transcribe(audio, 'audio/webm;codecs=opus', 'bho-IN')).toBe('हाँ');
    const [url, init] = f.mock.calls[0]!;
    expect(url).toBe('https://api.sarvam.ai/speech-to-text');
    expect(new Headers(init.headers).get('api-subscription-key')).toBe('test-key');
    const form = init.body as FormData;
    expect(form.get('language_code')).toBe('hi-IN');
    expect(form.get('model')).toBe('saaras:v4');
    expect((form.get('file') as File).size).toBe(4000);
  });

  it('rejects odd audio before calling out', async () => {
    const f = jest.fn(); global.fetch = f as never;
    const v = new VoiceService(cfg({ SARVAM_API_KEY: 'k' }));
    await expect(v.transcribe(audio, 'text/html', 'hi-IN')).rejects.toMatchObject({ detail: 'Unsupported audio type' });
    await expect(v.transcribe('', 'audio/webm', 'hi-IN')).rejects.toMatchObject({ detail: 'No audio was recorded' });
    expect(f).not.toHaveBeenCalled();
  });

  it('turns a Sarvam error into PARTNER_UNAVAILABLE without leaking it', async () => {
    global.fetch = (async () => new Response('{"error":{"message":"bad"}}', { status: 403 })) as never;
    const v = new VoiceService(cfg({ SARVAM_API_KEY: 'k' }));
    await expect(v.speak('नमस्ते', 'hi-IN')).rejects.toMatchObject({ errorCode: 'PARTNER_UNAVAILABLE' });
  });

  it('speaks with text, language_code and the configured voice', async () => {
    const f = jest.fn(async (_u: string, _i: RequestInit) => new Response(JSON.stringify({ audios: ['UklGR'] }), { status: 200 }));
    global.fetch = f as never;
    const v = new VoiceService(cfg({ SARVAM_API_KEY: 'k' }));
    expect(await v.speak('नमस्ते', 'hi-IN')).toEqual(['UklGR']);
    const body = JSON.parse(String(f.mock.calls[0]![1].body));
    expect(body).toMatchObject({ text: 'नमस्ते', language_code: 'hi-IN', model: 'bulbul:v3', speaker: 'priya' });
  });
});

describe('VoiceController', () => {
  const worker = { userId: 'u1', role: 'WORKER', workerId: 'w1' } as never;

  it('speaks the fixed notice and KFS from the server text, before the reply', async () => {
    const spoken: string[] = [];
    const voice = { transcribe: jest.fn(async () => 'हाँ'), speak: jest.fn(async (t: string) => { spoken.push(t); return ['x']; }) };
    const agent = {
      languageOf: async () => 'bho-IN',
      turn: jest.fn(async () => ({ sessionId: 's', reply: 'क्या आप स्वीकार करते हैं?', actions: [],
        notice: { text: 'NOTICE TEXT', language: 'hi' }, kfs: { text: 'KFS TEXT', language: 'hi' } })),
    };
    const c = new VoiceController(voice as never, agent as never);
    const r = await c.turn(worker, { audioBase64: audio, mime: 'audio/webm' });
    expect(agent.turn).toHaveBeenCalledWith(worker, 'हाँ', undefined, 'VOICE');
    expect(spoken).toEqual(['NOTICE TEXT', 'KFS TEXT', 'क्या आप स्वीकार करते हैं?']);
    expect(r.transcript).toBe('हाँ');
  });

  it('still returns the turn as text when speech fails', async () => {
    const voice = { transcribe: jest.fn(), speak: jest.fn(async () => { throw new Error('down'); }) };
    const agent = { languageOf: async () => 'hi-IN', turn: jest.fn(async () => ({ sessionId: 's', reply: 'ठीक है', actions: [] })) };
    const r = await new VoiceController(voice as never, agent as never).turn(worker, { text: 'नमस्ते' });
    expect(r.reply).toBe('ठीक है');
    expect(r.voiceError).toBeTruthy();
    expect(agent.turn).toHaveBeenCalledWith(worker, 'नमस्ते', undefined, 'TEXT');
  });

  it('one clip failing keeps the others', async () => {
    const voice = { transcribe: jest.fn(), speak: jest.fn(async (t: string) => { if (t === 'KFS TEXT') throw new Error('slow'); return [t]; }) };
    const agent = { languageOf: async () => 'hi-IN', turn: jest.fn(async () => ({ sessionId: 's', reply: 'R', actions: [],
      notice: { text: 'NOTICE TEXT', language: 'hi-IN' }, kfs: { text: 'KFS TEXT', language: 'hi-IN' } })) };
    const r = await new VoiceController(voice as never, agent as never).turn(worker, { text: 'हाँ' });
    expect(r.audio).toEqual({ notice: ['NOTICE TEXT'], reply: ['R'] });
    expect(r.voiceError).toBeTruthy();
  });

  it("with speak 'later', returns text at once and speaks only that turn's server text, for that user", async () => {
    const voice = { transcribe: jest.fn(), speak: jest.fn(async (t: string) => [`clip:${t}`]) };
    let n = 0;
    const agent = { languageOf: async () => 'hi-IN', turn: jest.fn(async () => ({ sessionId: 's1', reply: `R${++n}`, actions: [],
      notice: { text: 'NOTICE TEXT', language: 'hi-IN' } })) };
    const c = new VoiceController(voice as never, agent as never);
    const first = await c.turn(worker, { text: 'x', speak: 'later' });
    expect(voice.speak).not.toHaveBeenCalled();
    expect(first.audio).toEqual({});
    expect(first.speakParts).toEqual(['notice', 'reply']);
    const reply = await c.speakPart(worker, { sessionId: 's1', turnId: first.speakTurnId, part: 'reply' });
    expect(reply.clips).toEqual(['clip:R1']);
    const other = { userId: 'u2', role: 'WORKER', workerId: 'w2' } as never;
    await expect(c.speakPart(other, { sessionId: 's1', turnId: first.speakTurnId, part: 'reply' })).rejects.toMatchObject({ errorCode: 'NOT_FOUND' });
    await expect(c.speakPart(worker, { sessionId: 's1', turnId: first.speakTurnId, part: 'kfs' })).rejects.toMatchObject({ errorCode: 'VALIDATION_FAILED' });
    // A newer turn replaces the old one: a late fetch for the first turn gets nothing.
    const second = await c.turn(worker, { text: 'y', speak: 'later' });
    await expect(c.speakPart(worker, { sessionId: 's1', turnId: first.speakTurnId, part: 'reply' })).rejects.toMatchObject({ errorCode: 'NOT_FOUND' });
    expect((await c.speakPart(worker, { sessionId: 's1', turnId: second.speakTurnId, part: 'reply' })).clips).toEqual(['clip:R2']);
  });
});
