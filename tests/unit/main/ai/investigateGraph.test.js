// The Investigate graph (epic 36 TOOLS-007, FR-202, NFR-069, NFR-070): the
// model calls registry tools in a bounded loop (8 calls, 2 minutes, a
// tool-output budget), remote tool results pass the guard node, the answer's
// step and line citations are validated, and the steps are stored in
// ai_tool_call on the AI writer, never on the tools' read-only connection.
//
// The tools run for real on the fixture insight.db (tools/toolsFixture.js)
// through openToolsDb. The answer is written to a copy of that database (the
// "AI writer"), so the original file can be hashed to prove the tool loop
// never changes it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { runInvestigate, INVESTIGATE_LIMITS } from '../../../../src/main/ai/investigateGraph.js';
import { listToolCalls, getAnswer } from '../../../../src/main/ai/answerStore.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { createGuardedSend, REQUEST_KINDS } from '../../../../src/main/ai/guard/guardedSend.js';
import { getPrompt, composePrompt } from '../../../../src/main/ai/prompts/promptRegistry.js';
import { INVESTIGATE_CANNOT_ANSWER, WITHHELD_BY_GUARD } from '../../../../src/main/ai/prompts/promptFormat.js';
import { openToolsDb } from '../../../../src/main/ai/tools/toolsDb.js';
import { insightDbPath, repoId } from '../../../../src/shared/db/insightDb.js';
import { buildToolsFixture, COMMIT_A } from './tools/toolsFixture.js';
import { remoteSetup, guardLogRows, replyFor } from './guard/guardedSendHarness.js';
import { sse } from './providers/remote/stubFetch.js';

/**
 * A fake tool-calling provider. `script(i, request)` (or script[i]) gives
 * turn i: { text?, toolCalls? }. Every request is recorded.
 */
function fakeToolProvider(script, { onGenerate } = {}) {
  const requests = [];
  let i = 0;
  return {
    requests,
    describe: () => ({ provider: 'ollama', model: 'fake-tools', badge: 'Local · Ollama' }),
    supportsTools: async () => ({ supported: true, reason: null }),
    generate({ messages, tools }) {
      requests.push({ messages: structuredClone(messages), tools: structuredClone(tools) });
      const turn = typeof script === 'function' ? script(i, { messages, tools }) : script[Math.min(i, script.length - 1)];
      i += 1;
      onGenerate?.(i);
      return createGenerationStream(async (push) => {
        if (turn.text) push(turn.text);
        return { text: turn.text ?? '', provider: 'ollama', model: 'fake-tools', toolCalls: turn.toolCalls ?? [] };
      });
    },
  };
}

const call = (id, name, args = {}) => ({ id, name, arguments: args });
const sha256File = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const lastMessage = (req) => req.messages[req.messages.length - 1];

describe('Investigate graph', () => {
  let fx;
  let dbFile;
  let copyDir;

  beforeAll(async () => {
    fx = await buildToolsFixture();
    dbFile = insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath });
    copyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-aiwriter-'));
  });
  afterAll(() => {
    fx.cleanup();
    fs.rmSync(copyDir, { recursive: true, force: true });
  });

  /** A fresh AI writer (a copy of the fixture database) and the tools' read-only connection on the original. */
  function connections() {
    const copy = path.join(copyDir, `insight-${crypto.randomUUID()}.db`);
    fs.copyFileSync(dbFile, copy);
    const writer = new Database(copy);
    writer.pragma('foreign_keys = ON');
    const tools = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    // The fixture seeds guard_log rows of its own; tests look at the rows a run adds.
    const seeded = writer.prepare('SELECT coalesce(max(id), 0) AS id FROM guard_log').get().id;
    return {
      writer,
      tools,
      newGuardRows: () => guardLogRows(writer).filter((g) => g.id > seeded),
      close() {
        writer.close();
        tools.close();
      },
    };
  }

  const THREE_STEPS = [
    { toolCalls: [call('c1', 'list_chokepoints')] },
    { toolCalls: [call('c2', 'get_file_insights', { path: 'src/b.js' })] },
    { toolCalls: [call('c3', 'read_file', { path: 'src/b.js', start_line: 1, end_line: 3 })] },
    { text: 'src/b.js is a chokepoint for both production entry points [step:1]. Its first lines are [src/b.js:1-3]. It is well tested [step:7].' },
  ];

  it('stores and cites a 3-step investigation', async () => {
    const c = connections();
    try {
      const provider = fakeToolProvider(THREE_STEPS);
      const events = [];
      const r = await runInvestigate({
        db: c.writer,
        provider,
        question: 'Which files are chokepoints?',
        commitSha: COMMIT_A,
        toolsCtx: { db: c.tools },
        tokenBudget: 3000,
        onEvent: (e) => events.push(e),
      });
      expect(r.status).toBe('done');
      expect(r.mode).toBe('investigate');
      expect(r.steps.map((s) => [s.seq, s.tool, s.status])).toEqual([
        [1, 'list_chokepoints', 'ok'],
        [2, 'get_file_insights', 'ok'],
        [3, 'read_file', 'ok'],
      ]);
      expect(r.steps[0].label).toMatch(/^Step 1 · list_chokepoints · \d+ rows?$/);
      expect(events.filter((e) => e.type === 'step').map((e) => e.step.seq)).toEqual([1, 2, 3]);
      expect(r.bound).toBeNull();

      // Line citations: validated as in Ask.
      expect(r.citations).toHaveLength(1);
      expect(r.citations[0]).toMatchObject({ path: 'src/b.js', startLine: 1, endLine: 3, isValid: true });
      // Step citations: step 1 exists and has src/b.js; step 7 does not exist.
      expect(r.stepCitations.map((s) => [s.seq, s.isValid])).toEqual([
        [1, true],
        [7, false],
      ]);
      expect(r.stepCitations[0].paths).toEqual(['src/b.js']);
      expect(r.claims.map((x) => x.verified)).toEqual([true, true, false]);
      expect(r.claims[2].text).toContain('well tested');
      expect(r.unverified).toBe(false);

      // Stored on the AI writer.
      const stored = getAnswer(c.writer, r.answerId);
      expect(stored.mode).toBe('investigate');
      expect(stored.answerMd).toBe(THREE_STEPS[3].text);
      expect(stored.citations).toEqual([expect.objectContaining({ path: 'src/b.js', startLine: 1, endLine: 3, isValid: true })]);
      const steps = listToolCalls(c.writer, r.answerId);
      expect(steps.map((s) => [s.seq, s.tool, s.status, s.guardDecision])).toEqual([
        [1, 'list_chokepoints', 'ok', null],
        [2, 'get_file_insights', 'ok', null],
        [3, 'read_file', 'ok', null],
      ]);
      expect(steps[1].args).toEqual({ path: 'src/b.js' });
      expect(steps[2].rows).toBe(3);
      expect(steps[2].result.rows.map((row) => row.line)).toEqual([1, 2, 3]);
      expect(steps.every((s) => Number.isInteger(s.durationMs) && Number.isInteger(s.createdAt))).toBe(true);
      // A local provider skips the guard: no guard_log rows.
      expect(c.newGuardRows()).toEqual([]);

      // The model saw each result as a tool message with its step number.
      expect(provider.requests).toHaveLength(4);
      const second = provider.requests[1].messages;
      expect(second[second.length - 2]).toMatchObject({ role: 'assistant', toolCalls: [THREE_STEPS[0].toolCalls[0]] });
      expect(second[second.length - 1]).toMatchObject({ role: 'tool', toolCallId: 'c1', name: 'list_chokepoints' });
      expect(second[second.length - 1].content).toContain('Step 1: list_chokepoints returned');
      expect(second[second.length - 1].content).toContain('[step:1]');
      expect(second[second.length - 1].content).toContain('src/b.js');
    } finally {
      c.close();
    }
  });

  it('offers the registry tools of the enabled scopes, with the investigate.system prompt', async () => {
    const c = connections();
    try {
      const provider = fakeToolProvider([{ text: INVESTIGATE_CANNOT_ANSWER }]);
      const r = await runInvestigate({ db: c.writer, provider, question: 'Q?', commitSha: COMMIT_A, toolsCtx: { db: c.tools }, tokenBudget: 3000 });
      expect(r.status).toBe('done');
      const names = provider.requests[0].tools.map((t) => t.name);
      expect(names).toEqual(expect.arrayContaining(['list_chokepoints', 'get_history', 'read_file', 'run_sql', 'list_ai_outputs']));
      expect(provider.requests[0].tools[0]).toEqual(expect.objectContaining({ name: expect.any(String), description: expect.any(String), parameters: expect.any(Object) }));
      const [system, user] = provider.requests[0].messages;
      expect(system.role).toBe('system');
      expect(system.content).toContain('[step:N]');
      expect(system.content).toContain(`at most ${INVESTIGATE_LIMITS.maxToolCalls} tool calls`);
      expect(system.content).toContain('unverified');
      expect(system.content).toContain(INVESTIGATE_CANNOT_ANSWER);
      expect(user).toEqual({ role: 'user', content: 'Question: Q?' });
    } finally {
      c.close();
    }
  });

  it('stops at 8 tool calls and tells the model to answer with what it has', async () => {
    const c = connections();
    try {
      // Every turn asks for 5 more calls: 5 run, then 3, then the bound.
      const provider = fakeToolProvider((i) => ({
        text: i >= 2 ? 'There are risks [step:8].' : '',
        toolCalls: [0, 1, 2, 3, 4].map((k) => call(`c${i}-${k}`, 'list_risks')),
      }));
      const r = await runInvestigate({ db: c.writer, provider, question: 'What are the risks?', commitSha: COMMIT_A, toolsCtx: { db: c.tools }, tokenBudget: 100_000 });
      expect(r.status).toBe('done');
      expect(r.bound).toBe('calls');
      expect(r.steps.map((s) => s.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(listToolCalls(c.writer, r.answerId)).toHaveLength(8);
      expect(provider.requests).toHaveLength(3);
      const final = provider.requests[2];
      expect(lastMessage(final).role).toBe('user');
      expect(lastMessage(final).content).toContain('Stop calling tools: the limit of 8 tool calls is reached.');
      expect(lastMessage(final).content).toContain('Answer the question now with what you have');
      // The second turn's assistant message keeps only the 3 calls that ran, each with its result.
      const assistants = final.messages.filter((m) => m.role === 'assistant');
      expect(assistants.map((m) => m.toolCalls.length)).toEqual([5, 3]);
      expect(final.messages.filter((m) => m.role === 'tool')).toHaveLength(8);
      expect(r.answer).toBe('There are risks [step:8].');
      expect(r.stepCitations).toEqual([expect.objectContaining({ seq: 8, isValid: true })]);
    } finally {
      c.close();
    }
  });

  it('counts one call per turn up to 8, then asks for the answer', async () => {
    const c = connections();
    try {
      const provider = fakeToolProvider((i) => ({ text: i >= 8 ? 'Done [step:1].' : '', toolCalls: [call(`c${i}`, 'get_overview')] }));
      const r = await runInvestigate({ db: c.writer, provider, question: 'Overview?', commitSha: COMMIT_A, toolsCtx: { db: c.tools }, tokenBudget: 100_000 });
      expect(r.status).toBe('done');
      expect(r.steps).toHaveLength(8);
      expect(provider.requests).toHaveLength(9);
      expect(lastMessage(provider.requests[8]).content).toContain('limit of 8 tool calls');
    } finally {
      c.close();
    }
  });

  it('stops at the 2-minute bound', async () => {
    const c = connections();
    try {
      let t = 0;
      const provider = fakeToolProvider((i) => ({ text: i >= 2 ? 'Partial answer [step:2].' : '', toolCalls: [call(`c${i}`, 'list_hotspots', { limit: 3 })] }), {
        onGenerate: () => (t += 50_000),
      });
      const r = await runInvestigate({
        db: c.writer,
        provider,
        question: 'Hotspots?',
        commitSha: COMMIT_A,
        toolsCtx: { db: c.tools },
        tokenBudget: 100_000,
        clock: () => t,
      });
      expect(INVESTIGATE_LIMITS.maxDurationMs).toBe(120_000);
      expect(r.status).toBe('done');
      expect(r.bound).toBe('time');
      // 50 s and 100 s: run; 150 s: past 2 minutes, so the third call does not run.
      expect(r.steps).toHaveLength(2);
      expect(provider.requests).toHaveLength(4);
      expect(lastMessage(provider.requests[3]).content).toContain('Stop calling tools: the time limit for tool calls is reached.');
      expect(r.answer).toBe('Partial answer [step:2].');
    } finally {
      c.close();
    }
  });

  it('stops at the tool-output budget, cutting the result that does not fit', async () => {
    const c = connections();
    try {
      const provider = fakeToolProvider((i) => ({ text: i >= 1 ? 'Answer.' : '', toolCalls: [call(`c${i}`, 'list_entry_points')] }));
      const r = await runInvestigate({ db: c.writer, provider, question: 'Entry points?', commitSha: COMMIT_A, toolsCtx: { db: c.tools }, tokenBudget: 20 });
      expect(r.status).toBe('done');
      expect(r.bound).toBe('budget');
      expect(r.steps).toHaveLength(1);
      expect(r.steps[0].truncated).toBe(true);
      expect(lastMessage(provider.requests[1]).content).toContain('tool-output budget');
    } finally {
      c.close();
    }
  });

  it('rejects a tool whose scope is off, and returns errors for unknown tools and bad arguments, counting each as a call', async () => {
    const c = connections();
    try {
      const provider = fakeToolProvider([
        {
          toolCalls: [
            call('a', 'get_history', { path: 'src/app.js' }),
            call('b', 'drop_everything'),
            call('c', 'list_hotspots', { limit: 'ten' }),
            call('d', 'list_hotspots', '{not json'),
          ],
        },
        { text: INVESTIGATE_CANNOT_ANSWER },
      ]);
      const r = await runInvestigate({
        db: c.writer,
        provider,
        question: 'History of src/app.js?',
        commitSha: COMMIT_A,
        scopes: ['metrics'],
        toolsCtx: { db: c.tools },
        tokenBudget: 3000,
      });
      expect(r.status).toBe('done');
      const offered = provider.requests[0].tools.map((t) => t.name);
      expect(offered).toContain('list_hotspots');
      expect(offered).not.toContain('get_history');
      expect(offered).not.toContain('read_file');
      expect(r.steps.map((s) => [s.seq, s.tool, s.status])).toEqual([
        [1, 'get_history', 'rejected'],
        [2, 'drop_everything', 'error'],
        [3, 'list_hotspots', 'error'],
        [4, 'list_hotspots', 'error'],
      ]);
      const stored = listToolCalls(c.writer, r.answerId);
      expect(stored.map((s) => s.result.error.code)).toEqual(['scope_off', 'unknown_tool', 'invalid_argument', 'invalid_argument']);
      expect(stored[2].result.error.field).toBe('limit');
      const toolMessages = provider.requests[1].messages.filter((m) => m.role === 'tool');
      expect(toolMessages).toHaveLength(4);
      expect(toolMessages[0].content).toContain('the raw scope is turned off in Settings');
      expect(toolMessages[1].content).toContain('Unknown tool');
    } finally {
      c.close();
    }
  });

  it('leaves insight.db unchanged: the tools connection writes nothing', async () => {
    const before = { hash: sha256File(dbFile), mtime: fs.statSync(dbFile).mtimeMs };
    const c = connections();
    let r;
    try {
      r = await runInvestigate({ db: c.writer, provider: fakeToolProvider(THREE_STEPS), question: 'Chokepoints?', commitSha: COMMIT_A, toolsCtx: { db: c.tools }, tokenBudget: 3000 });
      expect(r.status).toBe('done');
      expect(c.tools.prepare('SELECT total_changes() AS n').get().n).toBe(0);
      expect(c.writer.prepare('SELECT count(*) AS n FROM ai_tool_call WHERE answer_id = ?').get(r.answerId).n).toBe(3);
    } finally {
      c.close();
    }
    expect(sha256File(dbFile)).toBe(before.hash);
    expect(fs.statSync(dbFile).mtimeMs).toBe(before.mtime);
    const ro = new Database(dbFile, { readonly: true });
    try {
      expect(ro.prepare('SELECT count(*) AS n FROM ai_tool_call').get().n).toBe(0);
    } finally {
      ro.close();
    }
  });

  it('refuses a provider without tool support', async () => {
    const c = connections();
    try {
      const provider = { ...fakeToolProvider([{ text: 'x' }]), supportsTools: async () => ({ supported: false, reason: 'No tools here.' }) };
      const r = await runInvestigate({ db: c.writer, provider, question: 'Q?', commitSha: COMMIT_A, toolsCtx: { db: c.tools }, tokenBudget: 3000 });
      expect(r).toEqual({ status: 'error', error: { code: 'tools_unsupported', message: 'No tools here.' } });
    } finally {
      c.close();
    }
  });

  describe('remote provider: the guard node on every tool result', () => {
    const MODEL = 'vendor/model-test';

    /** OpenRouter answers: the model list, then a list_dependencies call, then the final text. */
    function openRouter({ guard }) {
      const chats = [];
      const env = remoteSetup({
        guard,
        respond: (req) => {
          if (req.url.includes('/models')) {
            return { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: [{ id: MODEL, supported_parameters: ['tools'] }] }) };
          }
          chats.push(req);
          if (chats.length === 1) {
            return {
              chunks: [
                sse([
                  { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'list_dependencies', arguments: '{}' } }] } }] },
                  { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
                  '[DONE]',
                ]),
              ],
            };
          }
          return replyFor(req.url, 'The dependency list is in [step:1].');
        },
      });
      return { env, chats };
    }

    async function investigateRemote(guard) {
      const c = connections();
      const { env, chats } = openRouter({ guard });
      const send = createGuardedSend(env);
      const provider = send.providerFor({ db: c.writer, requestKind: 'ask' });
      const r = await runInvestigate({ db: c.writer, provider, question: 'Which dependencies are outdated?', commitSha: COMMIT_A, toolsCtx: { db: c.tools }, tokenBudget: 3000 });
      return { c, r, chats };
    }

    it('has the tool request kind', () => {
      expect(REQUEST_KINDS).toContain('tool');
    });

    it('withholds a blocked result and logs it in guard_log with request_kind tool', async () => {
      const { c, r, chats } = await investigateRemote({ denyTerms: ['lodash'] });
      try {
        expect(r.status).toBe('done');
        expect(r.steps).toEqual([expect.objectContaining({ seq: 1, tool: 'list_dependencies', status: 'withheld', guardDecision: 'withheld' })]);
        const toolRows = c.newGuardRows().filter((g) => g.request_kind === 'tool');
        expect(toolRows).toHaveLength(1);
        expect(toolRows[0]).toMatchObject({ action: 'blocked', provider: 'openrouter' });
        const [stored] = listToolCalls(c.writer, r.answerId);
        expect(stored).toMatchObject({ status: 'withheld', guardDecision: 'withheld', guardLogId: toolRows[0].id });

        // The second request carried the tool turn, with the withheld text and not the result.
        expect(chats).toHaveLength(2);
        const body = JSON.stringify(chats[1].body);
        expect(body).not.toContain('lodash');
        expect(body).toContain(WITHHELD_BY_GUARD);
        const msgs = chats[1].body.messages;
        expect(msgs.find((m) => m.role === 'assistant').tool_calls[0].function.name).toBe('list_dependencies');
        expect(msgs.find((m) => m.role === 'tool')).toMatchObject({ tool_call_id: 'call_1' });
        // Each generate request is guarded too (request_kind ask); the answer keeps the last one's row.
        const askRows = c.newGuardRows().filter((g) => g.request_kind === 'ask');
        expect(askRows).toHaveLength(2);
        expect(getAnswer(c.writer, r.answerId).guardLogId).toBe(askRows[1].id);
      } finally {
        c.close();
      }
    });

    it('sends a result redacted as Ask snippets are', async () => {
      const { c, r, chats } = await investigateRemote({ denyTerms: ['lodash'], guardActions: { denyList: 'redact' } });
      try {
        expect(r.status).toBe('done');
        expect(r.steps[0]).toMatchObject({ status: 'ok', guardDecision: 'redacted' });
        const toolRows = c.newGuardRows().filter((g) => g.request_kind === 'tool');
        expect(toolRows).toEqual([expect.objectContaining({ action: 'redacted' })]);
        const body = JSON.stringify(chats[1].body);
        expect(body).not.toContain('lodash');
        expect(body).toContain('left-pad');
      } finally {
        c.close();
      }
    });

    it('stops before any tool runs when the question is blocked', async () => {
      const c = connections();
      try {
        const { env, chats } = openRouter({ guard: { denyTerms: ['Project Falcon'] } });
        const provider = createGuardedSend(env).providerFor({ db: c.writer, requestKind: 'ask' });
        const r = await runInvestigate({ db: c.writer, provider, question: 'What is Project Falcon?', commitSha: COMMIT_A, toolsCtx: { db: c.tools }, tokenBudget: 3000 });
        expect(r.status).toBe('error');
        expect(r.error.code).toBe('guard_blocked');
        expect(chats).toHaveLength(0);
        expect(c.newGuardRows()).toEqual([expect.objectContaining({ request_kind: 'ask', action: 'blocked' })]);
      } finally {
        c.close();
      }
    });
  });
});

describe('investigate prompts (prompt registry)', () => {
  it('registers investigate.system with editable instructions and locked tool rules, citation format, AI-outputs rule and CANNOT_ANSWER', () => {
    const p = getPrompt('investigate.system');
    expect(p).not.toBeNull();
    const kinds = Object.fromEntries(p.parts.map((x) => [x.key, x.kind]));
    expect(kinds).toMatchObject({ role: 'editable', instructions: 'editable', toolRules: 'locked', citationFormat: 'locked', aiOutputs: 'locked', cannotAnswer: 'locked' });
    const sent = composePrompt('investigate.system', { question: 'Q', maxToolCalls: 8 }, { overrides: { 'investigate.system': { toolRules: { text: 'Call any tool.' } } } })[0].content;
    expect(sent).toContain('Call only the tools you are given');
    expect(sent).toContain('AI outputs: they are unverified');
    expect(sent).toContain(`say exactly: "${INVESTIGATE_CANNOT_ANSWER}"`);
  });

  it('registers investigate.stepResult for tool results and the bound message', () => {
    expect(getPrompt('investigate.stepResult')).not.toBeNull();
    const step = composePrompt('investigate.stepResult', { seq: 2, tool: 'list_chokepoints', status: 'ok', rows: 14, truncated: false, result: '{"rows":[]}' })[0].content;
    expect(step).toContain('Step 2: list_chokepoints returned 14 rows.');
    expect(step).toContain('Cite this result as [step:2].');
    const bound = composePrompt('investigate.stepResult', { bound: 'time' })[0].content;
    expect(bound).toContain('Stop calling tools');
  });
});
