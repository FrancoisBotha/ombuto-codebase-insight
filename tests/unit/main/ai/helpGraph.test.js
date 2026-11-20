// HELP-008 (FR-146, FR-147): the help chatbot graph — loadHelp → buildContext
// → guard → generate → validate (→ one retry) — run with a fake provider:
// the grounded prompt, source markers, the one retry, cancel, and the guarded
// (remote) path that writes guard_log with request kind 'help'.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  runHelp,
  HELP_NODES,
  HELP_NODE_STEPS,
  HELP_REQUEST_KIND,
  CANNOT_ANSWER,
  parseSources,
} from '../../../../src/main/ai/helpGraph.js';
import { isCodeQuestion, handoffFor } from '../../../../src/main/ai/helpCodeQuestion.js';
import { createGuardedSend, REQUEST_KINDS } from '../../../../src/main/ai/guard/guardedSend.js';
import { fakeProvider, GOOD_HELP_ANSWER } from './helpFakeProvider.js';
import { metricsForScreen, allMetrics } from '../../../../src/shared/help/glossary.js';
import { makeTempDb } from '../queries/seedInsightDb.js';
import { remoteSetup, guardLogRows } from './guard/guardedSendHarness.js';

const ROOT = path.resolve(import.meta.dirname, '../../../..');

const SCREEN_DATA = 'Hotspots (Churn × Complexity, all history): 1. src/billing/invoice.js — churn 42, complexity 31, owner Ana.';
const GOOD = GOOD_HELP_ANSWER;

const promptOf = (call) => call.messages.map((m) => m.content).join('\n');

describe('ai/helpGraph', () => {
  const base = (extra = {}) => ({
    screen: 'hotspots',
    question: 'Why is the top file first?',
    descriptor: { screen: 'hotspots', selection: null, tab: null, filters: {} },
    getScreenContext: () => ({ screen: 'hotspots', text: SCREEN_DATA, facts: {}, truncated: false }),
    ...extra,
  });

  it('declares the fixed nodes in order and request kind help', () => {
    expect(HELP_NODES).toEqual(['loadHelp', 'buildContext', 'guard', 'generate', 'validate']);
    expect(HELP_REQUEST_KIND).toBe('help');
    expect(REQUEST_KINDS).toContain('help');
    for (const n of HELP_NODES) expect(typeof HELP_NODE_STEPS[n]).toBe('string');
  });

  it('runs loadHelp → buildContext → guard → generate → validate with the active provider and streams tokens', async () => {
    const provider = fakeProvider([GOOD]);
    const requested = [];
    const events = [];
    const out = await runHelp({ ...base(), getProvider: (kind) => (requested.push(kind), provider), onEvent: (e) => events.push(e) });

    expect(out.status).toBe('done');
    expect(requested).toEqual(['help']);
    expect(events.filter((e) => e.type === 'node').map((e) => e.node)).toEqual(HELP_NODES);
    expect(events.filter((e) => e.type === 'token').map((e) => e.token).join('')).toBe(GOOD);
    expect(provider.calls).toHaveLength(1);
    expect(out.attempts).toBe(1);
    expect(out.provider).toBe('embedded');
    expect(out.model).toBe('qwen-3b');
    expect(out.guarded).toBe(false);
    expect(out.guardLogId).toBeNull();
  });

  it('prompts with only the screen help, the screen glossary entries and the screen context, told to answer only from them', async () => {
    const provider = fakeProvider([GOOD]);
    await runHelp({ ...base(), getProvider: () => provider });
    const prompt = promptOf(provider.calls[0]);

    // the screen's help (a sentence from hotspots.md)
    expect(prompt).toContain('Hotspots shows where risk concentrates in the open repository.');
    // the glossary entries for the screen, and no others
    for (const m of metricsForScreen('hotspots')) expect(prompt).toContain(`[glossary:${m.id}]`);
    const others = allMetrics().filter((m) => !m.screens.includes('hotspots'));
    for (const m of others) expect(prompt).not.toContain(`[glossary:${m.id}]`);
    // the screen context
    expect(prompt).toContain(SCREEN_DATA);
    // another screen's help is not there
    const overview = fs.readFileSync(path.join(ROOT, 'src/shared/help/screens/overview.md'), 'utf8').split('\n').find((l) => l.length > 60);
    expect(prompt).not.toContain(overview);
    // the grounding rule
    const system = provider.calls[0].messages[0];
    expect(system.role).toBe('system');
    expect(system.content).toMatch(/only/i);
    expect(system.content).toContain(CANNOT_ANSWER);
    // the question is last
    expect(provider.calls[0].messages.at(-1)).toEqual({ role: 'user', content: 'Why is the top file first?' });
  });

  it('includes earlier turns of the session history for the screen', async () => {
    const provider = fakeProvider([GOOD]);
    const history = [{ question: 'What is churn?', answer: 'Commits touching the file [glossary:churn].' }];
    await runHelp({ ...base(), history, getProvider: () => provider });
    const msgs = provider.calls[0].messages;
    expect(msgs.slice(1, 3)).toEqual([
      { role: 'user', content: 'What is churn?' },
      { role: 'assistant', content: 'Commits touching the file [glossary:churn].' },
    ]);
  });

  it('answers carry the sources they used: help, glossary:<id>, screen data', async () => {
    const reply = 'Read the treemap by area [help]. Churn × complexity ranks it [glossary:churn_x_complexity] and it has churn 42 [screen data]. [glossary:not_a_metric]';
    const out = await runHelp({ ...base(), getProvider: () => fakeProvider([reply]) });
    expect(out.status).toBe('done');
    expect(out.sources).toEqual(['help', 'glossary:churn_x_complexity', 'screen data']);
    expect(out.sourceLabels).toEqual(["this screen's help", 'glossary: Churn × Complexity (hotspot score)', 'screen data']);
    expect(out.unverified).toBe(false);
    expect(out.answer).not.toMatch(/\[(help|screen data|glossary:)/);
  });

  it('validate rejects an answer with no source marker and retries exactly once', async () => {
    const provider = fakeProvider(['It is first because it changes a lot.', GOOD]);
    const events = [];
    const out = await runHelp({ ...base(), getProvider: () => provider, onEvent: (e) => events.push(e) });
    expect(out.status).toBe('done');
    expect(out.attempts).toBe(2);
    expect(provider.calls).toHaveLength(2);
    expect(events.some((e) => e.type === 'retry' && e.attempt === 2)).toBe(true);
    expect(promptOf(provider.calls[1])).toMatch(/no source marker/i);
    expect(out.sources).toEqual(['screen data', 'glossary:churn_x_complexity']);
  });

  it('after the one retry, returns the answer as unverified with no sources', async () => {
    const provider = fakeProvider(['No markers here.', 'Still no markers.', GOOD]);
    const out = await runHelp({ ...base(), getProvider: () => provider });
    expect(provider.calls).toHaveLength(2);
    expect(out.status).toBe('done');
    expect(out.unverified).toBe(true);
    expect(out.sources).toEqual([]);
  });

  it('accepts "cannot answer" without a marker, and does not retry', async () => {
    const provider = fakeProvider([CANNOT_ANSWER]);
    const out = await runHelp({ ...base(), getProvider: () => provider });
    expect(provider.calls).toHaveLength(1);
    expect(out.answered).toBe(false);
    expect(out.unverified).toBe(false);
    expect(out.sources).toEqual([]);
  });

  it('screen data is not a valid source when the screen has no context', async () => {
    const provider = fakeProvider(['Churn 42 [screen data].', 'From the help [help].']);
    const out = await runHelp({ ...base(), getScreenContext: () => ({ text: '' }), getProvider: () => provider });
    expect(provider.calls).toHaveLength(2);
    expect(promptOf(provider.calls[0])).not.toContain('Source [screen data]');
    expect(out.sources).toEqual(['help']);
  });

  it('cancel stops generation within 1 s', async () => {
    const controller = new AbortController();
    const provider = fakeProvider([GOOD], { slow: true });
    let firstToken;
    const tokenSeen = new Promise((r) => (firstToken = r));
    const running = runHelp({ ...base(), getProvider: () => provider, signal: controller.signal, onEvent: (e) => e.type === 'token' && firstToken() });
    await tokenSeen;
    const t0 = Date.now();
    controller.abort();
    const out = await running;
    expect(out.status).toBe('cancelled');
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it('refuses a remote provider that does not go through the guard, before any request', async () => {
    const provider = fakeProvider([GOOD], { provider: 'openrouter', remote: true });
    const out = await runHelp({ ...base(), getProvider: () => provider });
    expect(out.status).toBe('error');
    expect(out.error.code).toBe('guard_required');
    expect(provider.calls).toHaveLength(0);
  });

  it('fails cleanly with no provider', async () => {
    const out = await runHelp({ ...base(), getProvider: () => null });
    expect(out.status).toBe('error');
    expect(out.error.code).toBe('no-provider');
  });

  it('rejects an unknown screen', async () => {
    await expect(runHelp({ ...base(), screen: 'nowhere', getProvider: () => fakeProvider() })).rejects.toThrow(TypeError);
  });

  describe('remote providers, through guardedSend', () => {
    let t;
    beforeEach(() => (t = makeTempDb()));
    afterEach(() => t.cleanup());

    it('sends the screen context through the guard and logs request kind help', async () => {
      const env = remoteSetup({ provider: 'openrouter', reply: GOOD });
      const guarded = createGuardedSend({ providerSettings: env.providerSettings, keyStore: env.keyStore, guardSettings: env.guardSettings, fetch: env.fetch, now: () => 1_800_000_000 });
      const out = await runHelp({ ...base(), getProvider: (requestKind) => guarded.providerFor({ db: t.db, requestKind }) });

      expect(out.status).toBe('done');
      expect(out.guarded).toBe(true);
      const rows = guardLogRows(t.db);
      expect(rows).toHaveLength(1);
      expect(rows[0].request_kind).toBe('help');
      expect(rows[0].action).toBe('sent');
      expect(out.guardLogId).toBe(rows[0].id);
      expect(env.requests).toHaveLength(1);
      expect(JSON.stringify(env.requests[0])).toContain('src/billing/invoice.js');
    });
  });
});

describe('ai/helpCodeQuestion (a fixed rule, not the model)', () => {
  it.each([
    'Where is calculateTotal defined?',
    'How does the code in src/billing/invoice.js work?',
    'What does the parseInvoice() function do?',
    'Show me the code that sends invoices',
    'Which function calls sendEmail?',
    'How is authentication implemented?',
    'Can you refactor this file?',
  ])('classifies %j as a code question', (q) => {
    expect(isCodeQuestion(q)).toBe(true);
  });

  it.each([
    'Why is the top file first?',
    'What does bus factor mean?',
    'How is the health score computed?',
    'What should I do about src/billing/invoice.js?',
    'Why is the complexity of this function high?',
    'What does the red colour mean?',
  ])('does not classify %j as a code question', (q) => {
    expect(isCodeQuestion(q)).toBe(false);
  });

  it('builds a handoff with a prefilled Ask the Codebase question', () => {
    expect(handoffFor('  Where is calculateTotal defined? ')).toEqual({
      target: 'ask',
      question: 'Where is calculateTotal defined?',
      message: expect.stringMatching(/Ask the Codebase/),
    });
  });

  it('parseSources keeps only markers from the material, in first-use order', () => {
    const valid = { help: true, screenData: true, glossaryIds: new Set(['churn']) };
    expect(parseSources('[screen data] a [glossary:churn] b [help] [glossary:nope] [screen data]', valid)).toEqual(['screen data', 'glossary:churn', 'help']);
  });
});

describe('Schema.ddl (HELP-008)', () => {
  it('documents help as a guard_log.request_kind', () => {
    const ddl = fs.readFileSync(path.join(ROOT, 'docs', 'Data Model', 'Schema.ddl'), 'utf8');
    const line = ddl.split('\n').find((l) => /^\s+request_kind\s/.test(l));
    expect(line).toMatch(/--.*\bhelp\b/);
  });
});
