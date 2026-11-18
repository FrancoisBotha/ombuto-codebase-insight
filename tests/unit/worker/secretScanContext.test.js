// SECRT-002 (epic 9 FR-060): main passes the "Secret scan" setting with every
// START_RUN; the worker hands it to the stage runner, which exposes it on the
// stage context as ctx.secretScan (default true, so a message without the flag
// behaves like the setting's default).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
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

describe('secret scan on the stage context', () => {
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
  const capture = () => {
    const seen = [];
    return { seen, stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => { seen.push(ctx.secretScan); return 0; } }] };
  };

  it('defaults to true when startRun carries no flag', () => {
    const { seen, stages } = capture();
    expect(runPipeline({ db, stages, startRun: startRun() }).status).toBe('done');
    expect(seen).toEqual([true]);
  });

  it('is false only when startRun.secretScan is exactly false', () => {
    const { seen, stages } = capture();
    runPipeline({ db, stages, startRun: startRun({ secretScan: false }) });
    runPipeline({ db, stages, startRun: startRun({ secretScan: true }) });
    runPipeline({ db, stages, startRun: startRun({ secretScan: undefined }) });
    expect(seen).toEqual([false, true, true]);
  });

  it('is independent of onlineLookups', () => {
    const { seen, stages } = capture();
    runPipeline({ db, stages, startRun: startRun({ onlineLookups: false }) });
    expect(seen).toEqual([true]);
  });

  it('the worker passes START_RUN.secretScan through to the stage context', () => {
    db.close();
    const { seen, stages } = capture();
    const port = new FakePort();
    attachWorker(port, { stages });
    const base = { type: WORKER_MSG.START_RUN, repoPath, repoId: repoId(repoPath), userDataDir: userDataPath, headSha: SHA };
    port.send({ ...base, onlineLookups: true, secretScan: false });
    expect(port.posted.at(-1).type).toBe(WORKER_MSG.RUN_COMPLETED);
    port.send({ ...base, onlineLookups: true, secretScan: true });
    expect(port.posted.at(-1).type).toBe(WORKER_MSG.RUN_COMPLETED);
    port.send(base);
    expect(port.posted.at(-1).type).toBe(WORKER_MSG.RUN_COMPLETED);
    expect(seen).toEqual([false, true, true]);
  });
});
