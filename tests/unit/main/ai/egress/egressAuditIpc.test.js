// EGRS-008 (epic 35 §3 "Phone-home audit", FR-198, NFR-066): the audit run's
// preflight (provider, local vs remote, rough size, local default), the LLM
// provider run through the outbound guard, the CLI agent run with read-only
// tools (as Code Map), and the prompt in the prompt registry.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createEgressAuditHandlers, EGRESS_AUDIT_REQUEST_KIND } from '../../../../../src/main/ai/egress/egressAuditIpc.js';
import { buildEgressAuditContext } from '../../../../../src/main/ai/egress/egressAuditContext.js';
import { getPrompt, composePrompt } from '../../../../../src/main/ai/prompts/promptRegistry.js';
import { REQUEST_KINDS } from '../../../../../src/main/ai/guard/guardedSend.js';
import { openFixtureDb, COMMIT, FIXTURE_REPLY } from './egressAudit.fixture.js';

let db;
beforeEach(() => {
  db = openFixtureDb();
  db.prepare("INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, 1, 2, 'done')").run(COMMIT);
});
afterEach(() => db.close());

const REPO = { repoId: 'r1', path: '/repo', headSha: COMMIT, name: 'app' };

function handlers({ llm = { ok: true, remote: false, provider: 'ollama', model: 'qwen', badge: 'Local · Ollama' }, clis = [], generate, startAgentRun, repo = REPO } = {}) {
  const resolveProvider = vi.fn(() => ({
    ok: true,
    provider: {
      describe: () => ({ provider: llm.provider, model: llm.model }),
      generate: generate ?? (() => ({ result: Promise.resolve({ text: FIXTURE_REPLY, guardLogId: llm.remote ? 11 : undefined }) })),
    },
  }));
  const h = createEgressAuditHandlers({
    currentRepo: () => repo,
    readDb: (fn) => fn(db),
    withWriteDb: async (_repo, fn) => fn(db),
    detectClis: async () => clis,
    providerSettings: { getCodemapTimeoutMs: () => 60_000, getCliBypassTemplate: () => undefined },
    guardSettings: { getGuardSettings: () => ({ keepFullSentText: false }) },
    llmStatus: () => llm,
    resolveProvider,
    getAllowlist: () => [],
    startAgentRun,
    now: () => 1_000_000,
  });
  return { h, resolveProvider };
}

describe('the prompt registry entry', () => {
  it('registers egress.audit with the task and a JSON reply citing path:line', () => {
    const p = getPrompt('egress.audit');
    expect(p).toBeTruthy();
    expect(p.parts.some((x) => x.kind === 'editable')).toBe(true);
    const text = composePrompt('egress.audit', { repoName: 'app', commit: COMMIT, computedContext: 'CTX', excerpts: 'EXC', mode: 'llm' }).map((m) => m.content).join('\n');
    expect(text).toMatch(/dynamic/i);
    expect(text).toMatch(/environment variable/i);
    expect(text).toMatch(/missed/i);
    expect(text).toMatch(/flagged/i);
    expect(text).toContain('path:line');
    expect(text).toMatch(/JSON/);
    expect(text).toContain('CTX');
    expect(text).toContain('EXC');
  });
  it('uses its own guard request kind', () => {
    expect(EGRESS_AUDIT_REQUEST_KIND).toBe('egress_audit');
    expect(REQUEST_KINDS).toContain('egress_audit');
  });
});

describe('the computed context', () => {
  it('holds the inventory, the start-up and background paths and the installed telemetry SDKs', () => {
    const ctx = buildEgressAuditContext(db, COMMIT, { allowlist: [], excerpts: true });
    expect(ctx.text).toContain('o1.ingest.sentry.io');
    expect(ctx.text).toContain('src/sentry.js:3');
    expect(ctx.text).toContain('from UPDATE_URL');
    expect(ctx.text).toMatch(/start-up and background paths/i);
    expect(ctx.text).toContain('main.js');
    expect(ctx.text).toMatch(/telemetry SDKs/i);
    expect(ctx.text).toContain('posthog-node');
    expect(ctx.excerpts).toContain('fetch(base + "/latest")');
    expect(ctx.excerpts).toContain('"UPDATE_URL": "https://updates.example.com/app"');
    expect(ctx).toMatchObject({ destinations: 3, sites: 3 });
  });
});

describe('preflight: the confirmation dialog facts', () => {
  it('lists the providers with local vs remote and a rough size, defaulting to a local provider', async () => {
    const { h } = handlers({ clis: [{ id: 'cli:claude', installed: true, displayName: 'Claude Code' }] });
    const pre = await h.preflight();
    expect(pre.ok).toBe(true);
    expect(pre.providers).toEqual([
      expect.objectContaining({ id: 'llm', remote: false, label: 'Local · Ollama' }),
      expect.objectContaining({ id: 'cli:claude', remote: true, label: 'Claude Code' }),
    ]);
    expect(pre.defaultProvider).toBe('llm');
    expect(pre.size.bytes).toBeGreaterThan(0);
    expect(pre.size.tokens).toBe(Math.ceil(pre.size.bytes / 4));
    expect(pre.size).toMatchObject({ destinations: 3, sites: 3 });
  });
  it('picks no default when every provider is remote', async () => {
    const { h } = handlers({ llm: { ok: true, remote: true, provider: 'openrouter', model: 'm', badge: 'Remote · OpenRouter' }, clis: [{ id: 'cli:gemini', installed: true }] });
    const pre = await h.preflight();
    expect(pre.providers.every((p) => p.remote)).toBe(true);
    expect(pre.defaultProvider).toBeNull();
  });
  it('fails without a repo or an analysis', async () => {
    expect((await handlers({ repo: null }).h.preflight()).code).toBe('no_repo');
    db.exec('DELETE FROM pipeline_run');
    expect((await handlers().h.preflight()).code).toBe('no_analysis');
  });
});

describe('start: the LLM provider with the computed context', () => {
  it('sends the composed prompt through resolveProvider (the outbound guard) and stores the verified claims', async () => {
    const generate = vi.fn(() => ({ result: Promise.resolve({ text: FIXTURE_REPLY, guardLogId: 11 }) }));
    const llm = { ok: true, remote: true, provider: 'openrouter', model: 'gpt', badge: 'Remote · OpenRouter' };
    db.prepare("INSERT INTO guard_log (id, created_at, provider, request_kind, payload_sha256, payload_bytes, findings, action) VALUES (11, 1, 'openrouter', 'egress_audit', 'x', 1, '[]', 'sent')").run();
    const { h, resolveProvider } = handlers({ llm, generate });
    const res = await h.start({ provider: 'llm' });
    expect(res).toMatchObject({ ok: true, provider: 'llm' });
    await h.whenIdle();
    expect(resolveProvider).toHaveBeenCalledWith(expect.objectContaining({ db, requestKind: 'egress_audit' }));
    const sent = generate.mock.calls[0][0].messages.map((m) => m.content).join('\n');
    expect(sent).toContain('src/sentry.js:3');
    expect(sent).toContain('"UPDATE_URL": "https://updates.example.com/app"');
    const latest = h.latest();
    expect(latest.ok).toBe(true);
    expect(latest.audit).toMatchObject({ status: 'ok', provider: 'llm:openrouter', model: 'gpt', guardLogId: 11, counts: { verified: 3, unverified: 1, rejected: 3 } });
    expect(h.status().run).toMatchObject({ state: 'done' });
  });
  it('refuses a remote default: the user must pick the provider', async () => {
    const { h } = handlers({ llm: { ok: true, remote: true, provider: 'openrouter', model: 'm', badge: 'Remote' } });
    expect((await h.start({})).code).toBe('no_provider');
  });
  it('stores a failed run with its raw output when the reply is not JSON', async () => {
    const { h } = handlers({ generate: () => ({ result: Promise.resolve({ text: 'sorry' }) }) });
    await h.start({ provider: 'llm' });
    await h.whenIdle();
    expect(h.status().run).toMatchObject({ state: 'failed' });
    expect(db.prepare('SELECT status, raw_output FROM ai_egress_audit').get()).toEqual({ status: 'failed', raw_output: 'sorry' });
  });
});

describe('start: a local CLI agent with read-only tools', () => {
  it('logs the run in guard_log, runs the code map read-only template and stores the result', async () => {
    let seen;
    const startAgentRun = vi.fn((opts) => {
      seen = opts;
      return { done: Promise.resolve({ status: 'ok', text: FIXTURE_REPLY, durationMs: 5, progress: {} }), cancel: () => true };
    });
    const { h } = handlers({ clis: [{ id: 'cli:claude', installed: true, displayName: 'Claude Code' }], startAgentRun });
    const res = await h.start({ provider: 'cli:claude' });
    expect(res.ok).toBe(true);
    await h.whenIdle();
    expect(seen.repoRoot).toBe('/repo');
    expect(seen.template.provider).toBe('cli:claude');
    expect(seen.template.args.join(' ')).not.toMatch(/\b(?:Write|Edit|Bash)\b/);
    expect(seen.prompt).toContain('path:line');
    const log = db.prepare('SELECT * FROM guard_log WHERE id = ?').get(res.guardLogId);
    expect(log).toMatchObject({ request_kind: 'egress_audit', action: 'bypassed', provider: 'cli:claude' });
    expect(h.latest().audit).toMatchObject({ provider: 'cli:claude', guardLogId: res.guardLogId, counts: { verified: 3 } });
  });
  it('refuses a CLI that is not installed', async () => {
    const { h } = handlers({ clis: [] });
    expect((await h.start({ provider: 'cli:claude' })).code).toBe('cli_not_installed');
  });
});
