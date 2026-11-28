// AIEXP-002 (FR-079, Architecture §3 stage 6): the optional AI enrichment
// stage. It is registered last; with "Module summaries (LLM)" off it is
// skipped and no AI request is made; with it on it asks the main process for
// one summary per module through worker messages (the worker holds no keys
// and builds no provider clients); a failure never fails the run.
//
// The full-pipeline tests drive the real worker loop (attachWorker) over a
// small git repo with a fake parentPort that routes AI requests to the real
// main-side module summary service with a stubbed provider.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { attachWorker } from '../../../src/worker/pipeline.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { aiEnrichmentStage, AI_ENRICHMENT_STAGE_ID } from '../../../src/worker/stages/aiEnrichment.js';
import { createModuleSummaryService } from '../../../src/main/ai/moduleSummaries.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../main/queries/seedInsightDb.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');

/** A stubbed local provider: counts generate() calls. */
function stubProvider({ fail = () => false } = {}) {
  const calls = [];
  return {
    calls,
    describe: () => ({ provider: 'ollama', model: 'stub-model', badge: 'Local · Ollama' }),
    generate({ messages }) {
      calls.push(messages);
      const n = calls.length;
      const result = fail(messages)
        ? Promise.reject(new Error('stub provider failed'))
        : Promise.resolve({ text: `Summary ${n}.`, provider: 'ollama', model: 'stub-model', cancelled: false });
      result.catch(() => {});
      return {
        result,
        async *[Symbol.asyncIterator]() {
          yield (await result).text;
        },
      };
    },
  };
}

/** A fake parentPort whose AI requests are answered by a main-side handler, as workerManager does. */
class RoutingPort extends EventEmitter {
  constructor(onAiRequest) {
    super();
    this.posted = [];
    this.onAiRequest = onAiRequest;
  }
  postMessage(msg) {
    this.posted.push(msg);
    if (msg.type === WORKER_MSG.AI_REQUEST) {
      Promise.resolve(this.onAiRequest(msg)).then(
        (res) => this.send({ type: WORKER_MSG.AI_RESPONSE, requestId: msg.requestId, ...res }),
        (err) => this.send({ type: WORKER_MSG.AI_RESPONSE, requestId: msg.requestId, ok: false, error: err.message }),
      );
    }
  }
  send(msg) {
    this.emit('message', { data: msg });
  }
  types() {
    return this.posted.map((m) => m.type);
  }
  last(type) {
    return this.posted.filter((m) => m.type === type).at(-1);
  }
}

describe('ai_enrichment stage registration', () => {
  it('is registered after the existing stages, with a real run function', () => {
    const ids = STAGES.map((s) => s.id);
    // Last of the report stages; only the optional embed_code (SEMRET-004,
    // epic 16 NFR-029) runs after it.
    expect(ids.slice(-2)).toEqual(['ai_enrichment', 'embed_code']);
    expect(ids.indexOf('ai_enrichment')).toBeGreaterThan(ids.indexOf('load_reporting'));
    const stage = STAGES.at(-2);
    expect(stage).toBe(aiEnrichmentStage);
    expect(stage.id).toBe(AI_ENRICHMENT_STAGE_ID);
    expect(typeof stage.run).toBe('function');
  });
});

describe('ai_enrichment stage in a full pipeline run', () => {
  let userDataDir;
  let repoPath;
  let headSha;
  let provider;
  let service;
  let aiRequests;

  beforeEach(async () => {
    userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    const git = simpleGit(repoPath);
    await git.init();
    await git.addConfig('user.email', 'test@example.com');
    await git.addConfig('user.name', 'Test');
    fs.mkdirSync(path.join(repoPath, 'src'));
    fs.mkdirSync(path.join(repoPath, 'lib'));
    fs.writeFileSync(path.join(repoPath, 'src', 'a.js'), 'export function a() { return 1; }\n');
    fs.writeFileSync(path.join(repoPath, 'lib', 'b.js'), 'export const b = 2;\n');
    fs.writeFileSync(path.join(repoPath, 'README.md'), '# hi\n');
    await git.add('.');
    await git.commit('init');
    headSha = (await git.revparse(['HEAD'])).trim();

    provider = stubProvider();
    aiRequests = [];
    service = createModuleSummaryService({
      openDb: (p) => openInsightDb(p, { userDataPath: userDataDir }),
      resolveProvider: () => ({ ok: true, provider }),
      currentRepo: () => ({ path: repoPath, repoId: repoId(repoPath), headSha }),
    });
  });

  afterEach(() => {
    fs.rmSync(userDataDir, { recursive: true, force: true });
    fs.rmSync(repoPath, { recursive: true, force: true });
  });

  const startRun = (extra = {}) => ({
    type: WORKER_MSG.START_RUN,
    repoPath,
    repoId: repoId(repoPath),
    userDataDir,
    headSha,
    ...extra,
  });

  function makePort() {
    return new RoutingPort((msg) => {
      aiRequests.push(msg);
      return service.handleWorkerRequest(msg, { repoPath, repoId: repoId(repoPath), headSha });
    });
  }

  const finished = (port) =>
    vi.waitFor(
      () => {
        const t = port.types().at(-1);
        if (t !== WORKER_MSG.RUN_COMPLETED && t !== WORKER_MSG.RUN_FAILED) throw new Error('still running');
      },
      { timeout: 10_000, interval: 10 },
    );

  function readDb(fn) {
    const db = openInsightDb(repoPath, { userDataPath: userDataDir, readonly: true });
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  it('with the setting off (the default) the stage is skipped and no AI request or provider call is made', async () => {
    const port = makePort();
    attachWorker(port);
    port.send(startRun());
    await finished(port);

    expect(port.types().at(-1)).toBe(WORKER_MSG.RUN_COMPLETED);
    const skipped = port.posted.find((m) => m.type === WORKER_MSG.STAGE_SKIPPED && m.stage === 'ai_enrichment');
    expect(skipped).toBeTruthy();
    expect(skipped.reason).toMatch(/Module summaries \(LLM\)/);
    expect(port.posted.filter((m) => m.type === WORKER_MSG.AI_REQUEST)).toEqual([]);
    expect(aiRequests).toEqual([]);
    expect(provider.calls).toHaveLength(0);
    const row = readDb((db) => db.prepare("SELECT status FROM pipeline_stage WHERE stage = 'ai_enrichment'").get());
    expect(row.status).toBe('skipped');
  });

  it('an explicit moduleSummaries: false also makes zero provider calls', async () => {
    const port = makePort();
    attachWorker(port);
    port.send(startRun({ moduleSummaries: false }));
    await finished(port);
    expect(port.types().at(-1)).toBe(WORKER_MSG.RUN_COMPLETED);
    expect(provider.calls).toHaveLength(0);
  });

  it('with the setting on requests one summary per module through worker messages, and main writes them', async () => {
    const port = makePort();
    attachWorker(port);
    port.send(startRun({ moduleSummaries: true }));
    await finished(port);

    expect(port.types().at(-1)).toBe(WORKER_MSG.RUN_COMPLETED);
    const modules = readDb((db) =>
      db.prepare('SELECT module_path FROM metric_module WHERE commit_sha = ? ORDER BY module_path').all(headSha).map((r) => r.module_path),
    );
    expect(modules.length).toBeGreaterThanOrEqual(2);

    const requests = port.posted.filter((m) => m.type === WORKER_MSG.AI_REQUEST);
    expect(requests.map((r) => r.modulePath).sort()).toEqual([...modules].sort());
    for (const r of requests) {
      expect(r).toMatchObject({ kind: 'module_summary', commitSha: headSha, repoId: repoId(repoPath) });
      expect(typeof r.requestId).toBe('string');
    }
    expect(provider.calls).toHaveLength(modules.length);

    const done = port.posted.find((m) => m.type === WORKER_MSG.STAGE_COMPLETED && m.stage === 'ai_enrichment');
    expect(done).toMatchObject({ rowsWritten: modules.length, warning: null });

    const rows = readDb((db) => db.prepare('SELECT * FROM ai_module_summary ORDER BY module_path').all());
    expect(rows.map((r) => r.module_path)).toEqual(modules);
    for (const r of rows) {
      expect(r).toMatchObject({ commit_sha: headSha, provider: 'ollama', model: 'stub-model', guard_log_id: null });
      expect(r.summary_md).toMatch(/^Summary \d\.$/);
      expect(Number.isInteger(r.created_at)).toBe(true);
    }
    const stage = readDb((db) => db.prepare("SELECT status FROM pipeline_stage WHERE stage = 'ai_enrichment'").get());
    expect(stage.status).toBe('done');
  });

  it('reuses the summaries of the same commit on a second run (no new provider calls)', async () => {
    let port = makePort();
    attachWorker(port);
    port.send(startRun({ moduleSummaries: true }));
    await finished(port);
    const first = provider.calls.length;
    expect(first).toBeGreaterThan(0);

    port = makePort();
    attachWorker(port);
    port.send(startRun({ moduleSummaries: true }));
    await finished(port);
    expect(port.types().at(-1)).toBe(WORKER_MSG.RUN_COMPLETED);
    expect(provider.calls.length).toBe(first);
    const count = readDb((db) => db.prepare('SELECT COUNT(*) AS n FROM ai_module_summary').get().n);
    expect(count).toBe(first);
    const done = port.last(WORKER_MSG.STAGE_COMPLETED);
    expect(done).toMatchObject({ stage: 'ai_enrichment', rowsWritten: 0 });
  });

  it('a failed request is a stage warning and the run still completes', async () => {
    let n = 0;
    provider = stubProvider({ fail: () => ++n === 1 });
    const port = makePort();
    attachWorker(port);
    port.send(startRun({ moduleSummaries: true }));
    await finished(port);

    expect(port.types().at(-1)).toBe(WORKER_MSG.RUN_COMPLETED);
    const done = port.posted.find((m) => m.type === WORKER_MSG.STAGE_COMPLETED && m.stage === 'ai_enrichment');
    expect(done.warning).toMatch(/1 of \d+ module summar/);
    expect(done.warning).toMatch(/stub provider failed/);
    const run = readDb((db) => db.prepare('SELECT status FROM pipeline_run ORDER BY id DESC LIMIT 1').get());
    expect(run.status).toBe('done');
    const stage = readDb((db) => db.prepare("SELECT status, error FROM pipeline_stage WHERE stage = 'ai_enrichment'").get());
    expect(stage.status).toBe('done');
    expect(stage.error).toMatch(/stub provider failed/);
  });

  it('a main process that never answers or answers with an error is a warning, not a failed run', async () => {
    const port = new RoutingPort(() => ({ ok: false, error: 'The AI service is not available.' }));
    attachWorker(port);
    port.send(startRun({ moduleSummaries: true }));
    await finished(port);
    expect(port.types().at(-1)).toBe(WORKER_MSG.RUN_COMPLETED);
    expect(port.last(WORKER_MSG.STAGE_COMPLETED).warning).toMatch(/not available/);
  });
});

describe('ai_enrichment stage failures never fail the run', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: [], runStatus: null });
  });
  afterEach(() => t.cleanup());

  const startRun = (extra = {}) => ({ repoPath: t.repoPath, repoId: 'r1', headSha: COMMIT_A, ...extra });

  it('a stage that throws is recorded failed while the run is done', async () => {
    const events = [];
    const throwing = { ...aiEnrichmentStage, run: () => Promise.reject(new Error('enrichment exploded')) };
    const out = await runPipeline({
      db: t.db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: () => 0 }, throwing],
      post: (e) => events.push(e),
      startRun: startRun({ moduleSummaries: true }),
      requestAi: async () => ({ ok: true }),
    });
    expect(out.status).toBe('done');
    expect(out.stages.map((s) => s.status)).toEqual(['done', 'failed']);
    expect(events.map((e) => e.type)).toContain(WORKER_MSG.STAGE_FAILED);
    expect(events.at(-1).type).toBe(WORKER_MSG.RUN_COMPLETED);
    const stage = t.db.prepare("SELECT status, error FROM pipeline_stage WHERE stage = 'ai_enrichment'").get();
    expect(stage).toEqual({ status: 'failed', error: 'enrichment exploded' });
    expect(t.db.prepare('SELECT status FROM pipeline_run').get().status).toBe('done');
  });

  it('a synchronous throw from the stage also leaves the run done', () => {
    const throwing = {
      ...aiEnrichmentStage,
      run: () => {
        throw new Error('sync boom');
      },
    };
    const out = runPipeline({ db: t.db, stages: [throwing], startRun: startRun({ moduleSummaries: true }) });
    expect(out.status).toBe('done');
    expect(out.stages[0].status).toBe('failed');
  });

  it('with the setting on but no modules it requests nothing', async () => {
    const requestAi = vi.fn(async () => ({ ok: true }));
    const out = await runPipeline({ db: t.db, stages: [aiEnrichmentStage], startRun: startRun({ moduleSummaries: true }), requestAi });
    expect(out.status).toBe('done');
    expect(requestAi).not.toHaveBeenCalled();
  });

  it('with the setting off it returns synchronously as skipped and calls nothing', () => {
    const requestAi = vi.fn();
    const out = runPipeline({ db: t.db, stages: [aiEnrichmentStage], startRun: startRun(), requestAi });
    expect(typeof out.then).toBe('undefined');
    expect(out.stages[0].status).toBe('skipped');
    expect(requestAi).not.toHaveBeenCalled();
  });

  it('with the setting on requests each module with only its path and the run identity', async () => {
    t.db.prepare(
      `INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id)
       VALUES (?, ?, 1, 10, 0, 0, NULL, 0, NULL)`,
    ).run(COMMIT_A, 'src');
    const requestAi = vi.fn(async () => ({ ok: true, reused: false }));
    const out = await runPipeline({ db: t.db, stages: [aiEnrichmentStage], startRun: startRun({ moduleSummaries: true }), requestAi });
    expect(out.status).toBe('done');
    expect(requestAi).toHaveBeenCalledTimes(1);
    expect(requestAi.mock.calls[0][0]).toEqual({ kind: 'module_summary', modulePath: 'src', runId: out.runId, repoId: 'r1', commitSha: COMMIT_A });
  });
});

describe('the worker never holds API keys or constructs provider clients', () => {
  function sourceFiles(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return sourceFiles(p);
      return /\.m?js$/.test(e.name) ? [p] : [];
    });
  }

  // The one main-side module the worker may import: the shared anti-pattern
  // dismissal filter (epic 41 §7, XLAP-026: the quality score reads findings
  // through it, like every other consumer). It is pure SQL text and imports
  // only src/shared (and better-sqlite3 types), which the next test checks.
  const ALLOWED_MAIN_IMPORTS = new Set(['../../main/queries/antipatternDismissals.js']);
  const FORBIDDEN = /main\/|providers?\/|apiKeyStore|guardedSend|keytar|safeStorage|electron-store|^electron$|openai|anthropic/i;

  it('the dismissal filter the worker imports reaches no main, AI, key or settings module', () => {
    const text = fs.readFileSync(path.join(ROOT, 'src/main/queries/antipatternDismissals.js'), 'utf8');
    const specs = [...text.matchAll(/(?:from\s+|import\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1]);
    expect(specs.length).toBeGreaterThan(0);
    for (const spec of specs) expect(spec, spec).toMatch(/^(?:\.\.\/\.\.\/shared\/|better-sqlite3$)/);
  });

  it('no worker module imports the AI service, providers, key store, guard or settings stores', () => {
    const offenders = [];
    for (const file of sourceFiles(path.join(ROOT, 'src', 'worker'))) {
      const text = fs.readFileSync(file, 'utf8');
      for (const m of text.matchAll(/(?:from\s+|import\(\s*)['"]([^'"]+)['"]/g)) {
        const spec = m[1];
        if (ALLOWED_MAIN_IMPORTS.has(spec)) continue;
        if (FORBIDDEN.test(spec)) {
          offenders.push(`${path.relative(ROOT, file)}: ${spec}`);
        }
      }
      if (/\b(getKey|createRemoteClient|createOllamaProvider|createEmbeddedProvider|createGuardedSend|safeStorage)\b/.test(text)) {
        offenders.push(`${path.relative(ROOT, file)}: provider or key API`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the AI request messages carry no key, prompt or provider configuration', async () => {
    const t = makeTempDb();
    try {
      seedCommit(t.db, { commitSha: COMMIT_A, files: [], runStatus: null });
      t.db.prepare(
        `INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id)
         VALUES (?, 'src', 1, 10, 0, 0, NULL, 0, NULL)`,
      ).run(COMMIT_A);
      t.db.close();
      const posted = [];
      const port = new RoutingPort(() => ({ ok: true, reused: false }));
      const origPost = port.postMessage.bind(port);
      port.postMessage = (msg) => {
        posted.push(msg);
        origPost(msg);
      };
      attachWorker(port, { stages: [aiEnrichmentStage] });
      port.send({ type: WORKER_MSG.START_RUN, repoPath: t.repoPath, repoId: 'r1', userDataDir: t.userDataPath, headSha: COMMIT_A, moduleSummaries: true });
      await vi.waitFor(() => {
        if (port.types().at(-1) !== WORKER_MSG.RUN_COMPLETED) throw new Error('running');
      });
      const reqs = posted.filter((m) => m.type === WORKER_MSG.AI_REQUEST);
      expect(reqs).toHaveLength(1);
      expect(Object.keys(reqs[0]).sort()).toEqual(['commitSha', 'kind', 'modulePath', 'repoId', 'requestId', 'runId', 'type']);
    } finally {
      t.cleanup();
    }
  });
});
