/**
 * The agent's safety gates, with a scripted stand-in for Claude.
 *
 * What matters is not what the model says but what the server lets it do:
 * accept only after the KFS was played in an EARLIER turn, the worker's own
 * words as evidence, the KFS text never coming from the model.
 */
import type Anthropic from '@anthropic-ai/sdk';
import { AgentService } from '../src/agent/agent.service';
import { isClearYes } from '../src/advance/advance.service';
import type { Principal } from '../src/auth/token.service';

const worker: Principal = { userId: 'u1', role: 'WORKER', organisationId: null, workerId: 'w1' };

function toolUse(name: string, input: Record<string, unknown> = {}): Anthropic.Message {
  return {
    id: `m-${name}`, type: 'message', role: 'assistant', model: 'stub',
    content: [{ type: 'tool_use', id: `t-${name}-${Math.random()}`, name, input } as Anthropic.ToolUseBlock],
    stop_reason: 'tool_use', stop_sequence: null, usage: {} as Anthropic.Usage,
  } as Anthropic.Message;
}
function say(text: string): Anthropic.Message {
  return {
    id: 'm-text', type: 'message', role: 'assistant', model: 'stub',
    content: [{ type: 'text', text, citations: null } as Anthropic.TextBlock],
    stop_reason: 'end_turn', stop_sequence: null, usage: {} as Anthropic.Usage,
  } as Anthropic.Message;
}

function harness(script: (Anthropic.Message | Error)[], opts: { consent?: boolean } = {}) {
  const sent: Anthropic.MessageCreateParams[] = [];
  const client = {
    messages: {
      create: jest.fn(async (p: Anthropic.MessageCreateParams) => {
        sent.push(JSON.parse(JSON.stringify(p)));
        const next = script.shift();
        if (!next) throw new Error('script exhausted');
        if (next instanceof Error) throw next;
        return next;
      }),
    },
  } as unknown as Anthropic;
  const db = { queryOne: jest.fn(async (sql: string) =>
    sql.includes('FROM worker') ? { full_name: 'Shyam Ram', language: 'hi-IN' } : { '?column?': 1 }) };
  const advance = {
    asOf: () => '2026-12-16',
    businessDate: async () => '2026-12-16',
    hasCreditConsent: jest.fn(async () => opts.consent ?? true),
    balance: jest.fn(async () => ({ earnedRupees: 12470 })),
    offer: jest.fn(async () => ({ offerId: 'o1', decision: 'OFFER', limitRupees: 4700, reasons: [] })),
    kfs: jest.fn(async () => ({ kfsPlaybackId: 'k1', text: 'FIXED KFS TEXT', language: 'hi', amountRupees: 2000, repayRupees: 2020, dueDate: '2027-01-07' })),
    recordConsent: jest.fn(async () => ({ consentId: 'c1' })),
    accept: jest.fn(async () => ({ advanceId: 'a1', status: 'DISBURSED', amountRupees: 2000, repayRupees: 2020, dueDate: '2027-01-07' })),
    withdrawConsent: jest.fn(async () => ({ withdrawn: true })),
  };
  const grievance = { raise: jest.fn(async () => ({ reference: 'GRV-1' })) };
  const config = { get: () => undefined };
  const svc = new AgentService(db as never, advance as never, grievance as never, config as never);
  svc.useClient(client);
  return { svc, sent, advance };
}

describe('clear yes', () => {
  it.each(['हाँ', 'हाँ जी', 'Yes', 'हाँ, मंज़ूर है', 'yes I accept'])('accepts %s', (w) => expect(isClearYes(w)).toBe(true));
  it.each(['हाँ?', 'yes?', 'I do not agree', 'yes, but wait', 'okay, explain the fee first', 'जी, अभी रुकिए', 'नहीं', 'no', '', 'हाँ नहीं',
    'pehle fee batao'])('refuses %s', (w) => expect(isClearYes(w)).toBe(false));
});

describe('conversational agent gates', () => {
  it('plays the fixed KFS itself and refuses acceptance in the same turn', async () => {
    const { svc, advance, sent } = harness([
      toolUse('get_advance_offer'), toolUse('read_kfs', { amount_rupees: 2000 }), toolUse('accept_advance'),
      say('क्या आप स्वीकार करते हैं?'),
    ]);
    const r = await svc.turn(worker, '2000 रुपये चाहिए');
    expect(r.kfs?.text).toBe('FIXED KFS TEXT');
    expect(advance.accept).not.toHaveBeenCalled();
    const last = sent[sent.length - 1]!.messages.at(-1)!;
    expect(JSON.stringify(last)).toContain('"is_error":true');
    expect(r.actions).toEqual([
      { tool: 'get_advance_offer', ok: true }, { tool: 'read_kfs', ok: true }, { tool: 'accept_advance', ok: false },
    ]);
  });

  it("accepts on the next turn with the worker's own words as evidence", async () => {
    const { svc, advance } = harness([
      toolUse('get_advance_offer'), toolUse('read_kfs', { amount_rupees: 2000 }), say('स्वीकार है?'),
      toolUse('accept_advance'), say('हो गया।'),
    ]);
    const first = await svc.turn(worker, '2000 चाहिए');
    const second = await svc.turn(worker, 'हाँ, मंज़ूर है', first.sessionId);
    expect(advance.accept).toHaveBeenCalledWith(worker, 'w1', 'o1', 'k1', 'TEXT', 'हाँ, मंज़ूर है');
    expect(second.reply).toBe('हो गया।');
  });

  it('will not accept a yes given two turns after the statement', async () => {
    const { svc, advance } = harness([
      toolUse('get_advance_offer'), toolUse('read_kfs', { amount_rupees: 2000 }), say('स्वीकार है?'),
      say('कोई बात नहीं।'),
      toolUse('accept_advance'), say('पहले शर्तें फिर सुनिए।'),
    ]);
    const first = await svc.turn(worker, '2000 चाहिए');
    await svc.turn(worker, 'रुकिए, सोचता हूँ', first.sessionId);
    const third = await svc.turn(worker, 'हाँ', first.sessionId);
    expect(advance.accept).not.toHaveBeenCalled();
    expect(third.actions).toEqual([{ tool: 'accept_advance', ok: false }]);
  });

  it('will not accept old terms in a turn that made a new offer or statement', async () => {
    const { svc, advance } = harness([
      toolUse('get_advance_offer'), toolUse('read_kfs', { amount_rupees: 2000 }), say('स्वीकार है?'),
      toolUse('read_kfs', { amount_rupees: 1000 }), toolUse('accept_advance'), say('नई शर्तें सुनिए।'),
    ]);
    const first = await svc.turn(worker, '2000 चाहिए');
    const second = await svc.turn(worker, 'हाँ, पर 1000 कर दो', first.sessionId);
    expect(advance.accept).not.toHaveBeenCalled();
    expect(second.actions).toEqual([{ tool: 'read_kfs', ok: true }, { tool: 'accept_advance', ok: false }]);
  });

  it('tells the worker a loan went through even when the assistant fails to describe it', async () => {
    const { svc, advance } = harness([
      toolUse('get_advance_offer'), toolUse('read_kfs', { amount_rupees: 2000 }), say('स्वीकार है?'),
      toolUse('accept_advance'), new Error('network'),
    ]);
    const first = await svc.turn(worker, '2000 चाहिए');
    const second = await svc.turn(worker, 'हाँ', first.sessionId);
    expect(advance.accept).toHaveBeenCalledTimes(1);
    expect(second.reply).toContain('2000 रुपये का एडवांस मंज़ूर');
    expect(second.reply).toContain('7 जनवरी');
    expect(second.kfs).toBeUndefined();
  });

  it('a failed turn with no lasting effect does not use up the answer turn', async () => {
    const { svc, advance } = harness([
      toolUse('get_advance_offer'), toolUse('read_kfs', { amount_rupees: 2000 }), say('स्वीकार है?'),
      new Error('network'),
      toolUse('accept_advance'), say('हो गया।'),
    ]);
    const first = await svc.turn(worker, '2000 चाहिए');
    await expect(svc.turn(worker, 'हाँ', first.sessionId)).rejects.toBeTruthy();
    await svc.turn(worker, 'हाँ', first.sessionId);
    expect(advance.accept).toHaveBeenCalledTimes(1);
  });

  it('withdraws consent when the worker asks', async () => {
    const { svc, advance } = harness([toolUse('withdraw_consent'), say('ठीक है।')]);
    const r = await svc.turn(worker, 'मेरा रिकॉर्ड साझा मत करो');
    expect(advance.withdrawConsent).toHaveBeenCalledWith(worker, 'w1', 'CREDIT');
    expect(r.actions).toEqual([{ tool: 'withdraw_consent', ok: true }]);
  });

  it('an unclear answer is asked again, and the clear yes after it counts', async () => {
    const { svc, advance } = harness([
      toolUse('get_advance_offer'), toolUse('read_kfs', { amount_rupees: 2000 }), say('स्वीकार है?'),
      toolUse('accept_advance'), say('हाँ या ना बोलिए।'),
      toolUse('accept_advance'), say('हो गया।'),
    ]);
    advance.accept.mockRejectedValueOnce(new Error('not a clear yes'));
    const first = await svc.turn(worker, '2000 चाहिए');
    await svc.turn(worker, 'हम्म हाँ?', first.sessionId);
    const third = await svc.turn(worker, 'हाँ', first.sessionId);
    expect(advance.accept).toHaveBeenCalledTimes(2);
    expect(third.reply).toBe('हो गया।');
  });

  it('says the receipt when the assistant runs out of steps after a loan', async () => {
    const loop = Array.from({ length: 5 }, () => toolUse('get_balance'));
    const { svc, advance } = harness([
      toolUse('get_advance_offer'), toolUse('read_kfs', { amount_rupees: 2000 }), say('स्वीकार है?'),
      toolUse('accept_advance'), ...loop,
      say('ठीक।'),
    ]);
    const first = await svc.turn(worker, '2000 चाहिए');
    const second = await svc.turn(worker, 'हाँ', first.sessionId);
    expect(advance.accept).toHaveBeenCalledTimes(1);
    expect(second.reply).toContain('एडवांस मंज़ूर');
    const third = await svc.turn(worker, 'धन्यवाद', first.sessionId);
    expect(third.reply).toBe('ठीक।');
  });

  it('will not accept without a KFS at all', async () => {
    const { svc, advance } = harness([toolUse('accept_advance'), say('पहले शर्तें सुनिए।')]);
    await svc.turn(worker, 'हाँ');
    expect(advance.accept).not.toHaveBeenCalled();
  });

  it('is only for workers', async () => {
    const { svc } = harness([]);
    await expect(svc.turn({ ...worker, role: 'PLATFORM_ADMIN', workerId: null }, 'hi')).rejects.toThrow();
  });

  it('never sends a session to someone else', async () => {
    const { svc } = harness([say('नमस्ते'), say('नमस्ते')]);
    const a = await svc.turn(worker, 'नमस्ते');
    const b = await svc.turn({ ...worker, userId: 'u2', workerId: 'w2' }, 'नमस्ते', a.sessionId);
    expect(b.sessionId).not.toBe(a.sessionId);
  });

  it('forgets a KFS whose turn failed, so a later yes cannot accept it', async () => {
    const { svc, advance } = harness([
      toolUse('get_advance_offer'), toolUse('read_kfs', { amount_rupees: 2000 }), new Error('network'),
      toolUse('accept_advance'), say('पहले शर्तें सुनिए।'),
    ]);
    await expect(svc.turn(worker, '2000 चाहिए')).rejects.toThrow();
    const r = await svc.turn(worker, 'हाँ');
    expect(advance.accept).not.toHaveBeenCalled();
    expect(r.actions).toEqual([{ tool: 'accept_advance', ok: false }]);
  });

  it('plays the consent notice itself and records consent only on the next turn', async () => {
    const { svc, advance } = harness([
      toolUse('get_advance_offer'), toolUse('record_consent', { purpose: 'CREDIT' }), say('क्या आप सहमत हैं?'),
      toolUse('record_consent', { purpose: 'CREDIT' }), say('धन्यवाद।'),
    ], { consent: false });
    const first = await svc.turn(worker, 'एडवांस चाहिए');
    expect(first.notice?.text).toContain('सहमत');
    expect(advance.recordConsent).not.toHaveBeenCalled();
    await svc.turn(worker, 'हाँ', first.sessionId);
    expect(advance.recordConsent).toHaveBeenCalledWith(worker, 'w1', 'CREDIT', 'TEXT', 'हाँ', 'hi-IN');
  });
});
