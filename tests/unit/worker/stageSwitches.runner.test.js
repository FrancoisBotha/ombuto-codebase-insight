// Per-repo stage switches in the worker (PIPE-004, epic 32 FR-189, NFR-063):
// the stage runner reads `stages` from START_RUN, skips a switched-off stage
// with "Off for this repo" without running it (so its delete-then-insert step
// never runs), carries commit-keyed results forward to a new commit before
// Load reporting, and records pipeline_run.stage_switches.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { depsSecretsStage, runDepsSecrets } from '../../../src/worker/stages/depsSecrets.js';
import { OFF_FOR_REPO_REASON, NEEDS_HISTORY_REASON } from '../../../src/shared/pipeline/stageSwitches.js';
import { getRunStatus } from '../../../src/main/queries/repoQueries.js';
import { openInsightDb, insightDbPath, repoId, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { makeTempDb, seedCommit, seedHistory, seedBlame, fakeBlobSha, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';

const COMMIT_C = 'c'.repeat(40);
const FIX = path.resolve(__dirname, '../../fixtures/lockfiles');
const read = (rel) => fs.readFileSync(path.join(FIX, rel), 'utf8');
const AWS_KEY = ['AKIA', 'IOSFODNN7', 'EXAMPLE'].join('');

const LOCK_FILES = [
  { path: 'package.json', content: read('npm/package.json') },
  { path: 'package-lock.json', content: read('npm/package-lock.json') },
  { path: 'crates/demo/Cargo.toml', content: read('cargo/Cargo.toml') },
  { path: 'crates/demo/Cargo.lock', content: read('cargo/Cargo.lock') },
  { path: 'src/config.js', content: `export const key = '${AWS_KEY}';\n` },
];

const stageById = (id) => STAGES.find((s) => s.id === id);

describe('stage switches in the stage runner (PIPE-004)', () => {
  let t;
  let db;
  let events;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    events = [];
  });

  afterEach(() => {
    vi.restoreAllMocks();
    t.cleanup();
  });

  const run = ({ commitSha = COMMIT_A, stages, switches, requestAi = null, ...extra }) =>
    runPipeline({
      db,
      stages,
      post: (e) => events.push(e),
      requestAi,
      retention: false,
      startRun: {
        repoPath: t.repoPath,
        repoId: 'r'.repeat(32),
        headSha: commitSha,
        branch: 'main',
        ...(switches === undefined ? {} : { stages: switches }),
        ...extra,
      },
    });
  const stageRow = (runId, stage) =>
    db.prepare('SELECT status, error, rows_written FROM pipeline_stage WHERE run_id = ? AND stage = ?').get(runId, stage);
  const switchesOf = (runId) => JSON.parse(db.prepare('SELECT stage_switches FROM pipeline_run WHERE id = ?').get(runId).stage_switches);
  const fake = (id, rows = 1) => ({ id, label: id, run: vi.fn(() => rows) });
  const allFakes = () =>
    ['extract_files', 'extract_history', 'extract_blame', 'transform', 'deps_secrets', 'load_reporting', 'ai_enrichment', 'embed_code'].map(
      (id) => fake(id),
    );

  describe('reading `stages` from START_RUN', () => {
    it('runs every stage when `stages` is missing (all on) and records each switch as ran', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [], runStatus: null });
      const stages = allFakes();
      const result = run({ stages, moduleSummaries: true, semanticSearch: true });
      expect(result.status).toBe('done');
      for (const s of stages) expect(s.run).toHaveBeenCalledTimes(1);
      const switches = switchesOf(result.runId);
      expect(Object.keys(switches).sort()).toEqual(
        ['ai_enrichment', 'dependencies', 'embed_code', 'extract_blame', 'extract_history', 'secret_scan'].sort(),
      );
      for (const v of Object.values(switches)) expect(v).toEqual({ state: 'ran', fromCommit: null });
    });

    it.each(['extract_history', 'extract_blame', 'ai_enrichment', 'embed_code'])(
      'records %s as skipped with "Off for this repo" without calling its run',
      (id) => {
        seedCommit(db, { commitSha: COMMIT_A, files: [], runStatus: null });
        const stages = allFakes();
        const result = run({ stages, switches: { [id]: false }, moduleSummaries: true, semanticSearch: true });
        expect(result.status).toBe('done');
        expect(stages.find((s) => s.id === id).run).not.toHaveBeenCalled();
        expect(stageRow(result.runId, id)).toMatchObject({ status: 'skipped', error: OFF_FOR_REPO_REASON });
        const skipped = events.find((e) => e.type === WORKER_MSG.STAGE_SKIPPED && e.stage === id);
        expect(skipped.reason).toBe(OFF_FOR_REPO_REASON);
        expect(switchesOf(result.runId)[id].state).toBe('off');
        // Extract blame needs Extract history, so it goes off with it.
        const alsoOff = id === 'extract_history' ? ['extract_blame'] : [];
        for (const s of stages.filter((x) => x.id !== id && !alsoOff.includes(x.id))) expect(s.run).toHaveBeenCalledTimes(1);
      },
    );

    it('skips Extract blame with "Needs Extract history" when Extract history is off', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [], runStatus: null });
      const stages = allFakes();
      const result = run({ stages, switches: { extract_history: false } });
      expect(stages[2].run).not.toHaveBeenCalled();
      expect(stageRow(result.runId, 'extract_blame')).toMatchObject({ status: 'skipped', error: NEEDS_HISTORY_REASON });
    });

    it('skips deps_secrets entirely only when both Dependencies and Secret scan are off', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [], runStatus: null });
      const both = allFakes();
      const r1 = run({ stages: both, switches: { dependencies: false, secret_scan: false } });
      expect(both[4].run).not.toHaveBeenCalled();
      expect(stageRow(r1.runId, 'deps_secrets')).toMatchObject({ status: 'skipped', error: OFF_FOR_REPO_REASON });

      const one = allFakes();
      run({ stages: one, switches: { dependencies: false } });
      expect(one[4].run).toHaveBeenCalledTimes(1);
      const ctx = one[4].run.mock.calls[0][0];
      expect(ctx.dependenciesSwitch).toBe(false);
      expect(ctx.secretScanSwitch).toBe(true);
    });

    it('leaves a stage that is off in Settings to its own behaviour and records off_global', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [], runStatus: null });
      const stages = allFakes();
      const result = run({ stages, switches: { embed_code: false }, semanticSearch: false, secretScan: false });
      // The global setting wins: the stage runs as today and skips itself.
      expect(stages[7].run).toHaveBeenCalledTimes(1);
      const switches = switchesOf(result.runId);
      expect(switches.embed_code).toEqual({ state: 'off_global', fromCommit: null });
      expect(switches.secret_scan).toEqual({ state: 'off_global', fromCommit: null });
      expect(switches.ai_enrichment.state).toBe('off_global');
      const ctx = stages[4].run.mock.calls[0][0];
      expect(ctx.secretScan).toBe(false);
      expect(ctx.secretScanSwitch).toBe(true);
    });

    it('rejects a `stages` value that is not an object', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [], runStatus: null });
      expect(() => run({ stages: allFakes(), switches: ['embed_code'] })).toThrow(/stages/);
    });
  });

  describe('pipeline_run.stage_switches', () => {
    it("is '{}' on runs written without it (old runs: all ran)", () => {
      const { runId } = seedCommit(db, { commitSha: COMMIT_A, files: [] });
      expect(db.prepare('SELECT stage_switches FROM pipeline_run WHERE id = ?').get(runId).stage_switches).toBe('{}');
    });

    it('getRunStatus returns stageSwitches for the renderer, {} for old runs', () => {
      const { runId } = seedCommit(db, { commitSha: COMMIT_A, files: [] });
      expect(getRunStatus(db, runId).stageSwitches).toEqual({});
      seedCommit(db, { commitSha: COMMIT_B, files: [], runStatus: null });
      const result = run({ commitSha: COMMIT_B, stages: allFakes(), switches: { embed_code: false }, semanticSearch: true });
      const status = getRunStatus(db);
      expect(status.runId).toBe(result.runId);
      expect(status.stageSwitches.embed_code).toEqual({ state: 'off', fromCommit: null });
      expect(status.stageSwitches.extract_history).toEqual({ state: 'ran', fromCommit: null });
    });

    it('records fromCommit on an off switch as the newest commit that ran the stage', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [], runStatus: null });
      run({ commitSha: COMMIT_A, stages: allFakes(), semanticSearch: true });
      seedCommit(db, { commitSha: COMMIT_B, files: [], runStatus: null });
      const result = run({ commitSha: COMMIT_B, stages: allFakes(), switches: { embed_code: false }, semanticSearch: true });
      expect(switchesOf(result.runId).embed_code).toEqual({ state: 'off', fromCommit: COMMIT_A });
    });
  });

  describe('a run with each switch off leaves that stage\'s existing rows unchanged (NFR-063)', () => {
    const snapshot = (table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();

    it('extract_history: raw_commit, raw_author and raw_commit_file are unchanged', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'a.js', content: 'x\n' }], runStatus: null });
      seedHistory(db, [{ sha: COMMIT_A, committedAt: 1_700_000_000, subject: 'init', files: [{ path: 'a.js', added: 1 }] }]);
      const before = ['raw_commit', 'raw_author', 'raw_commit_file'].map(snapshot);
      const stage = { ...stageById('extract_history'), run: vi.fn(stageById('extract_history').run) };
      const result = run({ stages: [stage], switches: { extract_history: false } });
      expect(stage.run).not.toHaveBeenCalled();
      expect(stageRow(result.runId, 'extract_history').error).toBe(OFF_FOR_REPO_REASON);
      expect(['raw_commit', 'raw_author', 'raw_commit_file'].map(snapshot)).toEqual(before);
    });

    it('extract_blame: raw_blame_range is unchanged', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'a.js', content: 'x\ny\n' }], runStatus: null });
      seedHistory(db, [{ sha: COMMIT_A, committedAt: 1_700_000_000, subject: 'init' }]);
      seedBlame(db, COMMIT_A, 'a.js', [{ start: 1, count: 2, sha: COMMIT_A }]);
      const before = snapshot('raw_blame_range');
      const stage = { ...stageById('extract_blame'), run: vi.fn(stageById('extract_blame').run) };
      const result = run({ stages: [stage], switches: { extract_blame: false } });
      expect(stage.run).not.toHaveBeenCalled();
      expect(stageRow(result.runId, 'extract_blame').error).toBe(OFF_FOR_REPO_REASON);
      expect(snapshot('raw_blame_range')).toEqual(before);
      expect(before).toHaveLength(1);
    });

    it('dependencies: metric_dependency and metric_dependency_advisory are unchanged; the secret part still runs', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
      run({ stages: [depsSecretsStage] });
      const deps = snapshot('metric_dependency');
      expect(deps.length).toBeGreaterThan(0);
      // Tamper so a re-run of the dependency part would be visible.
      db.prepare("UPDATE metric_dependency SET license = 'marker'").run();
      const before = [snapshot('metric_dependency'), snapshot('metric_dependency_advisory'), snapshot('raw_lockfile')];
      db.prepare('DELETE FROM metric_secret_finding').run();
      const result = run({ stages: [depsSecretsStage], switches: { dependencies: false } });
      expect(stageRow(result.runId, 'deps_secrets').status).toBe('done');
      expect([snapshot('metric_dependency'), snapshot('metric_dependency_advisory'), snapshot('raw_lockfile')]).toEqual(before);
      expect(snapshot('metric_secret_finding').length).toBeGreaterThan(0);
    });

    it('secret_scan: metric_secret_finding is unchanged; the dependency part still runs', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
      run({ stages: [depsSecretsStage] });
      const before = snapshot('metric_secret_finding');
      expect(before.length).toBeGreaterThan(0);
      db.prepare('DELETE FROM metric_dependency').run();
      const result = run({ stages: [depsSecretsStage], switches: { secret_scan: false } });
      expect(stageRow(result.runId, 'deps_secrets').status).toBe('done');
      expect(snapshot('metric_secret_finding')).toEqual(before);
      expect(snapshot('metric_dependency').length).toBeGreaterThan(0);
    });

    it('ai_enrichment: ai_module_summary is unchanged and no AI request is made', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', content: 'x\n' }], runStatus: null });
      db.prepare(
        "INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, bus_factor) VALUES (?, 'src', 1, 1, 0, 0, 0)",
      ).run(COMMIT_A);
      db.prepare(
        "INSERT INTO ai_module_summary (commit_sha, module_path, provider, model, created_at, summary_md) VALUES (?, 'src', 'ollama', 'm', 1, 'old')",
      ).run(COMMIT_A);
      const before = snapshot('ai_module_summary');
      const requestAi = vi.fn(async () => ({ ok: true, summary: 'new' }));
      const stage = { ...stageById('ai_enrichment'), run: vi.fn(stageById('ai_enrichment').run) };
      const result = run({ stages: [stage], switches: { ai_enrichment: false }, moduleSummaries: true, requestAi });
      expect(result.status).toBe('done');
      expect(stage.run).not.toHaveBeenCalled();
      expect(requestAi).not.toHaveBeenCalled();
      expect(stageRow(result.runId, 'ai_enrichment').error).toBe(OFF_FOR_REPO_REASON);
      expect(snapshot('ai_module_summary')).toEqual(before);
    });

    it('embed_code: no raw_code_chunk row is deleted or added and no embed request is made', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', content: 'export const a = 1;\n' }], runStatus: null });
      const blob = fakeBlobSha(`${COMMIT_A}:src/a.js`);
      db.prepare(
        "INSERT INTO raw_code_chunk (blob_sha, path, start_line, end_line, chunk_kind, model_id, dimensions, vector) VALUES (?, 'src/a.js', 1, 1, 'window', 'old-model', 2, ?)",
      ).run(blob, Buffer.alloc(8));
      const before = snapshot('raw_code_chunk');
      const requestAi = vi.fn(async () => ({ ok: true, vectors: [] }));
      const stage = { ...stageById('embed_code'), run: vi.fn(stageById('embed_code').run) };
      const result = run({
        stages: [stage],
        switches: { embed_code: false },
        semanticSearch: true,
        embeddingModel: { id: 'new-model', dimensions: 2 },
        requestAi,
      });
      expect(result.status).toBe('done');
      expect(stage.run).not.toHaveBeenCalled();
      expect(requestAi).not.toHaveBeenCalled();
      expect(stageRow(result.runId, 'embed_code').error).toBe(OFF_FOR_REPO_REASON);
      expect(snapshot('raw_code_chunk')).toEqual(before);
    });
  });

  describe('carry-forward of commit-keyed results', () => {
    const depsAt = (sha) =>
      db
        .prepare('SELECT * FROM metric_dependency WHERE commit_sha = ? ORDER BY lockfile_path, package, version')
        .all(sha)
        .map(({ commit_sha: _c, ...rest }) => rest);
    const advisoriesAt = (sha) =>
      db
        .prepare('SELECT ecosystem, package, version, advisory_id FROM metric_dependency_advisory WHERE commit_sha = ? ORDER BY 1, 2, 3, 4')
        .all(sha);
    const findingsAt = (sha) =>
      db.prepare('SELECT path, line, rule_id, masked_preview, entropy, first_seen_sha FROM metric_secret_finding WHERE commit_sha = ? ORDER BY path, line').all(sha);
    const summariesAt = (sha) =>
      db.prepare('SELECT module_path, provider, model, created_at, summary_md FROM ai_module_summary WHERE commit_sha = ? ORDER BY module_path').all(sha);

    it('a run at a new commit with Dependencies off yields the previous commit\'s dependency rows at the new commit', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
      const first = run({ commitSha: COMMIT_A, stages: [depsSecretsStage] });
      expect(first.status).toBe('done');
      const atA = depsAt(COMMIT_A);
      expect(atA.length).toBeGreaterThan(0);
      // Seed an advisory on one of A's packages so the advisory table carries too.
      const dep = atA[0];
      db.prepare(
        "INSERT INTO raw_advisory (id, ecosystem, package, summary, severity, affected, fetched_at) VALUES ('GHSA-test', ?, ?, 's', 'high', '[]', 1)",
      ).run(dep.ecosystem, dep.package);
      db.prepare('INSERT INTO metric_dependency_advisory (commit_sha, ecosystem, package, version, advisory_id) VALUES (?, ?, ?, ?, ?)').run(
        COMMIT_A,
        dep.ecosystem,
        dep.package,
        dep.version,
        'GHSA-test',
      );

      seedCommit(db, { commitSha: COMMIT_B, files: LOCK_FILES.map((f) => ({ ...f, sha: fakeBlobSha(`${COMMIT_A}:${f.path}`) })), runStatus: null });
      const second = run({ commitSha: COMMIT_B, stages: [depsSecretsStage], switches: { dependencies: false } });
      expect(second.status).toBe('done');
      expect(depsAt(COMMIT_B)).toEqual(atA);
      expect(advisoriesAt(COMMIT_B)).toEqual(advisoriesAt(COMMIT_A));
      expect(depsAt(COMMIT_A)).toEqual(atA);
      expect(switchesOf(second.runId).dependencies).toEqual({ state: 'carried', fromCommit: COMMIT_A });
      expect(second.carryForward.copied.metric_dependency).toBe(atA.length);
    });

    it('copies before Load reporting runs, so the report sees the carried rows', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
      run({ commitSha: COMMIT_A, stages: [depsSecretsStage] });
      seedCommit(db, { commitSha: COMMIT_B, files: LOCK_FILES, runStatus: null });
      let seen = null;
      const loadReporting = {
        id: 'load_reporting',
        label: 'Load reporting',
        run: (ctx) => {
          seen = ctx.db.prepare('SELECT count(*) AS n FROM metric_dependency WHERE commit_sha = ?').get(ctx.commitSha).n;
          return 0;
        },
      };
      run({ commitSha: COMMIT_B, stages: [depsSecretsStage, loadReporting], switches: { dependencies: false, secret_scan: false } });
      expect(seen).toBe(depsAt(COMMIT_A).length);
      expect(seen).toBeGreaterThan(0);
    });

    it('drops secret findings whose file is gone, dependencies whose lockfile is gone and summaries whose module is gone', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
      run({ commitSha: COMMIT_A, stages: [depsSecretsStage], moduleSummaries: true });
      db.prepare(
        "INSERT INTO metric_secret_finding (commit_sha, path, line, rule_id, masked_preview) VALUES (?, 'gone.env', 1, 'generic', '****')",
      ).run(COMMIT_A);
      const insModule = db.prepare(
        'INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, bus_factor) VALUES (?, ?, 1, 1, 0, 0, 0)',
      );
      const insSummary = db.prepare(
        "INSERT INTO ai_module_summary (commit_sha, module_path, provider, model, created_at, summary_md) VALUES (?, ?, 'ollama', 'm', 7, ?)",
      );
      insModule.run(COMMIT_A, 'src');
      insModule.run(COMMIT_A, 'old');
      insSummary.run(COMMIT_A, 'src', 'kept');
      insSummary.run(COMMIT_A, 'old', 'dropped');
      // Mark A's ai_enrichment as done, as a real summarising run would.
      db.prepare("UPDATE pipeline_stage SET status = 'done' WHERE stage = 'ai_enrichment'").run();
      db.prepare("INSERT OR IGNORE INTO pipeline_stage (run_id, stage, status) SELECT id, 'ai_enrichment', 'done' FROM pipeline_run WHERE commit_sha = ?").run(COMMIT_A);

      // B no longer has the Cargo lockfile or gone.env, and has no 'old' module.
      const kept = LOCK_FILES.filter((f) => !f.path.startsWith('crates/'));
      seedCommit(db, { commitSha: COMMIT_B, files: kept, runStatus: null });
      insModule.run(COMMIT_B, 'src');
      const result = run({
        commitSha: COMMIT_B,
        stages: [depsSecretsStage],
        switches: { dependencies: false, secret_scan: false, ai_enrichment: false },
        moduleSummaries: true,
      });
      expect(result.status).toBe('done');
      const lockfilesAtB = new Set(depsAt(COMMIT_B).map((d) => d.lockfile_path));
      expect(lockfilesAtB).toEqual(new Set(['package-lock.json']));
      expect(depsAt(COMMIT_A).some((d) => d.lockfile_path === 'crates/demo/Cargo.lock')).toBe(true);
      expect(findingsAt(COMMIT_B).map((f) => f.path)).toEqual(['src/config.js']);
      expect(findingsAt(COMMIT_B)[0]).toEqual(findingsAt(COMMIT_A).find((f) => f.path === 'src/config.js'));
      expect(summariesAt(COMMIT_B)).toEqual([{ module_path: 'src', provider: 'ollama', model: 'm', created_at: 7, summary_md: 'kept' }]);
      const switches = switchesOf(result.runId);
      expect(switches.secret_scan).toEqual({ state: 'carried', fromCommit: COMMIT_A });
      expect(switches.ai_enrichment).toEqual({ state: 'carried', fromCommit: COMMIT_A });
    });

    it('carries nothing and raises no error when the stage has never run for this repo', () => {
      seedCommit(db, { commitSha: COMMIT_B, files: LOCK_FILES, runStatus: null });
      const result = run({
        commitSha: COMMIT_B,
        stages: [depsSecretsStage],
        switches: { dependencies: false, secret_scan: false, ai_enrichment: false },
        moduleSummaries: true,
      });
      expect(result.status).toBe('done');
      expect(depsAt(COMMIT_B)).toEqual([]);
      expect(findingsAt(COMMIT_B)).toEqual([]);
      expect(summariesAt(COMMIT_B)).toEqual([]);
      const switches = switchesOf(result.runId);
      expect(switches.dependencies).toEqual({ state: 'off', fromCommit: null });
      expect(switches.secret_scan).toEqual({ state: 'off', fromCommit: null });
      expect(switches.ai_enrichment).toEqual({ state: 'off', fromCommit: null });
    });

    it('keeps the origin commit through a chain of carried runs', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
      run({ commitSha: COMMIT_A, stages: [depsSecretsStage] });
      seedCommit(db, { commitSha: COMMIT_B, files: LOCK_FILES, runStatus: null });
      run({ commitSha: COMMIT_B, stages: [depsSecretsStage], switches: { dependencies: false } });
      seedCommit(db, { commitSha: COMMIT_C, files: LOCK_FILES, runStatus: null });
      const third = run({ commitSha: COMMIT_C, stages: [depsSecretsStage], switches: { dependencies: false } });
      expect(switchesOf(third.runId).dependencies).toEqual({ state: 'carried', fromCommit: COMMIT_A });
      expect(depsAt(COMMIT_C).length).toBe(depsAt(COMMIT_A).length);
    });

    it('re-running the same commit with the switch off keeps its own rows and copies nothing', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
      run({ commitSha: COMMIT_A, stages: [depsSecretsStage] });
      const before = depsAt(COMMIT_A);
      const again = run({ commitSha: COMMIT_A, stages: [depsSecretsStage], switches: { dependencies: false } });
      expect(depsAt(COMMIT_A)).toEqual(before);
      expect(switchesOf(again.runId).dependencies).toEqual({ state: 'off', fromCommit: COMMIT_A });
      expect(again.carryForward.copied.metric_dependency ?? 0).toBe(0);
    });

    it('does not carry a stage that is off in Settings (the global switch keeps its behaviour)', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
      run({ commitSha: COMMIT_A, stages: [depsSecretsStage] });
      expect(findingsAt(COMMIT_A).length).toBeGreaterThan(0);
      seedCommit(db, { commitSha: COMMIT_B, files: LOCK_FILES, runStatus: null });
      const result = run({ commitSha: COMMIT_B, stages: [depsSecretsStage], secretScan: false });
      expect(findingsAt(COMMIT_B)).toEqual([]);
      expect(switchesOf(result.runId).secret_scan).toEqual({ state: 'off_global', fromCommit: null });
    });
  });
});

describe('deps_secrets part flags (PIPE-004)', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
  });
  afterEach(() => t.cleanup());

  const ctxFor = (extra = {}) => ({ db: t.db, commitSha: COMMIT_A, ...extra });
  const count = (table) => t.db.prepare(`SELECT count(*) AS n FROM ${table} WHERE commit_sha = ?`).get(COMMIT_A).n;

  it('skips (does not clear) the dependency part when dependenciesSwitch is false', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
    t.db.transaction(() => runDepsSecrets(ctxFor()))();
    const deps = count('metric_dependency');
    expect(deps).toBeGreaterThan(0);
    t.db.prepare('DELETE FROM raw_lockfile').run();
    t.db.transaction(() => runDepsSecrets(ctxFor({ dependenciesSwitch: false })))();
    expect(count('metric_dependency')).toBe(deps);
    expect(t.db.prepare('SELECT count(*) AS n FROM raw_lockfile').get().n).toBe(0);
  });

  it('skips (does not clear) the secret part when secretScanSwitch is false', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
    t.db.transaction(() => runDepsSecrets(ctxFor()))();
    expect(count('metric_secret_finding')).toBeGreaterThan(0);
    // A marker row a re-scan would delete.
    t.db
      .prepare("INSERT INTO metric_secret_finding (commit_sha, path, line, rule_id, masked_preview) VALUES (?, 'marker.txt', 1, 'generic', '****')")
      .run(COMMIT_A);
    const findings = count('metric_secret_finding');
    t.db.transaction(() => runDepsSecrets(ctxFor({ secretScanSwitch: false })))();
    expect(count('metric_secret_finding')).toBe(findings);
  });

  it('keeps the global secretScan === false behaviour: the commit\'s findings are cleared', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: LOCK_FILES, runStatus: null });
    t.db.transaction(() => runDepsSecrets(ctxFor()))();
    expect(count('metric_secret_finding')).toBeGreaterThan(0);
    t.db.transaction(() => runDepsSecrets(ctxFor({ secretScan: false })))();
    expect(count('metric_secret_finding')).toBe(0);
  });
});

describe('pipeline_run.stage_switches migration (PIPE-004)', () => {
  it('adds the column in place to a version-29 database and keeps its runs, which read as {}', () => {
    const t = makeTempDb();
    try {
      const { runId } = seedCommit(t.db, { commitSha: COMMIT_A, files: [] });
      t.db.exec('ALTER TABLE pipeline_run DROP COLUMN stage_switches');
      t.db.prepare("UPDATE schema_meta SET value = '29' WHERE key = 'schema_version'").run();
      t.db.close();
      const file = insightDbPath(repoId(t.repoPath), { userDataPath: t.userDataPath });
      const check = new Database(file, { readonly: true });
      expect(check.prepare('SELECT * FROM pipeline_run').get()).not.toHaveProperty('stage_switches');
      check.close();

      const db = openInsightDb(t.repoPath, { userDataPath: t.userDataPath });
      try {
        expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value).toBe(String(SCHEMA_VERSION));
        expect(db.prepare('SELECT stage_switches FROM pipeline_run WHERE id = ?').get(runId).stage_switches).toBe('{}');
        expect(db.prepare('SELECT count(*) AS n FROM raw_snapshot').get().n).toBe(1);
      } finally {
        db.close();
      }
    } finally {
      t.cleanup();
    }
  });

  it('bumps SCHEMA_VERSION to 30 (later tickets bump it again)', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(30);
  });
});
