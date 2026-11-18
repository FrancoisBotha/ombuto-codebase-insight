// EXCL-002 (FR-094, NFR-025): a run's exclusions on a real fixture repository.
// extract_files → extract_history → extract_blame through the stage runner
// with `.ombutocode/` excluded.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openInsightDb, repoId } from '../../src/shared/db/insightDb.js';
import { runPipeline } from '../../src/worker/stageRunner.js';
import { ensureGrammarsLoaded } from '../../src/worker/parse/grammarLoader.js';
import { extractFilesStage, runExtractFiles } from '../../src/worker/stages/extractFiles.js';
import { extractHistoryStage, runExtractHistory } from '../../src/worker/stages/extractHistory.js';
import { extractBlameStage } from '../../src/worker/stages/extractBlame.js';
import { runGitSync } from '../../src/shared/git/gitRunner.js';
import { createPathMatcher } from '../../src/shared/files/pathExclusions.js';

const T0 = 1_700_000_000;
const ANN = { name: 'Ann Author', email: 'ann@example.com' };
const TOOL = { name: 'Tool Bot', email: 'tool@example.com' };

function git(dir, args, { who = ANN, time = T0 } = {}) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: who.name,
      GIT_AUTHOR_EMAIL: who.email,
      GIT_AUTHOR_DATE: `${time} +0000`,
      GIT_COMMITTER_NAME: who.name,
      GIT_COMMITTER_EMAIL: who.email,
      GIT_COMMITTER_DATE: `${time} +0000`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const write = (dir, rel, content) => {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

const SHARED = 'export const shared = 1;\n';

/**
 * c1 Ann:  src/app.js, src/shared.js, README.md           (included only)
 * c2 Tool: .ombutocode/data/a.json, .ombutocode/tool.js,
 *          .ombutocode/copy.js (same content as src/shared.js) (excluded only)
 * c3 Ann:  src/app.js changed + .ombutocode/data/a.json changed (mixed)
 * c4 Ann:  .ombutocode/moved.js renamed to src/moved.js   (rename into included)
 * c5 Ann:  --allow-empty                                   (no changed files)
 */
function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-excl-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  write(dir, 'src/app.js', 'export const a = 1;\n');
  write(dir, 'src/shared.js', SHARED);
  write(dir, 'README.md', '# Fixture\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Initial'], { time: T0 });
  const c1 = git(dir, ['rev-parse', 'HEAD']);

  write(dir, '.ombutocode/data/a.json', '{"a":1}\n');
  write(dir, '.ombutocode/tool.js', 'export const secretTool = 42;\n');
  write(dir, '.ombutocode/copy.js', SHARED);
  write(dir, '.ombutocode/moved.js', 'export const moved = 1;\nexport const two = 2;\nexport const three = 3;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Tooling only'], { who: TOOL, time: T0 + 100 });
  const c2 = git(dir, ['rev-parse', 'HEAD']);

  write(dir, 'src/app.js', 'export const a = 2;\n');
  write(dir, '.ombutocode/data/a.json', '{"a":2}\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Mixed'], { time: T0 + 200 });
  const c3 = git(dir, ['rev-parse', 'HEAD']);

  git(dir, ['mv', '.ombutocode/moved.js', 'src/moved.js']);
  git(dir, ['commit', '-q', '-m', 'Move into src'], { time: T0 + 300 });
  const c4 = git(dir, ['rev-parse', 'HEAD']);

  git(dir, ['commit', '-q', '--allow-empty', '-m', 'Empty'], { time: T0 + 400 });
  const c5 = git(dir, ['rev-parse', 'HEAD']);
  return { dir, c1, c2, c3, c4, c5, headSha: c5 };
}

const STAGES = [extractFilesStage, extractHistoryStage, extractBlameStage];

describe('analysis exclusions · fixture repository', () => {
  let fx;
  let userDataPath;
  let db;
  let result;

  beforeAll(async () => {
    await ensureGrammarsLoaded();
    fx = makeFixtureRepo();
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fx.dir, { userDataPath });
    result = runPipeline({
      db,
      stages: STAGES,
      startRun: { repoPath: fx.dir, repoId: repoId(fx.dir), headSha: fx.headSha, branch: 'main', exclusions: ['.ombutocode/'] },
    });
  });
  afterAll(() => {
    if (db?.open) db.close();
    for (const d of [fx?.dir, userDataPath]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  it('runs every stage to done', () => {
    expect(result.status).toBe('done');
    expect(result.stages.map((s) => s.status)).toEqual(['done', 'done', 'done']);
  });

  it('writes no raw_tree_entry rows for the excluded folder', () => {
    const paths = db.prepare('SELECT path FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path').all(fx.headSha).map((r) => r.path);
    expect(paths).toEqual(['README.md', 'src/app.js', 'src/moved.js', 'src/shared.js']);
  });

  it('writes no raw_blob rows for blobs referenced only by excluded paths, and keeps a blob shared with an included path', () => {
    const blobs = db.prepare('SELECT blob_sha FROM raw_blob').all().map((r) => r.blob_sha).sort();
    const included = db.prepare('SELECT DISTINCT blob_sha FROM raw_tree_entry').all().map((r) => r.blob_sha).sort();
    expect(blobs).toEqual(included);
    const contents = db.prepare('SELECT content FROM raw_blob_content').all().map((r) => r.content);
    expect(contents.some((c) => c.includes('secretTool'))).toBe(false);
    expect(contents).toContain(SHARED);
  });

  it('writes no raw_blame_range rows for the excluded folder', () => {
    const n = db.prepare("SELECT COUNT(*) AS n FROM raw_blame_range WHERE path LIKE '.ombutocode/%'").get().n;
    expect(n).toBe(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM raw_blame_range WHERE path = 'src/app.js'").get().n).toBeGreaterThan(0);
  });

  it('leaves out a commit that touches only the excluded folder, and its author', () => {
    const shas = db.prepare('SELECT sha FROM raw_commit').all().map((r) => r.sha);
    expect(shas).not.toContain(fx.c2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM raw_author WHERE email = ?').get(TOOL.email).n).toBe(0);
  });

  it('keeps only the included raw_commit_file rows of a mixed commit', () => {
    const files = db.prepare('SELECT path FROM raw_commit_file WHERE commit_sha = ?').all(fx.c3).map((r) => r.path);
    expect(files).toEqual(['src/app.js']);
    expect(db.prepare("SELECT COUNT(*) AS n FROM raw_commit_file WHERE path LIKE '.ombutocode/%'").get().n).toBe(0);
  });

  it('keeps a rename into an included path', () => {
    const rows = db.prepare('SELECT path, old_path, change_type FROM raw_commit_file WHERE commit_sha = ?').all(fx.c4);
    expect(rows).toEqual([{ path: 'src/moved.js', old_path: '.ombutocode/moved.js', change_type: 'R' }]);
  });

  it('keeps a commit with no changed files at all, and the included-only commit', () => {
    const shas = db.prepare('SELECT sha FROM raw_commit').all().map((r) => r.sha);
    expect(shas).toEqual(expect.arrayContaining([fx.c1, fx.c3, fx.c4, fx.c5]));
    expect(shas).toHaveLength(4);
  });

  it('records the exclusions and the excluded tracked-file count on pipeline_run', () => {
    const run = db.prepare('SELECT exclusions, excluded_files FROM pipeline_run WHERE id = ?').get(result.runId);
    expect(JSON.parse(run.exclusions)).toEqual(['.ombutocode/']);
    // .ombutocode/data/a.json, .ombutocode/tool.js, .ombutocode/copy.js at HEAD
    expect(run.excluded_files).toBe(3);
  });

  it('never reads the contents of excluded blobs (they are not passed to cat-file)', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    const db2 = openInsightDb(fx.dir, { userDataPath: scratch });
    try {
      const excludedShas = new Set(
        git(fx.dir, ['ls-tree', '-r', fx.headSha, '--', '.ombutocode'])
          .split('\n')
          .filter(Boolean)
          .map((l) => l.split(/\s+/)[2]),
      );
      const includedShas = new Set(
        git(fx.dir, ['ls-tree', '-r', fx.headSha, '--', 'src', 'README.md'])
          .split('\n')
          .filter(Boolean)
          .map((l) => l.split(/\s+/)[2]),
      );
      db2.prepare('INSERT INTO raw_snapshot (commit_sha, committed_at, analysed_at) VALUES (?, 0, 0)').run(fx.headSha);
      const onlyExcluded = [...excludedShas].filter((s) => !includedShas.has(s));
      expect(onlyExcluded.length).toBe(2);
      const requested = [];
      const spy = (args, opts) => {
        if (args[0] === 'cat-file') requested.push(...String(opts.input).split('\n').filter(Boolean));
        return runGitSync(args, opts);
      };
      runExtractFiles(
        { db: db2, repoPath: fx.dir, commitSha: fx.headSha, isExcluded: createPathMatcher(['.ombutocode/']) },
        { runGitSync: spy },
      );
      expect(requested.length).toBeGreaterThan(0);
      for (const sha of onlyExcluded) expect(requested).not.toContain(sha);
    } finally {
      db2.close();
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('with no exclusions the stage functions behave as before', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    const db2 = openInsightDb(fx.dir, { userDataPath: scratch });
    try {
      db2.prepare('INSERT INTO raw_snapshot (commit_sha, committed_at, analysed_at) VALUES (?, 0, 0)').run(fx.headSha);
      runExtractFiles({ db: db2, repoPath: fx.dir, commitSha: fx.headSha });
      expect(db2.prepare('SELECT COUNT(*) AS n FROM raw_tree_entry').get().n).toBe(7);
      runExtractHistory({ db: db2, repoPath: fx.dir, commitSha: fx.headSha });
      expect(db2.prepare('SELECT COUNT(*) AS n FROM raw_commit').get().n).toBe(5);
    } finally {
      db2.close();
      fs.rmSync(scratch, { recursive: true, force: true });
    }
  });
});
