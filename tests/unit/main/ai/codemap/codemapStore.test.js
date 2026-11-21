// CMAP-003 (epic 26 §3, §7, FR-164, FR-166): storing a finished run in
// ai_code_map (validated map, HTML, the app-computed lock, validation,
// dropped count, duration, mode and guard_log id; failed runs keep the parse
// error and the raw output), and the codemap:latest / codemap:stale handlers.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { storeCodemapRun, getLatestCodeMaps, codemapWindowData } from '../../../../../src/main/ai/codemap/codemapStore.js';
import { CODEMAP_MAX_HTML_BYTES } from '../../../../../src/main/ai/codemap/codemapValidate.js';
import { buildLock } from '../../../../../src/main/ai/codemap/fingerprints.js';
import { createCodemapHandlers } from '../../../../../src/main/ai/codemap/codemapIpc.js';
import { createProviderSettingsStore } from '../../../../../src/main/settings/providerSettingsStore.js';
import { insertGuardLog } from '../../../../../src/main/ai/guard/guardLog.js';
import { IPC } from '../../../../../src/shared/ipcChannels.js';
import { makeTempDb, COMMIT_A } from '../../queries/seedInsightDb.js';
import { stubSpawn, installedAt } from '../providers/cli/cliStub.js';
import { seedValidationFixture, fixtureMap, replyOf } from './codemapValidateFixture.js';

let t;
let db;
let guardLogId;
beforeEach(() => {
  t = makeTempDb();
  db = t.db;
  seedValidationFixture(db, COMMIT_A);
  guardLogId = insertGuardLog(db, {
    createdAt: 1,
    provider: 'cli:claude',
    model: 'Claude Code',
    requestKind: 'codemap',
    payloadSha256: 'a'.repeat(64),
    payloadBytes: 10,
    findings: [],
    action: 'bypassed',
    sentText: null,
  });
});
afterEach(() => t.cleanup());

const output = (rawOutput, extra = {}) => ({
  repoId: 'r1',
  repoPath: t.repoPath,
  commitSha: COMMIT_A,
  mode: 'full',
  provider: 'cli:claude',
  model: 'claude-opus-5-5',
  worktreeDirty: true,
  guardLogId,
  excluded: ['.ombutocode/', 'vendor/'],
  startedAt: 1_700_000_000_000,
  durationMs: 123_456,
  rawOutput,
  ...extra,
});
const rows = () => db.prepare('SELECT * FROM ai_code_map ORDER BY id').all();
let clock = 1_700_000_200_000;
const now = () => (clock += 1000);

describe('storing a validated run (AC9)', () => {
  it('writes map_json, map_html, lock_json, validation_json, dropped_count, duration, mode and guard_log_id', () => {
    const html = '<div id="app"></div>';
    const res = storeCodemapRun(db, output(replyOf(fixtureMap(COMMIT_A), html)), { now });
    expect(res).toMatchObject({ ok: true, status: 'ok', droppedCount: 6 });
    const [row] = rows();
    expect(row.id).toBe(res.id);
    expect(row).toMatchObject({
      commit_sha: COMMIT_A,
      mode: 'full',
      provider: 'cli:claude',
      model: 'claude-opus-5-5',
      duration_ms: 123_456,
      worktree_dirty: 1,
      status: 'ok',
      map_html: html,
      dropped_count: 6,
      raw_output: null,
      guard_log_id: guardLogId,
    });
    const map = JSON.parse(row.map_json);
    expect(map.nodes.map((n) => n.id)).not.toContain('ghost');
    expect(map.computed.nodes.users.reach).toBe(2);
    const lock = JSON.parse(row.lock_json);
    expect(lock).toEqual(buildLock(db, COMMIT_A, { excluded: ['vendor/'], worktree_dirty: true, generated_at: lock.generated_at }));
    expect(lock.fingerprints.vendor).toBeUndefined();
    const validation = JSON.parse(row.validation_json);
    expect(validation.droppedCount).toBe(6);
    expect(validation.html).toMatchObject({ stored: true });
    expect(validation.coverage.uncovered).toHaveLength(2);
  });

  it('does not store HTML over 2 MB and notes it in validation', () => {
    const big = `<p>${'x'.repeat(CODEMAP_MAX_HTML_BYTES)}</p>`;
    const res = storeCodemapRun(db, output(replyOf(fixtureMap(COMMIT_A), big)), { now });
    expect(res.ok).toBe(true);
    const [row] = rows();
    expect(row.map_html).toBeNull();
    expect(JSON.parse(row.validation_json).html).toMatchObject({ stored: false, reason: expect.stringMatching(/2 MB/) });
  });

  it('notes a missing HTML block', () => {
    storeCodemapRun(db, output(`<<<CODEMAP_JSON\n${JSON.stringify(fixtureMap(COMMIT_A))}\nCODEMAP_JSON>>>`), { now });
    const [row] = rows();
    expect(row.status).toBe('ok');
    expect(row.map_html).toBeNull();
    expect(JSON.parse(row.validation_json).html).toMatchObject({ stored: false, reason: expect.stringMatching(/missing/i) });
  });

  it('stores a failed row with the parse error and the raw output when the JSON block is missing or broken', () => {
    const raw = 'I could not finish the map.';
    const res = storeCodemapRun(db, output(raw), { now });
    expect(res).toMatchObject({ ok: false, status: 'failed', code: 'parse_failed', message: expect.stringMatching(/CODEMAP_JSON/) });
    const broken = '<<<CODEMAP_JSON\n{"nodes": [}\nCODEMAP_JSON>>>';
    storeCodemapRun(db, output(broken), { now });
    const [a, b] = rows();
    expect(a).toMatchObject({ status: 'failed', raw_output: raw, map_html: null, guard_log_id: guardLogId, duration_ms: 123_456 });
    expect(JSON.parse(a.validation_json).error).toMatch(/CODEMAP_JSON/);
    expect(b).toMatchObject({ status: 'failed', raw_output: broken });
    expect(JSON.parse(b.validation_json).error).toMatch(/JSON/);
  });

  it('stores a failed row when the JSON does not match the schema', () => {
    const map = fixtureMap(COMMIT_A);
    map.edges[0].type = 'uses';
    const res = storeCodemapRun(db, output(replyOf(map)), { now });
    expect(res).toMatchObject({ ok: false, code: 'schema_failed' });
    const [row] = rows();
    expect(row.status).toBe('failed');
    expect(JSON.parse(row.validation_json).schemaErrors.join('\n')).toMatch(/edges\[0\]\.type/);
  });
});

describe('latest maps and the window.CODEMAP data', () => {
  it('returns the latest ok row, plus the latest failed run only when it is newer', () => {
    storeCodemapRun(db, output('broken one'), { now });
    storeCodemapRun(db, output(replyOf(fixtureMap(COMMIT_A))), { now });
    let latest = getLatestCodeMaps(db);
    expect(latest.map).toMatchObject({ status: 'ok', mode: 'full', guardLogId, durationMs: 123_456, worktreeDirty: true, droppedCount: 6 });
    expect(latest.map.rawOutput).toBeNull();
    expect(latest.failed).toBeNull();
    storeCodemapRun(db, output('broken two', { mode: 'update' }), { now });
    latest = getLatestCodeMaps(db);
    expect(latest.map.status).toBe('ok');
    expect(latest.failed).toMatchObject({ status: 'failed', mode: 'update', rawOutput: 'broken two', validation: { error: expect.any(String) } });
  });

  it('carries the validated map and the computed object for window.CODEMAP', () => {
    storeCodemapRun(db, output(replyOf(fixtureMap(COMMIT_A))), { now });
    const { map } = getLatestCodeMaps(db);
    const data = codemapWindowData(map);
    expect(data.nodes.map((n) => n.id)).toEqual(['entry', 'routes', 'users', 'data', 'fmt', 'cli', 'lib']);
    expect(data.computed.nodes.users).toMatchObject({ reach: 2, chokepoints: 1, testedShare: 1 });
    expect(data.computed.edges.length).toBe(data.edges.length);
    expect(data.computed.flows.startup.anchor).toBe('anchored');
  });
});

describe('codemap:latest and codemap:stale (AC10)', () => {
  const settings = () => createProviderSettingsStore({ store: { get: (_k, d) => d, set: () => {} } });
  function handlers(extra = {}) {
    return createCodemapHandlers({
      currentRepo: () => ({ repoId: 'r1', path: t.repoPath, headSha: COMMIT_A, name: 'demo' }),
      readDb: (fn) => fn(db),
      writeDb: (_repo, fn) => fn(db),
      detectClis: async () => [{ id: 'cli:claude', displayName: 'Claude Code', installed: true }],
      providerSettings: settings(),
      guardSettings: { getGuardSettings: () => ({ keepFullSentText: false }) },
      getExclusions: () => ['vendor/'],
      gitState: async () => ({ headSha: COMMIT_A, dirty: false }),
      now: () => 1_700_000_000_000,
      ...extra,
    });
  }

  it('names the channels', () => {
    expect(IPC.CODEMAP_LATEST).toBe('codemap:latest');
    expect(IPC.CODEMAP_STALE).toBe('codemap:stale');
  });

  it('latest answers no map before a run, then the latest ok row and a newer failed run', () => {
    const h = handlers();
    expect(h.latest()).toEqual({ ok: true, map: null, failed: null });
    storeCodemapRun(db, output(replyOf(fixtureMap(COMMIT_A))), { now });
    storeCodemapRun(db, output('nope'), { now });
    const res = h.latest();
    expect(res.ok).toBe(true);
    expect(res.map).toMatchObject({ status: 'ok', map: expect.objectContaining({ computed: expect.any(Object) }) });
    expect(res.failed).toMatchObject({ status: 'failed', rawOutput: 'nope' });
  });

  it('stale lists the changed, added and removed modules against the current snapshot', () => {
    const h = handlers();
    expect(h.stale()).toMatchObject({ ok: true, hasMap: false, stale: null, isStale: false });
    storeCodemapRun(db, output(replyOf(fixtureMap(COMMIT_A))), { now });
    expect(h.stale()).toMatchObject({ ok: true, hasMap: true, isStale: false, stale: { changed: [], added: [], removed: [] } });
    const row = db.prepare("SELECT id, lock_json FROM ai_code_map WHERE status = 'ok'").get();
    const lock = JSON.parse(row.lock_json);
    lock.fingerprints.src = 'old';
    lock.fingerprints.gone = 'x';
    delete lock.fingerprints.lib;
    db.prepare('UPDATE ai_code_map SET lock_json = ? WHERE id = ?').run(JSON.stringify(lock), row.id);
    expect(h.stale()).toMatchObject({ ok: true, hasMap: true, mapId: row.id, isStale: true, stale: { changed: ['src'], added: ['lib'], removed: ['gone'] } });
  });

  it('stores a finished run by default and reports it done', async () => {
    const reply = replyOf(fixtureMap(COMMIT_A));
    const stub = stubSpawn((child) => child.finish(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: reply })}\n`, 0));
    const h = handlers({
      run: { spawn: stub.spawn, findCli: installedAt('/usr/local/bin/claude'), platform: 'linux', processKill: () => {}, env: { PATH: '/usr/bin' } },
    });
    expect(await h.start({})).toMatchObject({ ok: true });
    await h.whenIdle();
    expect(h.status().run).toMatchObject({ state: 'done', result: { ok: true, status: 'ok', droppedCount: 6 } });
    const [row] = rows();
    expect(row).toMatchObject({ status: 'ok', mode: 'full', provider: 'cli:claude' });
    expect(row.guard_log_id).toBe(db.prepare("SELECT max(id) AS id FROM guard_log WHERE request_kind = 'codemap'").get().id);
  });

  it('reports a failed run when the reply has no JSON block', async () => {
    const stub = stubSpawn((child) => child.finish(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'sorry' })}\n`, 0));
    const h = handlers({
      run: { spawn: stub.spawn, findCli: installedAt('/usr/local/bin/claude'), platform: 'linux', processKill: () => {}, env: { PATH: '/usr/bin' } },
    });
    await h.start({});
    await h.whenIdle();
    expect(h.status().run).toMatchObject({ state: 'failed', code: 'parse_failed' });
    expect(rows()[0]).toMatchObject({ status: 'failed', raw_output: 'sorry' });
  });

  it('answers a failure instead of throwing when the database cannot be read', () => {
    const h = handlers({ readDb: vi.fn(() => { throw new Error('locked'); }) });
    expect(h.latest()).toMatchObject({ ok: false, code: 'read_failed' });
    expect(h.stale()).toMatchObject({ ok: false, code: 'read_failed' });
  });
});
