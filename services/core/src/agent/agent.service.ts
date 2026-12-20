import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Anthropic from '@anthropic-ai/sdk';
import { randomUUID } from 'node:crypto';
import { DbService } from '../db/db.service';
import { ProblemException } from '../common/problem';
import type { Principal } from '../auth/token.service';
import { AdvanceService } from '../advance/advance.service';
import { GrievanceService } from '../grievance/grievance.service';
import { GRIEVANCE_CATEGORIES } from '../grievance/grievance.dto';
import { consentNotice } from '../advance/kfs';

const MODEL = 'claude-haiku-5-5';
const MAX_STEPS = 6;
const SESSION_TTL_MS = 30 * 60_000;

interface Session {
  id: string;
  userId: string;
  workerId: string;
  language: string;
  firstName: string;
  messages: Anthropic.MessageParam[];
  turn: number;
  /** Committed only when a turn completes and its reply reaches the phone. */
  offerId?: string;
  kfs?: { id: string; turn: number };
  noticeTurn?: number;
  /** One turn at a time per session. */
  lock: Promise<void>;
  touched: number;
}

/** State a turn produces; it counts only if the whole turn succeeds. */
const HINDI_MONTHS = ['जनवरी', 'फ़रवरी', 'मार्च', 'अप्रैल', 'मई', 'जून', 'जुलाई', 'अगस्त', 'सितंबर', 'अक्टूबर', 'नवंबर', 'दिसंबर'];
/** 2027-01-07 → "7 जनवरी", the way a date is said aloud. */
export function sayDate(iso?: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '');
  return m ? `${Number(m[3])} ${HINDI_MONTHS[Number(m[2]) - 1]}` : (iso ?? '');
}

interface Pending {
  turn: number;
  offerId?: string | null;
  kfs?: { id: string; turn: number } | null;
  noticeTurn?: number;
  /** Server-written lines for actions with a lasting effect, said if narration fails. */
  receipts: string[];
}

export interface AgentReply {
  sessionId: string;
  reply: string;
  /** Fixed KFS text, to be played verbatim BEFORE the reply. Never model-written. */
  kfs?: { text: string; language: string };
  /** Fixed consent notice, to be played verbatim BEFORE the reply. Never model-written. */
  notice?: { text: string; language: string };
  actions: { tool: string; ok: boolean }[];
}

const TOOLS: Anthropic.Tool[] = [
  {
    name: 'get_balance',
    description: "The worker's wages this month from the attendance-backed ledger: days worked, rupees earned, rupees for days under review, payday, and any open advance.",
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'get_advance_offer',
    description: 'Ask the risk model and policy for an advance offer against wages already earned. Returns the limit in rupees and plain-language reasons. Call this before mentioning any limit.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'read_kfs',
    description: 'Play the lender\'s Key Fact Statement for the chosen amount. The system plays the fixed text to the worker itself; you never repeat or summarise it. Call only after the worker has chosen an amount within the offered limit.',
    input_schema: {
      type: 'object',
      properties: { amount_rupees: { type: 'integer', description: 'Multiple of 100, within the offer limit' } },
      required: ['amount_rupees'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'record_consent',
    description: "Record the worker's consent to share their work and wage record with the lender (purpose CREDIT). Call only after you have explained this in one sentence and the worker has clearly agreed in their own words.",
    input_schema: {
      type: 'object',
      properties: { purpose: { type: 'string', enum: ['CREDIT'] } },
      required: ['purpose'],
      additionalProperties: false,
    },
    strict: true,
  },
  {
    name: 'accept_advance',
    description: 'Accept the advance whose Key Fact Statement was just played. Call only when the worker clearly says yes AFTER hearing the Key Fact Statement. Their own words are recorded as evidence.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
    strict: true,
  },
  {
    name: 'withdraw_consent',
    description: 'The worker withdraws their consent to share their work record with the lender. Call when they clearly ask to stop sharing. Loans already taken are not affected.',
    input_schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    strict: true,
  },
  {
    name: 'raise_grievance',
    description: 'Register a complaint for the worker (unpaid or short wages, wrong attendance, unsafe site, harassment, papers withheld, or other). Confirm the details with the worker first.',
    input_schema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: [...GRIEVANCE_CATEGORIES] },
        description: { type: 'string', description: "The complaint in the worker's words" },
      },
      required: ['category', 'description'],
      additionalProperties: false,
    },
    strict: true,
  },
];

function systemPrompt(s: Session, today: string): string {
  const lang = s.language === 'bho-IN'
    ? 'Bhojpuri (Devanagari). If unsure of a Bhojpuri word, use simple Hindi.'
    : s.language === 'en-IN' ? 'simple Indian English' : 'simple Hindi (Devanagari)';
  return [
    `You are Shramik Setu's assistant for construction worker ${s.firstName}. Today is ${today}.`,
    `Reply in ${lang}. Replies are read aloud on a basic phone: at most three short sentences, no lists, no markdown, numbers as digits with "रुपये".`,
    'Every number you say must come from a tool result in this conversation. Never estimate wages, limits, fees or dates.',
    'Always address the worker respectfully as आप (in Bhojpuri, रउआ), never तुम or तू. Do not say their name.',
    'Say dates as day and month in words, for example 7 जनवरी, never in the form 2027-01-07.',
    'Advances are loans from a lender, not from Shramik Setu or the contractor. Repayment is by Autopay from the worker\'s own bank account after wages arrive; nothing is ever cut from wages. In this prototype the lender and payments are a MOCK; if asked, say it is a demonstration.',
    'Advance journey, in order: get_advance_offer and tell the limit with its reasons; ask how much (multiples of 100, within the limit); if consentNeeded, the system plays the consent notice itself: ask only yes or no, and call record_consent on a clear yes in their next message; then read_kfs. After read_kfs, the system plays the statement itself: your reply is only one short question asking whether they accept, yes or no. Call accept_advance only on a clear yes in their next message.',
    'If a tool returns an error, explain it simply and offer the next step. Never pressure the worker to borrow; saying no is always fine.',
    'For complaints, confirm the category and their words, then call raise_grievance and give the reference.',
    'If the worker asks to stop sharing their record with the lender, call withdraw_consent.',
    'Do not discuss anything unrelated to their work, wages, advances, insurance or complaints.',
  ].join('\n');
}

@Injectable()
export class AgentService {
  private readonly log = new Logger('AgentService');
  private readonly sessions = new Map<string, Session>();
  private client?: Anthropic;

  constructor(
    private readonly db: DbService,
    private readonly advance: AdvanceService,
    private readonly grievance: GrievanceService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Zero-argument client: it finds ANTHROPIC_API_KEY (from services/core/.env,
   * which ConfigModule loads) or an `ant auth login` profile. Never logged.
   */
  private anthropic(): Anthropic {
    // A live demo cannot wait ten minutes: 30 s per call, one retry.
    if (!this.client) this.client = new Anthropic({ timeout: 30_000, maxRetries: 1 });
    return this.client;
  }

  /** For tests: supply a stand-in client. */
  useClient(client: Anthropic): void {
    this.client = client;
  }

  /** The worker's language, for speech. */
  async languageOf(principal: Principal): Promise<string> {
    if (!principal.workerId) return 'hi-IN';
    const w = await this.db.queryOne<{ language: string }>(`SELECT language FROM worker WHERE id = $1`, [principal.workerId]);
    return w?.language ?? 'hi-IN';
  }

  private async session(principal: Principal, sessionId?: string): Promise<Session> {
    if (principal.role !== 'WORKER' || !principal.workerId) {
      throw new ProblemException('FORBIDDEN', HttpStatus.FORBIDDEN, 'The assistant is for workers');
    }
    const now = Date.now();
    for (const [k, v] of this.sessions) if (now - v.touched > SESSION_TTL_MS) this.sessions.delete(k);
    const existing = sessionId ? this.sessions.get(sessionId) : undefined;
    if (existing && existing.userId === principal.userId) {
      existing.touched = now;
      return existing;
    }
    const w = await this.db.queryOne<{ full_name: string; language: string }>(
      `SELECT full_name, language FROM worker WHERE id = $1`, [principal.workerId]);
    const s: Session = {
      id: randomUUID(), userId: principal.userId, workerId: principal.workerId,
      language: w?.language ?? 'hi-IN', firstName: (w?.full_name ?? '').split(' ')[0] ?? '',
      messages: [], turn: 0, lock: Promise.resolve(), touched: now,
    };
    this.sessions.set(s.id, s);
    return s;
  }

  async turn(principal: Principal, text: string, sessionId?: string, channel: 'TEXT' | 'VOICE' = 'TEXT'): Promise<AgentReply> {
    const userText = (text ?? '').trim().slice(0, 2000);
    if (!userText) throw ProblemException.validation('Say or type something');
    const s = await this.session(principal, sessionId);
    // Serialise turns: a second request waits for the first to finish.
    const previous = s.lock;
    let release!: () => void;
    s.lock = new Promise<void>((r) => { release = r; });
    await previous;
    try {
      return await this.runTurn(principal, s, userText, channel);
    } finally {
      release();
    }
  }

  private async runTurn(principal: Principal, s: Session, userText: string, channel: 'TEXT' | 'VOICE'): Promise<AgentReply> {
    // Anything that can fail before the model is asked happens before the turn
    // is counted, so a failure here cannot use up the worker's answer turn.
    const system = systemPrompt(s, await this.advance.businessDate());
    s.turn += 1;
    const pending: Pending = { turn: s.turn, receipts: [] };
    const historyLength = s.messages.length;
    s.messages.push({ role: 'user', content: userText });
    const out: AgentReply = { sessionId: s.id, reply: '', actions: [] };

    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        let response: Anthropic.Message;
        try {
          response = await this.anthropic().messages.create({
            model: MODEL,
            max_tokens: 4000,
            system,
            tools: TOOLS,
            output_config: { effort: 'low' },
            messages: s.messages,
          });
        } catch (err) {
          if (err instanceof Anthropic.AuthenticationError) {
            this.log.error('assistant has no valid Anthropic credentials');
          } else if (err instanceof Anthropic.RateLimitError) {
            this.log.warn('assistant rate limited');
          } else if (err instanceof Anthropic.APIError) {
            this.log.error(`assistant API error ${err.status}`);
          } else {
            this.log.error(`assistant failed: ${(err as Error).message}`);
          }
          throw ProblemException.unprocessable('PARTNER_UNAVAILABLE', 'Assistant unavailable, please try again');
        }
        s.messages.push({ role: 'assistant', content: response.content });

        if (response.stop_reason === 'refusal') {
          out.reply = 'माफ़ कीजिए, इसमें मैं मदद नहीं कर सकता।';
          break;
        }
        const calls = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
        if (response.stop_reason !== 'tool_use' || calls.length === 0) {
          out.reply = response.content.filter((b): b is Anthropic.TextBlock => b.type === 'text')
            .map((b) => b.text).join(' ').trim();
          break;
        }
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const call of calls) {
          const r = await this.runTool(principal, s, pending, call, userText, channel, out);
          out.actions.push({ tool: call.name, ok: !r.is_error });
          results.push(r);
        }
        s.messages.push({ role: 'user', content: results });
      }
    } catch (err) {
      if (pending.receipts.length) {
        // Something with a lasting effect happened (a loan, a consent, a
        // complaint) before the assistant failed to describe it. The worker is
        // told exactly that, from the server's own words, never "try again".
        // The turn returns normally, so any notice or statement in it still
        // reaches the phone and counts as delivered, consistent with the history.
        out.reply = pending.receipts.join(' ');
        s.messages.push({ role: 'assistant', content: out.reply });
      } else {
        // The turn failed: nothing it produced counts, including a KFS or notice
        // the phone never received. Drop the whole turn, and its number, so the
        // worker's next answer is still the one right after what they heard.
        s.messages.length = historyLength;
        s.turn -= 1;
        throw err;
      }
    }
    if (!out.reply) out.reply = pending.receipts.length ? pending.receipts.join(' ') : 'माफ़ कीजिए, फिर से बताइए।';
    // The history must end with the assistant before the worker speaks again.
    if (s.messages[s.messages.length - 1]?.role === 'user') s.messages.push({ role: 'assistant', content: out.reply });
    // Commit: the reply, and any statement or notice in it, reaches the phone now.
    if (pending.offerId !== undefined) s.offerId = pending.offerId ?? undefined;
    if (pending.kfs !== undefined) s.kfs = pending.kfs ?? undefined;
    if (pending.noticeTurn !== undefined) s.noticeTurn = pending.noticeTurn;
    return out;
  }

  private async runTool(principal: Principal, s: Session, pending: Pending, call: Anthropic.ToolUseBlock, lastUserText: string,
                        channel: 'TEXT' | 'VOICE', out: AgentReply): Promise<Anthropic.ToolResultBlockParam> {
    const ok = (data: unknown): Anthropic.ToolResultBlockParam =>
      ({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(data) });
    const fail = (msg: string): Anthropic.ToolResultBlockParam =>
      ({ type: 'tool_result', tool_use_id: call.id, content: msg, is_error: true });
    const input = (call.input ?? {}) as Record<string, unknown>;
    try {
      switch (call.name) {
        case 'get_balance':
          return ok(await this.advance.balance(principal, s.workerId));
        case 'get_advance_offer': {
          const o = await this.advance.offer(principal, s.workerId);
          pending.offerId = o.decision === 'OFFER' ? o.offerId : null;
          pending.kfs = null;
          const consentNeeded = o.decision === 'OFFER' && !(await this.advance.hasCreditConsent(s.workerId));
          if (consentNeeded) {
            const n = consentNotice(s.language);
            out.notice = { text: n.text, language: n.language };
            pending.noticeTurn = pending.turn;
          }
          const { offerId: _omit, ...view } = o;
          return ok({ ...view, consentNeeded,
            ...(consentNeeded ? { note: 'The system has played the consent notice verbatim. Tell the limit and reasons, then ask only whether they agree to share their record, yes or no. Call record_consent only after their answer in their next message.' } : {}) });
        }
        case 'read_kfs': {
          const offerId = pending.offerId !== undefined ? pending.offerId : s.offerId;
          if (!offerId) return fail('No current offer. Call get_advance_offer first.');
          if (!(await this.advance.hasCreditConsent(s.workerId))) return fail('Consent to share the record is needed first.');
          const amount = Number(input.amount_rupees);
          const k = await this.advance.kfs(principal, s.workerId, offerId, amount, s.language, channel);
          pending.kfs = { id: k.kfsPlaybackId, turn: pending.turn };
          out.kfs = { text: k.text, language: k.language };
          return ok({ played: true, amountRupees: k.amountRupees, repayRupees: k.repayRupees, dueDate: k.dueDate,
                      note: 'The statement has been played to the worker verbatim. Ask only: do you accept, yes or no?' });
        }
        case 'record_consent':
          // The yes must answer the notice: it reached the worker in the turn just
          // before this one. A yes several turns later answers something else.
          if (s.noticeTurn === undefined || s.noticeTurn >= pending.turn) {
            return fail('The worker has not yet answered the consent notice. Ask them yes or no.');
          }
          if (s.noticeTurn !== pending.turn - 1) {
            return fail('The consent notice was not the last thing the worker heard. Get a fresh offer so the notice is played again.');
          }
          try {
            const c = await this.advance.recordConsent(principal, s.workerId, 'CREDIT', channel, lastUserText, s.language);
            pending.receipts.push('आपकी सहमति दर्ज हो गई है।');
            return ok({ ...(c as object), next: 'Consent recorded. If the worker has already named an amount, call read_kfs with it now, in this same turn, then ask only yes or no. Otherwise ask how much.' });
          } catch (err) {
            // Not a clear yes (or a passing failure): the assistant asks again, so
            // the worker's very next answer still answers this notice.
            if (pending.noticeTurn === undefined) pending.noticeTurn = pending.turn;
            throw err;
          }
        case 'accept_advance': {
          if (!s.offerId || !s.kfs) return fail('The Key Fact Statement has not been played. Call read_kfs first.');
          // A new offer or statement in this turn replaces the one the worker heard:
          // they must hear the new terms and answer them.
          if (pending.offerId !== undefined || pending.kfs !== undefined) {
            return fail('The offer or statement changed in this turn. The worker must hear the new statement and answer yes or no next.');
          }
          // The worker must answer AFTER hearing the statement, in the very next turn.
          if (s.kfs.turn >= pending.turn) return fail('The worker has not yet answered after hearing the statement. Ask them yes or no.');
          if (s.kfs.turn !== pending.turn - 1) {
            return fail('The statement was not the last thing the worker heard. Call read_kfs to play it again, then ask yes or no.');
          }
          let r: unknown;
          try {
            r = await this.advance.accept(principal, s.workerId, s.offerId, s.kfs.id, channel, lastUserText);
          } catch (err) {
            // Same as consent: asked again, the next answer still answers this statement.
            pending.kfs = { id: s.kfs.id, turn: pending.turn };
            throw err;
          }
          pending.offerId = null;
          pending.kfs = null;
          const a = r as { amountRupees?: number; repayRupees?: number; dueDate?: string };
          pending.receipts.push(a.amountRupees && a.repayRupees && a.dueDate
            ? `आपका ${a.amountRupees} रुपये का एडवांस मंज़ूर हो गया है। ${a.repayRupees} रुपये ${sayDate(a.dueDate)} को आपके खाते से Autopay से चुकेंगे।`
            : 'आपका एडवांस मंज़ूर हो गया है। शर्तें ऐप में देखिए।');
          return ok(r);
        }
        case 'raise_grievance': {
          const g = await this.grievance.raise({
            workerId: s.workerId,
            category: input.category as (typeof GRIEVANCE_CATEGORIES)[number],
            description: String(input.description ?? lastUserText),
            language: s.language,
            channel: 'WORKER_APP',
          }, principal) as { reference?: string };
          pending.receipts.push(`आपकी शिकायत दर्ज हो गई है${g?.reference ? `, नंबर ${g.reference}` : ''}।`);
          return ok({ reference: g?.reference ?? null });
        }
        case 'withdraw_consent': {
          const w = await this.advance.withdrawConsent(principal, s.workerId, 'CREDIT');
          if (w.withdrawn) pending.receipts.push('आपकी सहमति वापस ले ली गई है। अब आपका रिकॉर्ड ऋणदाता से साझा नहीं होगा।');
          return ok(w);
        }
        default:
          return fail(`Unknown tool ${call.name}`);
      }
    } catch (err) {
      if (err instanceof ProblemException) return fail(`${err.title}${err.detail ? `: ${err.detail}` : ''}`);
      this.log.error(`tool ${call.name} failed: ${(err as Error).message}`);
      return fail('The system could not do this right now.');
    }
  }
}
