// EXCL-002: the worker's startRun carries an optional exclusions list; the
// stage runner normalises it, exposes it (and an isExcluded matcher) on the
// stage context, and records it on pipeline_run.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { attachWorker } from '../../../src/worker/pipeline.js';

const SHA = 'e'.repeat(40);

class FakePort extends EventEmitter {
  constructor() {
    super();
    this.posted = [];
  }
  postMessage(msg) {
    this.posted.push(msg);
  }
  send(msg) {
    this.emit('message', { data: msg });
  }
}

describe('exclusions on the stage context and pipeline_run', () => {
  let userDataPath;
  let repoPath;
  let db;

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    db = openInsightDb(repoPath, { userDataPath });
  });

  afterEach(() => {
    if (db?.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(repoPath, { recursive: true, force: true });
  });

  const startRun = (extra = {}) => ({ repoPath, repoId: repoId(repoPath), headSha: SHA, ...extra });

  it('defaults to an empty list: ctx.exclusions is [], nothing is excluded, pipeline_run records [] and 0 files', () => {
    let seen = null;
    const stages = [{ id: 'extract_files', label: 'Extract files', run: (ctx) => { seen = ctx; return 0; } }];
    const result = runPipeline({ db, stages, startRun: startRun() });
    expect(result.status).toBe('done');
    expect(seen.exclusions).toEqual([]);
    expect(typeof seen.isExcluded).toBe('function');
    expect(seen.isExcluded('src/app.js')).toBe(false);
    const run = db.prepare('SELECT exclusions, excluded_files FROM pipeline_run WHERE id = ?').get(result.runId);
    expect(run).toEqual({ exclusions: '[]', excluded_files: 0 });
  });

  it('normalises the list and builds the matcher from it', () => {
    let seen = null;
    const stages = [{ id: 'extract_files', label: 'Extract files', run: (ctx) => { seen = ctx; return 0; } }];
    const result = runPipeline({
      db,
      stages,
      startRun: startRun({ exclusions: ['.ombutocode\\', './tools/legacy/', '*.min.js', '*.min.js', '', '../x'] }),
    });
    expect(seen.exclusions).toEqual(['.ombutocode/', 'tools/legacy/', '*.min.js']);
    expect(seen.isExcluded('.ombutocode/data/x.json')).toBe(true);
    expect(seen.isExcluded('tools/legacy/a.js')).toBe(true);
    expect(seen.isExcluded('web/dist/app.min.js')).toBe(true);
    expect(seen.isExcluded('src/app.js')).toBe(false);
    const run = db.prepare('SELECT exclusions FROM pipeline_run WHERE id = ?').get(result.runId);
    expect(JSON.parse(run.exclusions)).toEqual(['.ombutocode/', 'tools/legacy/', '*.min.js']);
  });

  it('rejects a non-array exclusions value', () => {
    expect(() => runPipeline({ db, stages: [], startRun: startRun({ exclusions: '.ombutocode/' }) })).toThrow(/exclusions/);
  });

  it('the worker passes startRun.exclusions through to the stage context', () => {
    db.close();
    let seen = null;
    const port = new FakePort();
    attachWorker(port, {
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => { seen = ctx.exclusions; return 0; } }],
    });
    port.send({ type: WORKER_MSG.START_RUN, repoPath, repoId: repoId(repoPath), userDataDir: userDataPath, headSha: SHA, exclusions: ['vendor/'] });
    expect(port.posted.at(-1).type).toBe(WORKER_MSG.RUN_COMPLETED);
    expect(seen).toEqual(['vendor/']);
    const check = openInsightDb(repoPath, { userDataPath, readonly: true });
    try {
      expect(check.prepare('SELECT exclusions FROM pipeline_run').get().exclusions).toBe('["vendor/"]');
    } finally {
      check.close();
    }
    expect(fs.existsSync(insightDbPath(repoId(repoPath), { userDataPath }))).toBe(true);
  });
});
