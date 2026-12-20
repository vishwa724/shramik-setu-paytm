import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ProblemException } from '../common/problem';

const SARVAM = 'https://api.sarvam.ai';
const TTS_MAX_CHARS = 2400; // Sarvam allows 2,500 per request
const ALLOWED_AUDIO = /^audio\/(webm|ogg|wav|x-wav|mpeg|mp4|aac)(;.*)?$/;
const MAX_AUDIO_BYTES = 1_000_000; // ~60 s of browser Opus; Sarvam's sync API is for < 30 s

/** Sarvam speaks Hindi; Bhojpuri and Maithili workers hear Hindi (decided in the plan). */
export function speechLanguage(lang: string): 'hi-IN' | 'en-IN' {
  return lang.startsWith('en') ? 'en-IN' : 'hi-IN';
}

/** Split text into pieces under the TTS limit, at sentence ends where possible. */
export function chunkForSpeech(text: string, max = TTS_MAX_CHARS): string[] {
  const parts = text.split(/(?<=[।.!?])\s+/);
  const out: string[] = [];
  let cur = '';
  for (const p of parts) {
    if ((cur + ' ' + p).trim().length <= max) { cur = (cur + ' ' + p).trim(); continue; }
    if (cur) out.push(cur);
    for (let i = 0; i < p.length; i += max) out.push(p.slice(i, i + max));
    cur = '';
    if (out.length && out[out.length - 1]!.length < max && p.length > max) cur = out.pop()!;
  }
  if (cur) out.push(cur);
  return out.filter(Boolean);
}

/**
 * Sarvam speech in and out. The key comes from SARVAM_API_KEY in the local
 * .env and is never logged, returned or passed to the model.
 */
@Injectable()
export class VoiceService {
  private readonly log = new Logger('VoiceService');

  constructor(private readonly config: ConfigService) {}

  private key(): string {
    const k = this.config.get<string>('SARVAM_API_KEY')?.trim();
    if (!k) throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Voice is not configured', 'Type instead');
    return k;
  }

  async transcribe(audioBase64: string, mime: string, language: string): Promise<string> {
    if (!ALLOWED_AUDIO.test(mime ?? '')) throw ProblemException.validation('Unsupported audio type');
    const bytes = Buffer.from(audioBase64 ?? '', 'base64');
    if (bytes.length < 200) throw ProblemException.validation('No audio was recorded');
    if (bytes.length > MAX_AUDIO_BYTES) throw ProblemException.validation('Recording too long; keep it under 30 seconds');
    const form = new FormData();
    const ext = mime.includes('ogg') ? 'ogg' : mime.includes('wav') ? 'wav' : mime.includes('mp4') ? 'm4a' : 'webm';
    form.append('file', new Blob([bytes], { type: mime.split(';')[0] }), `speech.${ext}`);
    form.append('model', this.config.get<string>('SARVAM_STT_MODEL') ?? 'saaras:v4');
    form.append('mode', 'transcribe');
    form.append('language_code', speechLanguage(language));
    const res = await this.call('/speech-to-text', { method: 'POST', body: form });
    const transcript = String((res as { transcript?: string }).transcript ?? '').trim();
    if (!transcript) throw ProblemException.unprocessable('VALIDATION_FAILED', 'Could not hear anything', 'Please speak again');
    return transcript;
  }

  /** Returns base64 WAV clips, one per chunk, to play in order. */
  /**
   * Spoken audio for fixed texts (the consent notice) repeats word for word,
   * so it is kept in memory. Bounded, oldest out first.
   */
  private readonly cache = new Map<string, string[]>();

  /**
   * Returns base64 WAV clips, one per chunk, to play in order. Chunks are
   * fetched together. The sample rate is phone quality by default
   * (SARVAM_SAMPLE_RATE, 8000): a long reply at 22050 Hz is about 1 MB and took
   * 14 s to download on a slow connection; at 8000 Hz it is a third of that.
   * Set 16000 or 22050 where the connection is good.
   */
  async speak(text: string, language: string): Promise<string[]> {
    const rate = Number(this.config.get<string>('SARVAM_SAMPLE_RATE') ?? 8000);
    const cacheKey = `${language}|${rate}|${text}`;
    const hit = this.cache.get(cacheKey);
    if (hit) return hit;
    const clips = await Promise.all(chunkForSpeech(text).map(async (chunk) => {
      const res = await this.call('/text-to-speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: chunk,
          language_code: speechLanguage(language),
          model: this.config.get<string>('SARVAM_TTS_MODEL') ?? 'bulbul:v3',
          speaker: this.config.get<string>('SARVAM_SPEAKER') ?? 'priya',
          pace: 0.95,
          speech_sample_rate: [8000, 16000, 22050, 24000].includes(rate) ? rate : 8000,
        }),
      }) as { audios?: string[] };
      return (res.audios ?? []).join('');
    }));
    // Empty speech is a failure, not something to remember and replay.
    if (!clips.length || clips.some((c) => !c)) {
      throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Speech service returned no audio', 'Type instead');
    }
    this.cache.set(cacheKey, clips);
    if (this.cache.size > 50) this.cache.delete(this.cache.keys().next().value!);
    return clips;
  }

  private async call(path: string, init: RequestInit): Promise<unknown> {
    const headers = new Headers(init.headers);
    headers.set('api-subscription-key', this.key());
    let res: Response;
    try {
      res = await fetch(`${SARVAM}${path}`, { ...init, headers, signal: AbortSignal.timeout(25_000) });
    } catch (err) {
      this.log.error(`Sarvam ${path} unreachable: ${(err as Error).name}`);
      throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Voice service unreachable', 'Type instead');
    }
    if (!res.ok) {
      // Log the status and Sarvam's message only; never the key or the audio.
      const body = await res.text().catch(() => '');
      this.log.error(`Sarvam ${path} ${res.status}: ${body.slice(0, 300)}`);
      throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Voice service error', 'Type instead');
    }
    try {
      // The body can be large (spoken audio) and the timeout covers reading it too.
      return await res.json();
    } catch (err) {
      this.log.error(`Sarvam ${path} reply unreadable: ${(err as Error).name}`);
      throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Voice service unreachable', 'Type instead');
    }
  }
}
