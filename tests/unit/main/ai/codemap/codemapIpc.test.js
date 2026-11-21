// CMAP-002 (epic 26 §3, FR-161, FR-163, FR-166): the code map IPC handlers.
// preflight reports the supported installed CLIs, the repo size, HEAD vs the
// analysed commit and the dirty state, and the mode; start runs the CLI with
// the code map template for this run only (the global cliBypassGuard setting
// is untouched), from the repo root, one run per repo, and writes one
// guard_log row (codemap / bypassed); progress is pushed as events and kept
// in main for codemap:status; the raw output goes to the validator.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import { createCodemapHandlers } from '../../../../../src/main/ai/codemap/codemapIpc.js';
import { createProviderSettingsStore } from '../../../../../src/main/settings/providerSettingsStore.js';
import { serializePayload } from '../../../../../src/main/ai/guard/guardedSend.js';
import { computeFingerprints } from '../../../../../src/main/ai/codemap/fingerprints.js';
import { makeTempDb, COMMIT_A } from '../../queries/seedInsightDb.js';
import { stubSpawn, installedAt } from '../providers/cli/cliStub.js';
import { seedFlowFixture, MAIN, HTTP } from './codemapFixture.js';

const line = (obj) => `${JSON.stringify(obj)}\n`;
const RESULT = '<<<CODEMAP_JSON\n{"nodes":[]}\nCODEMAP_JSON>>>\n<<<CODEMAP_HTML\n<p>map</p>\nCODEMAP_HTML>>>';
const STREAM =
  line({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }) +
  line({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Read', input: { file_path: 'src/index.js' } }] } }) +
  line({ type: 'result', subtype: 'success', is_error: false, result: RESULT });

function memoryStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return { get: (k, d) => (data.has(k) ? data.get(k) : d), set: vi.fn((k, v) => data.set(k, v)) };
}

const DETECTED = [
  { id: 'cli:claude', displayName: 'Claude Code', installed: true },
  { id: 'cli:codex', displayName: 'Codex', installed: true },
  { id: 'cli:gemini', displayName: 'Gemini CLI', installed: false },
];

let t;
let db;
let store;
let providerSettings;
let events;
let validateOutput;
let keepFullSentText;
let gitState;

function handlers({ behave = (child) => child.finish(STREAM, 0), detected = DETECTED, exclusions = [], repo } = {}) {
  const stub = stubSpawn(behave);
  const h = createCodemapHandlers({
    currentRepo: () => repo ?? { repoId: 'r1', path: t.repoPath, headSha: COMMIT_A, name: 'jefffinance' },
    readDb: (fn) => fn(db),
    writeDb: (_repo, fn) => fn(db),
    detectClis: async () => detected,
    providerSettings,
    guardSettings: { getGuardSettings: () => ({ keepFullSentText }) },
    getExclusions: () => exclusions,
    gitState: async () => gitState,
    emit: (event) => events.push(event),
    validateOutput,
    run: { spawn: stub.spawn, findCli: installedAt('/usr/local/bin/claude'), platform: 'linux', processKill: () => {}, env: { PATH: '/usr/bin' } },
    now: () => 1_700_000_000_000,
  });
  return { h, ...stub };
}

const guardRows = () => db.prepare('SELECT * FROM guard_log ORDER BY id').all();
const settle = () => new Promise((r) => setTimeout(r, 20));

beforeEach(() => {
  t = makeTempDb();
  db = t.db;
  seedFlowFixture(db);
  store = memoryStore();
  providerSettings = createProviderSettingsStore({ store });
  events = [];
  validateOutput = vi.fn(async () => ({ ok: true, stored: true }));
  keepFullSentText = false;
  gitState = { headSha: COMMIT_A, dirty: false };
});
afterEach(() => t.cleanup());

describe('codemap:preflight (AC7)', () => {
  it('returns the supported installed CLIs, the repo size, the commit state and full mode without a map', async () => {
    const { h } = handlers();
    const p = await h.preflight();
    expect(p.ok).toBe(true);
    expect(p.clis.map((c) => c.id)).toEqual(['cli:claude']);
    expect(p.defaultProvider).toBe('cli:claude');
    expect(p.size).toEqual({ files: 8, loc: 8 });
    expect(p.commit).toEqual({ analysed: COMMIT_A, head: COMMIT_A, differs: false, dirty: false });
    expect(p.mode).toBe('full');
    expect(p.stale).toBeNull();
    expect(p.timeoutMs).toBe(30 * 60_000);
    expect(p.running).toBe(false);
    expect(p.repoName).toBe('jefffinance');
  });

  it('defaults to the active provider when it is supported and installed', async () => {
    providerSettings.setActiveProvider('cli:gemini');
    const both = DETECTED.map((c) => ({ ...c, installed: true }));
    const { h } = handlers({ detected: both });
    const p = await h.preflight();
    expect(p.clis.map((c) => c.id)).toEqual(['cli:claude', 'cli:gemini']);
    expect(p.defaultProvider).toBe('cli:gemini');
  });

  it('reports HEAD differing from the analysed commit, a dirty tree, and no supported CLI', async () => {
    gitState = { headSha: 'f'.repeat(40), dirty: true };
    const { h } = handlers({ detected: [{ id: 'cli:codex', installed: true }] });
    const p = await h.preflight();
    expect(p.commit).toEqual({ analysed: COMMIT_A, head: 'f'.repeat(40), differs: true, dirty: true });
    expect(p.clis).toEqual([]);
    expect(p.defaultProvider).toBeNull();
  });

  it('is update mode with the stale module list when a map exists', async () => {
    const lock = { commit: COMMIT_A, fingerprints: { ...computeFingerprints(db, COMMIT_A), src: 'changed', gone: 'x' } };
    delete lock.fingerprints.lib;
    db.prepare(
      `INSERT INTO ai_code_map (commit_sha, mode, provider, model, created_at, duration_ms, worktree_dirty, status, map_json, lock_json, validation_json)
       VALUES (?, 'full', 'cli:claude', 'Claude Code', 1, 1, 0, 'ok', ?, ?, '{}')`,
    ).run(COMMIT_A, JSON.stringify({ flows: [{ id: 'startup', name: 'Start up', entry_point: MAIN }] }), JSON.stringify(lock));
    const { h } = handlers();
    const p = await h.preflight();
    expect(p.mode).toBe('update');
    expect(p.stale).toEqual({ changed: ['src'], added: ['lib'], removed: ['gone'] });
    expect(typeof p.previousMapId).toBe('number');
  });

  it('fails without a repo', async () => {
    const h = createCodemapHandlers({
      currentRepo: () => null,
      readDb: () => null,
      writeDb: () => null,
      detectClis: async () => [],
      providerSettings,
      guardSettings: { getGuardSettings: () => ({}) },
      emit: () => {},
    });
    expect(await h.preflight()).toMatchObject({ ok: false, code: 'no_repo' });
    expect(await h.start({})).toMatchObject({ ok: false, code: 'no_repo' });
  });
});

describe('codemap:start (AC3, AC6, AC8)', () => {
  it('runs the code map template from the repo root without changing the global bypass setting', async () => {
    const { h, cliCalls, children } = handlers();
    const r = await h.start({ provider: 'cli:claude' });
    expect(r).toMatchObject({ ok: true, provider: 'cli:claude', mode: 'full' });
    await h.whenIdle();
    const call = cliCalls()[0];
    expect(call.options.cwd).toBe(t.repoPath);
    expect(call.args).toEqual(expect.arrayContaining(['--output-format', 'stream-json', '--verbose', '--tools', 'Read,Grep,Glob']));
    expect(providerSettings.getCliBypassGuard()).toBe(false);
    expect(store.set).not.toHaveBeenCalledWith('cliBypassGuard', expect.anything());
    const prompt = children[0].stdinText;
    expect(prompt).toContain('jefffinance');
    expect(prompt).toContain(HTTP);
    expect(prompt).toContain('.ombutocode/');
  });

  it('writes one guard_log row: codemap, bypassed, the payload hash, no sent text unless kept', async () => {
    const { h, children } = handlers();
    await h.start({});
    await h.whenIdle();
    const rows = guardRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ request_kind: 'codemap', action: 'bypassed', provider: 'cli:claude', sent_text: null });
    const sent = children[0].stdinText;
    expect(sent.length).toBeGreaterThan(0);
    const payload = rows[0].payload_sha256;
    expect(payload).toMatch(/^[0-9a-f]{64}$/);
    // the hash is of the prompt messages as serialised for "What was sent"
    expect(rows[0].payload_bytes).toBeGreaterThan(sent.length - 10);

    keepFullSentText = true;
    const again = handlers();
    await again.h.start({});
    await again.h.whenIdle();
    const kept = guardRows()[1];
    expect(kept.sent_text).not.toBeNull();
    expect(crypto.createHash('sha256').update(kept.sent_text, 'utf8').digest('hex')).toBe(kept.payload_sha256);
    const messages = JSON.parse(kept.sent_text);
    expect(serializePayload(messages)).toBe(kept.sent_text);
    expect(messages.map((m) => m.content).join('\n\n')).toBe(again.children[0].stdinText);
  });

  it('hands the raw output to the validator with the run context', async () => {
    const { h } = handlers();
    await h.start({});
    await h.whenIdle();
    expect(validateOutput).toHaveBeenCalledTimes(1);
    const arg = validateOutput.mock.calls[0][0];
    expect(arg).toMatchObject({
      rawOutput: RESULT,
      repoId: 'r1',
      commitSha: COMMIT_A,
      mode: 'full',
      provider: 'cli:claude',
      model: 'claude-opus-5-5',
      worktreeDirty: false,
      guardLogId: guardRows()[0].id,
    });
    expect(arg.excluded).toContain('.ombutocode/');
    expect(typeof arg.durationMs).toBe('number');
    expect(h.status().run).toMatchObject({ state: 'done', result: { ok: true, stored: true } });
    expect(events.at(-1)).toMatchObject({ type: 'done', run: { state: 'done' } });
  });

  it('allows one run per repo at a time', async () => {
    let child;
    const { h } = handlers({ behave: (c) => (child = c) });
    expect((await h.start({})).ok).toBe(true);
    expect(await h.start({})).toMatchObject({ ok: false, code: 'busy' });
    await settle();
    child.finish(STREAM, 0);
    await h.whenIdle();
    expect((await h.start({})).ok).toBe(true);
  });

  it('refuses Codex and providers that are not local CLIs, writing nothing', async () => {
    const { h, calls } = handlers();
    for (const provider of ['cli:codex', 'embedded', 'ollama', 'openrouter', 'direct']) {
      expect(await h.start({ provider }), provider).toMatchObject({ ok: false, code: 'unsupported_provider' });
    }
    expect(calls).toEqual([]);
    expect(guardRows()).toEqual([]);
  });

  it('refuses a CLI that is not installed', async () => {
    const { h, calls } = handlers();
    expect(await h.start({ provider: 'cli:gemini' })).toMatchObject({ ok: false, code: 'cli_not_installed' });
    expect(calls).toEqual([]);
  });

  it('records the dirty working tree for the run', async () => {
    gitState = { headSha: COMMIT_A, dirty: true };
    const { h, children } = handlers();
    await h.start({});
    await h.whenIdle();
    expect(validateOutput.mock.calls[0][0].worktreeDirty).toBe(true);
    expect(children[0].stdinText).toMatch(/uncommitted changes/i);
  });

  it('adds the previous map, the changed modules and the affected flows in update mode', async () => {
    const lock = { commit: 'e'.repeat(40), fingerprints: { ...computeFingerprints(db, COMMIT_A), src: 'changed' } };
    const previous = { flows: [{ id: 'startup', name: 'Start up', entry_point: MAIN }, { id: 'other', name: 'Other', entry_point: 'main:x.js#<module>' }] };
    db.prepare(
      `INSERT INTO ai_code_map (commit_sha, mode, provider, model, created_at, duration_ms, worktree_dirty, status, map_json, lock_json, validation_json)
       VALUES (?, 'full', 'cli:claude', 'Claude Code', 1, 1, 0, 'ok', ?, ?, '{}')`,
    ).run(COMMIT_A, JSON.stringify(previous), JSON.stringify(lock));
    const { h, children } = handlers();
    expect(await h.start({})).toMatchObject({ ok: true, mode: 'update' });
    await h.whenIdle();
    const prompt = children[0].stdinText;
    expect(prompt).toContain(JSON.stringify(previous));
    expect(prompt).toMatch(/Changed modules: src/);
    expect(prompt).toContain('startup');
    expect(validateOutput.mock.calls[0][0]).toMatchObject({ mode: 'update', affectedFlows: [expect.objectContaining({ id: 'startup' })] });
    expect(validateOutput.mock.calls[0][0].affectedFlows.map((f) => f.id)).toEqual(['startup']);
    // a full run can still be asked for explicitly
    const again = handlers();
    expect(await again.h.start({ mode: 'full' })).toMatchObject({ ok: true, mode: 'full' });
  });
});

describe('progress, status and cancel (AC5, AC8)', () => {
  it('pushes progress events with elapsed time, files read and tool actions, and status survives a reload', async () => {
    let child;
    const { h } = handlers({ behave: (c) => (child = c) });
    await h.start({});
    await settle();
    child.stdout.emit('data', Buffer.from(STREAM.split('\n').slice(0, 2).join('\n') + '\n'));
    const s = h.status();
    expect(s.running).toBe(true);
    expect(s.run).toMatchObject({ state: 'running', provider: 'cli:claude', mode: 'full', filesRead: 1, recentActions: ['Read src/index.js'] });
    expect(typeof s.run.elapsedMs).toBe('number');
    const progress = events.filter((e) => e.type === 'progress');
    expect(progress.at(-1).run).toMatchObject({ filesRead: 1, recentActions: ['Read src/index.js'] });
    expect(events[0]).toMatchObject({ type: 'started' });
    child.finish(line({ type: 'result', subtype: 'success', is_error: false, result: RESULT }), 0);
    await h.whenIdle();
    expect(h.status()).toMatchObject({ running: false, run: { state: 'done' } });
  });

  it('cancel stops the run and reports it cancelled', async () => {
    const { h, children } = handlers({ behave: () => {} });
    await h.start({});
    await settle();
    expect(h.cancel()).toMatchObject({ ok: true });
    await h.whenIdle();
    expect(children[0].killed).toBe(true);
    expect(h.status().run).toMatchObject({ state: 'cancelled' });
    expect(events.at(-1)).toMatchObject({ type: 'cancelled' });
    expect(validateOutput).not.toHaveBeenCalled();
    expect(h.cancel()).toMatchObject({ ok: false, code: 'not_running' });
  });
});
