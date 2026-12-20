import { Body, Controller, HttpStatus, Logger, Post } from '@nestjs/common';
import { ProblemException } from '../common/problem';
import { randomUUID } from 'node:crypto';
import { CurrentUser } from '../authz/authz.decorators';
import type { Principal } from '../auth/token.service';
import { AgentService, type AgentReply } from '../agent/agent.service';
import { VoiceService } from './voice.service';

export interface VoiceReply extends AgentReply {
  transcript?: string;
  /** Base64 WAV clips: the fixed notice and KFS first, then the reply. */
  audio: { notice?: string[]; kfs?: string[]; reply?: string[] };
  voiceError?: string;
  /** With speak 'later': the parts to fetch from /v1/voice/speak, in playing order. */
  speakParts?: Part[];
  /** Names this turn's speech, so a late fetch never gets a newer turn's words. */
  speakTurnId?: string;
}

type Part = 'notice' | 'kfs' | 'reply';

/** What a turn may speak afterwards: only the server's own texts from that turn. */
interface Pending { userId: string; turnId: string; parts: Partial<Record<Part, [string, string]>>; at: number }
const PENDING_TTL_MS = 10 * 60_000;

@Controller('v1/voice')
export class VoiceController {
  private readonly log = new Logger('VoiceController');
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly voice: VoiceService, private readonly agent: AgentService) {}

  /** A spoken turn: Sarvam hears it, the agent answers, Sarvam speaks the answer. */
  @Post('turn')
  async turn(@CurrentUser() p: Principal,
             @Body() b: { audioBase64?: string; mime?: string; text?: string; sessionId?: string; speak?: boolean | 'later' }): Promise<VoiceReply> {
    if (b?.text !== undefined && typeof b.text !== 'string') throw ProblemException.validation('text must be a string');
    if (b?.audioBase64 !== undefined && typeof b.audioBase64 !== 'string') throw ProblemException.validation('audio must be base64 text');
    const language = await this.agent.languageOf(p);
    let transcript: string | undefined;
    if (b?.audioBase64) transcript = await this.voice.transcribe(b?.audioBase64, b.mime ?? 'audio/webm', language);
    const r = await this.agent.turn(p, transcript ?? b.text ?? '', b.sessionId, b?.audioBase64 ? 'VOICE' : 'TEXT');
    const out: VoiceReply = { ...r, transcript, audio: {} };
    if (b.speak === false) return out;
    const jobs: Record<Part, [string, string] | null> = {
      notice: r.notice ? [r.notice.text, r.notice.language ?? language] : null,
      kfs: r.kfs ? [r.kfs.text, r.kfs.language ?? language] : null,
      reply: r.reply ? [r.reply, language] : null,
    };
    if (b.speak === 'later') {
      // Show the words now; the phone fetches each clip next. Speech is the slow
      // part on a weak connection, and the worker should not wait for it to read.
      const parts: Pending['parts'] = {};
      for (const k of ['notice', 'kfs', 'reply'] as Part[]) if (jobs[k]) parts[k] = jobs[k]!;
      const turnId = randomUUID();
      this.remember(r.sessionId, { userId: p.userId, turnId, parts, at: Date.now() });
      out.speakParts = Object.keys(parts) as Part[];
      out.speakTurnId = turnId;
      return out;
    }
    // The fixed texts are spoken from the server's own text, never the model's words.
    // All three are fetched at once, and one failing does not lose the others:
    // the phone speaks a missing clip itself from the text.
    const keys = (Object.keys(jobs) as Part[]).filter((k) => jobs[k]);
    const results = await Promise.allSettled(keys.map((k) => this.voice.speak(jobs[k]![0], jobs[k]![1])));
    results.forEach((res, i) => {
      const k = keys[i]!;
      if (res.status === 'fulfilled') out.audio[k] = res.value;
      else {
        const err = res.reason as Error;
        this.log.warn(`speech for ${k} failed after the turn: ${err.name}: ${err.message}`);
        out.voiceError = 'Voice unavailable, showing text';
      }
    });
    return out;
  }

  private remember(sessionId: string, v: Pending) {
    const now = Date.now();
    for (const [k, e] of this.pending) if (now - e.at > PENDING_TTL_MS) this.pending.delete(k);
    this.pending.set(sessionId, v);
    if (this.pending.size > 500) this.pending.delete(this.pending.keys().next().value!);
  }

  /**
   * The audio for one part of the worker's latest turn. It speaks only text the
   * server produced in that turn, for the same signed-in user: never text sent in.
   */
  @Post('speak')
  async speakPart(@CurrentUser() p: Principal, @Body() b: { sessionId?: string; turnId?: string; part?: Part }) {
    const e = b?.sessionId ? this.pending.get(b.sessionId) : undefined;
    if (!e || e.userId !== p.userId || e.turnId !== b?.turnId || Date.now() - e.at > PENDING_TTL_MS) {
      throw ProblemException.notFound('speech for this turn', b?.sessionId ?? '');
    }
    const part = b?.part;
    const job = part === 'notice' || part === 'kfs' || part === 'reply' ? e.parts[part] : undefined;
    if (!job) throw new ProblemException('VALIDATION_FAILED', HttpStatus.UNPROCESSABLE_ENTITY, 'Nothing to speak for that part');
    return { part, clips: await this.voice.speak(job[0], job[1]) };
  }
}
