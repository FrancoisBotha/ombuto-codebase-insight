// TOOLS-008 closeout fixes found in the epic 36 end-to-end run on jefffinance:
// - Ollama runs chats with tools at OLLAMA_TOOLS_CONTEXT_SIZE (the tool
//   definitions alone are ~3,300 tokens, so 4,096 cut the system prompt);
//   plain chats keep OLLAMA_CONTEXT_SIZE.
// - Investigate does not offer `commit` to the model and ignores one it sends
//   (models filled it with "latest", "HEAD" or "", failing every call).
// - The Investigate system prompt states today's date (questions say "this
//   month") and asks for a cited "nothing matches" answer, not CANNOT_ANSWER.
// - Like Ask, Investigate re-asks once ('investigate.retry') when an answer
//   built on tool steps has no valid citation, or names files without line
//   citations when the results give lines for them (it lists those lines).
// - Ask's Investigate path sizes Ollama's tool-output budget from the tools
//   context less the tool definitions; other providers keep the Ask budget.
import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { createOllamaProvider, OLLAMA_CONTEXT_SIZE, OLLAMA_TOOLS_CONTEXT_SIZE } from '../../../../src/main/ai/providers/ollamaProvider.js';
import { runInvestigate } from '../../../../src/main/ai/investigateGraph.js';
import { createGenerationStream } from '../../../../src/main/ai/providers/provider.js';
import { openToolsDb } from '../../../../src/main/ai/tools/toolsDb.js';
import { insightDbPath, repoId } from '../../../../src/shared/db/insightDb.js';
import { createAiHandlers } from '../../../../src/main/ai/aiIpc.js';
import { investigateLineHints } from '../../../../src/main/ai/investigateCitations.js';
import { buildToolsFixture, COMMIT_A } from './tools/toolsFixture.js';
import { startOllamaStub } from './providers/ollamaStubServer.js';

let stub;
afterEach(async () => {
  await stub?.close?.();
  stub = null;
});

describe('Ollama tool chats get a larger context (TOOLS-008)', () => {
  it('sends num_ctx OLLAMA_TOOLS_CONTEXT_SIZE with tools, and OLLAMA_CONTEXT_SIZE without', async () => {
    stub = await startOllamaStub({ tokens: ['ok'] });
    const provider = createOllamaProvider({ endpoint: stub.endpoint, model: 'm' });
    const messages = [{ role: 'user', content: 'hi' }];
    await provider.generate({ messages }).result;
    await provider.generate({ messages, tools: [{ name: 'get_overview', description: 'x', parameters: { type: 'object', properties: {} } }] }).result;
    const chats = stub.requests.filter((r) => r.path === '/api/chat');
    expect(chats[0].body.options.num_ctx).toBe(OLLAMA_CONTEXT_SIZE);
    expect(chats[1].body.options.num_ctx).toBe(OLLAMA_TOOLS_CONTEXT_SIZE);
    expect(OLLAMA_TOOLS_CONTEXT_SIZE).toBeGreaterThanOrEqual(16384);
  });
});

describe('Investigate never lets the model choose the commit (TOOLS-008)', () => {
  it('offers no commit argument and ignores one the model sends', async () => {
    const fx = await buildToolsFixture();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-closeout-'));
    const copy = path.join(dir, `insight-${crypto.randomUUID()}.db`);
    fs.copyFileSync(insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath }), copy);
    const writer = new Database(copy);
    const tools = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    try {
      const requests = [];
      let turn = 0;
      const provider = {
        describe: () => ({ provider: 'ollama', model: 'fake', badge: 'Local · Ollama' }),
        supportsTools: async () => ({ supported: true, reason: null }),
        generate({ messages, tools: defs }) {
          requests.push({ messages, tools: defs });
          const t = turn++;
          return createGenerationStream(async (push) => {
            if (t === 0) return { text: '', provider: 'ollama', model: 'fake', toolCalls: [{ id: 'c1', name: 'list_hotspots', arguments: { commit: 'latest', limit: 2 } }] };
            push('Done [step:1].');
            return { text: 'Done [step:1].', provider: 'ollama', model: 'fake', toolCalls: [] };
          });
        },
      };
      const out = await runInvestigate({ db: writer, provider, question: 'q', commitSha: COMMIT_A, toolsCtx: { db: tools }, tokenBudget: 5000 });
      expect(out.status).toBe('done');
      for (const d of requests[0].tools) expect(d.parameters?.properties ?? {}).not.toHaveProperty('commit');
      expect(out.steps[0]).toMatchObject({ tool: 'list_hotspots', status: 'ok' });
    } finally {
      writer.close();
      tools.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fx.cleanup();
    }
  });

  it('treats an empty string for an optional argument that cannot be empty as not given', async () => {
    const fx = await buildToolsFixture();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-closeout-'));
    const copy = path.join(dir, `insight-${crypto.randomUUID()}.db`);
    fs.copyFileSync(insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath }), copy);
    const writer = new Database(copy);
    const tools = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    try {
      let turn = 0;
      const provider = {
        describe: () => ({ provider: 'ollama', model: 'fake', badge: 'Local · Ollama' }),
        supportsTools: async () => ({ supported: true, reason: null }),
        generate() {
          const t = turn++;
          return createGenerationStream(async () => {
            if (t === 0) return { text: '', provider: 'ollama', model: 'fake', toolCalls: [{ id: 'c1', name: 'get_history', arguments: { path: '', limit: 5 } }, { id: 'c2', name: 'read_file', arguments: { path: '' } }] };
            return { text: 'Commits [step:1].', provider: 'ollama', model: 'fake', toolCalls: [] };
          });
        },
      };
      const out = await runInvestigate({ db: writer, provider, question: 'q', commitSha: COMMIT_A, toolsCtx: { db: tools }, tokenBudget: 5000 });
      expect(out.steps[0]).toMatchObject({ tool: 'get_history', status: 'ok' });
      expect(out.steps[0].rows).toBeGreaterThan(0);
      // A required argument is still checked: read_file needs a path.
      expect(out.steps[1]).toMatchObject({ tool: 'read_file', status: 'error' });
    } finally {
      writer.close();
      tools.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fx.cleanup();
    }
  });

  it('names the accepted arguments when the model invents one, and asks it to fix a failed call', async () => {
    const fx = await buildToolsFixture();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-closeout-'));
    const copy = path.join(dir, `insight-${crypto.randomUUID()}.db`);
    fs.copyFileSync(insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath }), copy);
    const writer = new Database(copy);
    const tools = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    try {
      const requests = [];
      const provider = {
        describe: () => ({ provider: 'ollama', model: 'fake', badge: 'Local · Ollama' }),
        supportsTools: async () => ({ supported: true, reason: null }),
        generate({ messages }) {
          requests.push(messages);
          const t = requests.length - 1;
          return createGenerationStream(async () => {
            if (t === 0) return { text: '', provider: 'ollama', model: 'fake', toolCalls: [{ id: 'c1', name: 'list_chokepoints', arguments: { limit: 5, exclude_tests: true } }] };
            return { text: "I can't answer that from the Insight tool results.", provider: 'ollama', model: 'fake', toolCalls: [] };
          });
        },
      };
      await runInvestigate({ db: writer, provider, question: 'q', commitSha: COMMIT_A, toolsCtx: { db: tools }, tokenBudget: 5000 });
      const result = requests[1][requests[1].length - 1].content;
      expect(result).toContain('exclude_tests: unknown argument; list_chokepoints takes: ');
      expect(result).toMatch(/takes: [^"]*\blimit\b/);
      expect(result).not.toMatch(/takes: [^"]*\bcommit\b/);
      expect(result).toContain('If a call failed, fix its arguments and call it again');
    } finally {
      writer.close();
      tools.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fx.cleanup();
    }
  });
});

describe("Investigate's prompt gives the date and asks for cited empty answers (TOOLS-008)", () => {
  it('tells the model today\'s date (from the run clock) and to cite the steps when nothing matches', async () => {
    const fx = await buildToolsFixture();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-closeout-'));
    const copy = path.join(dir, `insight-${crypto.randomUUID()}.db`);
    fs.copyFileSync(insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath }), copy);
    const writer = new Database(copy);
    const tools = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    try {
      const requests = [];
      const provider = {
        describe: () => ({ provider: 'ollama', model: 'fake', badge: 'Local · Ollama' }),
        supportsTools: async () => ({ supported: true, reason: null }),
        generate({ messages }) {
          requests.push(messages);
          return createGenerationStream(async () => ({ text: 'None [step:1].', provider: 'ollama', model: 'fake', toolCalls: [] }));
        },
      };
      const now = () => Date.UTC(2026, 10, 23, 9, 30) / 1000;
      const out = await runInvestigate({ db: writer, provider, question: 'what changed this month?', commitSha: COMMIT_A, toolsCtx: { db: tools }, tokenBudget: 5000, now });
      expect(out.status).toBe('done');
      const system = requests[0].find((m) => m.role === 'system').content;
      expect(system).toContain('Today is 2026-11-23.');
      expect(system).toMatch(/no file matches[^.]*say so and cite the steps/i);
      // Each file the answer names gets a line citation from the lines a result gives for it.
      expect(system).toMatch(/each file you name[^.]*\[path:start-end\][^.]*startLine and endLine[^.]*entry point's line/i);
      expect(requests[0].find((m) => m.role === 'user').content).toBe('Question: what changed this month?');
    } finally {
      writer.close();
      tools.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fx.cleanup();
    }
  });
});

describe('Investigate asks once more when no citation checks out (TOOLS-008)', () => {
  // turns: what each generate returns, in order ({ text, toolCalls? }).
  async function run(turns) {
    const fx = await buildToolsFixture();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-closeout-'));
    const copy = path.join(dir, `insight-${crypto.randomUUID()}.db`);
    fs.copyFileSync(insightDbPath(repoId(fx.repoPath), { userDataPath: fx.userDataPath }), copy);
    const writer = new Database(copy);
    const tools = openToolsDb(fx.repoPath, { userDataPath: fx.userDataPath });
    const requests = [];
    const events = [];
    try {
      const provider = {
        describe: () => ({ provider: 'ollama', model: 'fake', badge: 'Local · Ollama' }),
        supportsTools: async () => ({ supported: true, reason: null }),
        generate({ messages }) {
          requests.push(messages);
          const t = turns[requests.length - 1] ?? { text: 'unexpected extra turn' };
          return createGenerationStream(async (push) => {
            if (t.text) push(t.text);
            return { text: t.text ?? '', provider: 'ollama', model: 'fake', toolCalls: t.toolCalls ?? [] };
          });
        },
      };
      const out = await runInvestigate({ db: writer, provider, question: 'q', commitSha: COMMIT_A, toolsCtx: { db: tools }, tokenBudget: 5000, onEvent: (e) => events.push(e) });
      const stored = Number.isInteger(out.answerId) ? writer.prepare('SELECT answer_md AS md FROM ai_answer WHERE id = ?').get(out.answerId) : null;
      return { out, requests, events, stored };
    } finally {
      writer.close();
      tools.close();
      fs.rmSync(dir, { recursive: true, force: true });
      fx.cleanup();
    }
  }
  const hotspots = { text: '', toolCalls: [{ id: 'c1', name: 'list_hotspots', arguments: { limit: 2 } }] };

  it('re-asks once, naming the steps it can cite, and keeps the cited second answer', async () => {
    const { out, requests, events, stored } = await run([hotspots, { text: 'There are two hotspots.' }, { text: 'There are two hotspots [step:1].' }]);
    expect(out.status).toBe('done');
    expect(requests).toHaveLength(3);
    const correction = requests[2][requests[2].length - 1];
    expect(correction.role).toBe('user');
    expect(correction.content).toContain('Your answer had no citations.');
    expect(correction.content).toContain('[step:1] list_hotspots');
    expect(requests[2]).toContainEqual({ role: 'assistant', content: 'There are two hotspots.' });
    expect(events.some((e) => e.type === 'node' && e.step === 'retrying')).toBe(true);
    expect(out.answer).toBe('There are two hotspots [step:1].');
    expect(out.unverified).toBe(false);
    expect(stored.md).toBe('There are two hotspots [step:1].');
  });

  it('names the invalid citations, and asks only once', async () => {
    const { out, requests } = await run([hotspots, { text: 'Two hotspots [step:7].' }, { text: 'Still [step:9].' }]);
    expect(requests).toHaveLength(3);
    expect(requests[2][requests[2].length - 1].content).toContain('None of your citations checked out: [step:7].');
    expect(out.answer).toBe('Still [step:9].');
    expect(out.unverified).toBe(true);
  });

  it('does not re-ask a valid answer, a CANNOT_ANSWER, or an answer with no steps', async () => {
    expect((await run([hotspots, { text: 'Two hotspots [step:1].' }])).requests).toHaveLength(2);
    expect((await run([hotspots, { text: "I can't answer that from the Insight tool results." }])).requests).toHaveLength(2);
    expect((await run([{ text: 'No tools needed.' }])).requests).toHaveLength(1);
  });

  // The jefffinance runs: correct answers named the chokepoint files and cited the step, but no lines.
  const chokepoints = { text: '', toolCalls: [{ id: 'c1', name: 'list_chokepoints', arguments: {} }] };

  it('re-asks an answer that names files without line citations, listing the lines the results give for them', async () => {
    const { out, requests } = await run([
      chokepoints,
      { text: 'The only chokepoint is src/b.js, and it has no tests [step:1].' },
      { text: 'The only chokepoint is src/b.js, and it has no tests [step:1]. It dominates GET /items [src/app.js:3].' },
    ]);
    expect(requests).toHaveLength(3);
    const correction = requests[2][requests[2].length - 1].content;
    expect(correction).toContain('Your answer named files without citing their lines.');
    expect(correction).toContain('[src/app.js:3]');
    expect(correction).toContain('[src/app.js:1]');
    expect(correction).not.toContain('Your answer had no citations.');
    expect(out.citations).toEqual([expect.objectContaining({ path: 'src/app.js', startLine: 3, endLine: 3, isValid: true })]);
    expect(out.stepCitations).toEqual([expect.objectContaining({ seq: 1, isValid: true })]);
  });

  it('does not re-ask for lines when the answer already cites valid lines, or names no file the results give lines for', async () => {
    expect((await run([chokepoints, { text: 'src/b.js is a chokepoint [step:1]; GET /items is at [src/app.js:3].' }])).requests).toHaveLength(2);
    expect((await run([hotspots, { text: 'src/app.js is the top hotspot [step:1].' }])).requests).toHaveLength(2);
  });
});

describe('investigateLineHints (TOOLS-008)', () => {
  const result = JSON.stringify({
    rows: [
      { path: 'src/b.js', entryPoints: [{ path: 'src/app.js', line: 3, label: 'GET /items' }] },
      { path: 'src/c.js', metrics: { functions: [{ name: 'f', startLine: 2, endLine: 9 }] } },
    ],
  });

  it('gives the lines a result holds for each file the answer names, its own or its rows\'', () => {
    const hints = investigateLineHints('src/b.js and src/c.js [step:1]', [{ seq: 1, resultJson: result, sentText: result }]);
    expect(hints).toEqual(['[src/app.js:3] (GET /items, step 1)', '[src/c.js:2-9] (f, step 1)']);
  });

  it('gives nothing from a step the guard withheld, or for files the answer does not name', () => {
    expect(investigateLineHints('src/b.js [step:1]', [{ seq: 1, resultJson: result, sentText: '[withheld by the outbound guard]' }])).toEqual([]);
    expect(investigateLineHints('src/z.js [step:1]', [{ seq: 1, resultJson: result, sentText: result }])).toEqual([]);
  });
});

describe("Investigate's Ollama tool-output budget (TOOLS-008)", () => {
  function handlersFor(active) {
    const runInvestigate = vi.fn(async () => ({ status: 'cancelled' }));
    const model = { id: 'big', name: 'Big', default: true, filename: 'b.gguf', url: 'https://x/b', sizeBytes: 1, sha256: 'c'.repeat(64), licence: 'x', minRamMb: 1 };
    const handlers = createAiHandlers({
      modelStore: { registry: { models: [model] }, listModels: () => [], getActiveModelId: () => 'big', getState: () => 'ready' },
      modelsDir: 'C:\\m',
      providerSettings: { getActiveProvider: () => active, getOllamaConfig: () => ({ endpoint: 'http://127.0.0.1:11434', model: 'q' }), getOllamaModel: () => 'q', getCpuOnly: () => false },
      providers: {
        embedded: { describe: () => ({ provider: 'embedded', model: 'big' }), generate: vi.fn() },
        ollama: { describe: () => ({ provider: 'ollama', model: 'q' }), generate: vi.fn(), test: vi.fn() },
      },
      currentRepo: () => ({ repoId: 'r', path: 'C:\\r', headSha: 'a'.repeat(40) }),
      openAskDb: () => ({ close: vi.fn(), open: true, prepare: vi.fn() }),
      readHistory: () => [],
      runInvestigate,
      investigateTools: () => ({ tools: { listTools: () => [{ name: 't', description: 'd'.repeat(4000), inputSchema: {} }], callTool: vi.fn() }, toolsCtx: {} }),
      tokenBudget: () => 1500,
      defer: (fn) => fn(),
    });
    return { handlers, runInvestigate };
  }
  const flush = () => new Promise((r) => setImmediate(r));
  const sender = { id: 1, send: vi.fn(), isDestroyed: () => false, once: vi.fn() };

  it('sizes Ollama from the tools context less the tool definitions; keeps the Ask budget otherwise', async () => {
    const ol = handlersFor('ollama');
    ol.handlers.startAsk(sender, { question: 'q', investigate: true });
    await flush();
    const budget = ol.runInvestigate.mock.calls[0][0].tokenBudget;
    expect(budget).toBeGreaterThan(1500);
    expect(budget).toBeLessThan(OLLAMA_TOOLS_CONTEXT_SIZE - 1000);
    const em = handlersFor('embedded');
    em.handlers.startAsk(sender, { question: 'q', investigate: true });
    await flush();
    expect(em.runInvestigate.mock.calls[0][0].tokenBudget).toBe(1500);
  });
});
