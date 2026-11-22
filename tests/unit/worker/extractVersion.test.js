// CDIAG-001 (epic 17 FR-105): the extractor version is recorded in
// schema_meta after a successful analysis; a run that starts with a different
// (or missing) stored version starts from an empty database, through the same
// path as an exclusions change (src/worker/exclusionsRebuild.js), and says why
// on RUN_STARTED so Indexing can show it.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { EXTRACT_VERSION, EXTRACTOR_VERSION, EXTRACT_UPGRADE_REASON, storedExtractVersion } from '../../../src/worker/extractVersion.js';
import { extractVersionChanged, rebuildIfExtractVersionChanged } from '../../../src/worker/exclusionsRebuild.js';
import { applyRunEvent, emptyRun } from '../../../src/renderer/lib/indexingModel.js';

const SHA = 'a'.repeat(40);

describe('extractor version (FR-105)', () => {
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
  /** One stage that writes a raw_blob row, so a rebuild is observable. */
  const blobStage = (sha = 'b'.repeat(40)) => ({
    id: 'extract_files',
    label: 'Extract files',
    run: (ctx) => {
      ctx.db.prepare("INSERT OR IGNORE INTO raw_blob (blob_sha, language, size_bytes, line_count, parse_status) VALUES (?, 'javascript', 1, 1, 'parsed')").run(sha);
      return 1;
    },
  });
  const blobCount = () => db.prepare('SELECT COUNT(*) AS n FROM raw_blob').get().n;
  const setStored = (value) => {
    if (value === null) db.prepare("DELETE FROM schema_meta WHERE key = 'extract_version'").run();
    else db.prepare("INSERT INTO schema_meta (key, value) VALUES ('extract_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(value);
  };
  const runAndCollect = (stages) => {
    const events = [];
    const result = runPipeline({ db, stages, post: (e) => events.push(e), startRun: startRun(), retention: false });
    return { result, events, started: events.find((e) => e.type === WORKER_MSG.RUN_STARTED) };
  };

  it('EXTRACT_VERSION is a positive whole number', () => {
    expect(Number.isInteger(EXTRACT_VERSION)).toBe(true);
    expect(EXTRACT_VERSION).toBeGreaterThan(0);
  });

  it('writes extract_version to schema_meta after a successful analysis', () => {
    expect(storedExtractVersion(db)).toBeNull();
    const { result } = runAndCollect([blobStage()]);
    expect(result.status).toBe('done');
    expect(storedExtractVersion(db)).toBe(EXTRACTOR_VERSION);
  });

  it('does not write extract_version when the run fails', () => {
    const { result } = runAndCollect([{ id: 'extract_files', label: 'Extract files', run: () => { throw new Error('boom'); } }]);
    expect(result.status).toBe('failed');
    expect(storedExtractVersion(db)).toBeNull();
  });

  it('matching version: no rebuild, earlier rows kept, no reason on RUN_STARTED', () => {
    runAndCollect([blobStage('1'.repeat(40))]);
    expect(storedExtractVersion(db)).toBe(EXTRACTOR_VERSION);
    expect(extractVersionChanged(db)).toBe(false);
    const { result, started } = runAndCollect([blobStage('2'.repeat(40))]);
    expect(result.status).toBe('done');
    expect(blobCount()).toBe(2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pipeline_run').get().n).toBe(2);
    expect(started.rebuildReason ?? null).toBeNull();
  });

  it('differing version: starts from an empty database and gives the upgrade reason', () => {
    runAndCollect([blobStage('1'.repeat(40))]);
    setStored(String(EXTRACT_VERSION - 1));
    expect(extractVersionChanged(db)).toBe(true);
    const { result, started } = runAndCollect([blobStage('2'.repeat(40))]);
    expect(result.status).toBe('done');
    expect(blobCount()).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pipeline_run').get().n).toBe(1);
    expect(started.rebuildReason).toBe(EXTRACT_UPGRADE_REASON);
    expect(storedExtractVersion(db)).toBe(EXTRACTOR_VERSION);
    // schema_meta itself survives the rebuild.
    expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'repo_id'").get().value).toBe(repoId(repoPath));
  });

  it('missing version on a database with earlier analysis: rebuilds from empty', () => {
    runAndCollect([blobStage('1'.repeat(40))]);
    setStored(null);
    expect(extractVersionChanged(db)).toBe(true);
    const { started } = runAndCollect([blobStage('2'.repeat(40))]);
    expect(blobCount()).toBe(1);
    expect(started.rebuildReason).toBe(EXTRACT_UPGRADE_REASON);
  });

  it('missing version on a fresh database: nothing to rebuild, no reason shown', () => {
    expect(extractVersionChanged(db)).toBe(false);
    expect(rebuildIfExtractVersionChanged(db)).toBe(false);
    const { started } = runAndCollect([blobStage()]);
    expect(started.rebuildReason ?? null).toBeNull();
  });

  it('rebuildIfExtractVersionChanged clears the data and reports it', () => {
    runAndCollect([blobStage()]);
    setStored('0');
    expect(rebuildIfExtractVersionChanged(db)).toBe(true);
    expect(blobCount()).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pipeline_run').get().n).toBe(0);
  });
});

describe('Indexing shows the rebuild reason', () => {
  it('the message says the extractor was upgraded and the whole repo is re-parsed once', () => {
    expect(EXTRACT_UPGRADE_REASON).toMatch(/extractor was upgraded/i);
    expect(EXTRACT_UPGRADE_REASON).toMatch(/whole repo/i);
    expect(EXTRACT_UPGRADE_REASON).toMatch(/once/i);
  });

  it('RUN_STARTED with rebuildReason sets run.notice and logs it', () => {
    const run = applyRunEvent(emptyRun(), { type: WORKER_MSG.RUN_STARTED, runId: 1, commitSha: SHA, stages: [], rebuildReason: EXTRACT_UPGRADE_REASON }, 0);
    expect(run.notice).toBe(EXTRACT_UPGRADE_REASON);
    expect(run.log.some((l) => l.m.includes(EXTRACT_UPGRADE_REASON))).toBe(true);
  });

  it('RUN_STARTED without a reason has no notice', () => {
    const run = applyRunEvent(emptyRun(), { type: WORKER_MSG.RUN_STARTED, runId: 1, commitSha: SHA, stages: [] }, 0);
    expect(run.notice).toBeNull();
  });
});
