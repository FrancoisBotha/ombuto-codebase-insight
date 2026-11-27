// XLAP-007 (epic 41 §7): the user_ layer. user_* tables hold user decisions
// (dismissals). They survive the FR-105 extractor-version reset, and Delete
// data / Forget repository (epic 37) remove them with the rest of the data.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openInsightDb, insightDbPath, repoId } from '../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../src/shared/ipcChannels.js';
import { runPipeline } from '../../src/worker/stageRunner.js';
import { EXTRACT_UPGRADE_REASON } from '../../src/worker/extractVersion.js';
import { rebuildIfExtractVersionChanged } from '../../src/worker/exclusionsRebuild.js';
import { createRepoForget } from '../../src/main/repo/repoForget.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHA = 'a'.repeat(40);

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

const dismiss = (fingerprint) =>
  db
    .prepare(
      `INSERT INTO user_finding_dismissal
         (fingerprint, rule_id, reason, path_at_dismissal, dismissed_at, commit_sha_at_dismissal)
       VALUES (?, 'js-await-in-loop', 'intended', 'src/a.js', 1700000000, ?)`,
    )
    .run(fingerprint, SHA);
const dismissals = () => db.prepare('SELECT fingerprint, commit_sha_at_dismissal FROM user_finding_dismissal ORDER BY fingerprint').all();
const blobStage = (sha = 'b'.repeat(40)) => ({
  id: 'extract_files',
  label: 'Extract files',
  run: (ctx) => {
    ctx.db
      .prepare("INSERT OR IGNORE INTO raw_blob (blob_sha, language, size_bytes, line_count, parse_status) VALUES (?, 'javascript', 1, 1, 'parsed')")
      .run(sha);
    return 1;
  },
});
const run = (stages) => {
  const events = [];
  runPipeline({ db, stages, post: (e) => events.push(e), startRun: { repoPath, repoId: repoId(repoPath), headSha: SHA }, retention: false });
  return events.find((e) => e.type === WORKER_MSG.RUN_STARTED);
};
const setStoredVersion = (value) =>
  db
    .prepare("INSERT INTO schema_meta (key, value) VALUES ('extract_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .run(value);

describe('user_ layer across the FR-105 extractor-version reset', () => {
  it('rebuildIfExtractVersionChanged empties analysis data but carries user_* rows into the fresh database', () => {
    run([blobStage()]);
    dismiss('fp-1');
    dismiss('fp-2');
    setStoredVersion('0');
    expect(rebuildIfExtractVersionChanged(db)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM raw_blob').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM pipeline_run').get().n).toBe(0);
    expect(dismissals()).toEqual([
      { fingerprint: 'fp-1', commit_sha_at_dismissal: SHA },
      { fingerprint: 'fp-2', commit_sha_at_dismissal: SHA },
    ]);
  });

  it('a run with another extractor version rebuilds from empty and keeps the dismissals', () => {
    run([blobStage('1'.repeat(40))]);
    dismiss('fp-1');
    setStoredVersion('0');
    const started = run([blobStage('2'.repeat(40))]);
    expect(started.rebuildReason).toBe(EXTRACT_UPGRADE_REASON);
    expect(db.prepare('SELECT blob_sha FROM raw_blob').pluck().all()).toEqual(['2'.repeat(40)]);
    expect(dismissals().map((d) => d.fingerprint)).toEqual(['fp-1']);
  });
});

describe('user_ layer and Delete data / Forget repository (epic 37)', () => {
  const makeForget = () =>
    createRepoForget({
      userDataPath,
      recents: { remove: async () => {} },
      stores: {},
      isRunning: () => false,
      sleep: () => Promise.resolve(),
    });

  it.each(['deleteRepoData', 'forgetRepo'])('%s removes the user_* rows with the database', async (operation) => {
    dismiss('fp-1');
    const id = repoId(repoPath);
    const dbPath = insightDbPath(id, { userDataPath });
    db.close();
    expect(await makeForget()[operation](id)).toMatchObject({ ok: true });
    expect(fs.existsSync(dbPath)).toBe(false);
    db = openInsightDb(repoPath, { userDataPath });
    expect(dismissals()).toEqual([]);
  });
});

describe('Architecture §3 documents the user_ layer', () => {
  it('states the write, reference, reset and deletion rules', () => {
    const doc = fs.readFileSync(path.join(ROOT, 'docs/Architecture/Architecture.md'), 'utf8');
    const s3 = doc.slice(doc.indexOf('## 3.'), doc.indexOf('## 4.'));
    const at = s3.indexOf('`user_*`');
    expect(at).toBeGreaterThan(-1);
    const para = s3.slice(at, s3.indexOf('\n\n', at));
    expect(para).toMatch(/only by user actions/i);
    expect(para).toMatch(/never by the ETL/i);
    expect(para).toMatch(/no foreign keys/i);
    expect(para).toMatch(/extractor-version/i);
    expect(para).toMatch(/Delete data/);
    expect(para).toMatch(/Forget repository/);
  });
});
