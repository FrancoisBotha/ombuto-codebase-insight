// Churn end to end (HSPOT-002, FR-019): Extract files + Extract history +
// Transform through the real stage runner against a fixture git repository
// built in a temp dir. Checks that metric_file's history columns follow
// renames, that binary changes count as commits without lines, and that a
// shallow clone leaves the history columns NULL with complexity intact.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { openInsightDb, repoId } from '../../src/shared/db/insightDb.js';
import { runPipeline } from '../../src/worker/stageRunner.js';
import { ensureGrammarsLoaded } from '../../src/worker/parse/grammarLoader.js';
import { extractFilesStage } from '../../src/worker/stages/extractFiles.js';
import { extractHistoryStage } from '../../src/worker/stages/extractHistory.js';
import { transformStage } from '../../src/worker/stages/transform.js';

const T0 = 1_700_000_000;
const COMMITTER_LAG = 30; // committed_at = authored_at + 30 in this fixture

function git(dir, args, time = T0) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Ann Author',
      GIT_AUTHOR_EMAIL: 'ann@example.com',
      GIT_AUTHOR_DATE: `${time} +0000`,
      GIT_COMMITTER_NAME: 'Ann Author',
      GIT_COMMITTER_EMAIL: 'ann@example.com',
      GIT_COMMITTER_DATE: `${time + COMMITTER_LAG} +0000`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const write = (dir, rel, content) => {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

const BODY = [
  'export function pick(x) {',
  '  if (x > 10) return "big";',
  '  if (x > 5) return "medium";',
  '  return "small";',
  '}',
  '',
].join('\n');

/**
 * History (oldest first):
 *   c1 T0:       add src/old/name.js (5 lines), data.txt (binary: has NUL bytes), README.md (1 line)
 *   c2 T0+1000:  git mv src/old/name.js → src/new/name.js (no edit); data.txt becomes text
 *   c3 T0+2000:  edit src/new/name.js (+1); edit data.txt (+1)
 *   c4 T0+3000:  rename src/new/name.js → lib/final.js with a small edit (+1)
 */
function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-churn-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);

  write(dir, 'src/old/name.js', BODY);
  write(dir, 'data.txt', Buffer.from([0x00, 0x01, 0x02, 0x00, 0x41]));
  write(dir, 'README.md', '# Fixture\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Initial import'], T0);

  fs.mkdirSync(path.join(dir, 'src/new'), { recursive: true });
  git(dir, ['mv', 'src/old/name.js', 'src/new/name.js']);
  write(dir, 'data.txt', 'now text\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Move name.js'], T0 + 1000);

  write(dir, 'src/new/name.js', `${BODY}export const extra = 1;\n`);
  write(dir, 'data.txt', 'now text\nmore\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Edit after the move'], T0 + 2000);

  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  git(dir, ['mv', 'src/new/name.js', 'lib/final.js']);
  write(dir, 'lib/final.js', `${BODY}export const extra = 1;\nexport const more = 2;\n`);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Move to lib and edit'], T0 + 3000);

  return { dir, headSha: git(dir, ['rev-parse', 'HEAD']) };
}

function makeShallowClone(sourceDir) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-churn-shallow-'));
  execFileSync('git', ['clone', '-q', '--depth', '1', pathToFileURL(sourceDir).href, dir], { stdio: 'ignore' });
  const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
  return { dir, headSha };
}

const STAGES = [extractFilesStage, extractHistoryStage, transformStage];

function analyse(repoDir, headSha, userDataPath) {
  const db = openInsightDb(repoDir, { userDataPath });
  const result = runPipeline({
    db,
    stages: STAGES,
    startRun: { repoPath: repoDir, repoId: repoId(repoDir), headSha, branch: 'main' },
  });
  return { db, result };
}

describe('churn · extract_history + transform on a fixture repository', () => {
  let fixture;
  let userDataPath;
  let db;
  let result;

  beforeAll(async () => {
    await ensureGrammarsLoaded();
    fixture = makeFixtureRepo();
  });
  afterAll(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    ({ db, result } = analyse(fixture.dir, fixture.headSha, userDataPath));
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const fileRow = (p) => db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? AND path = ?').get(fixture.headSha, p);

  it('runs all three stages to done', () => {
    expect(result.status).toBe('done');
    expect(result.stages.map((s) => [s.stage, s.status])).toEqual([
      ['extract_files', 'done'],
      ['extract_history', 'done'],
      ['transform', 'done'],
    ]);
  });

  it('fills the history columns for every file at HEAD', () => {
    const rows = db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? ORDER BY path').all(fixture.headSha);
    expect(rows.map((r) => r.path)).toEqual(['README.md', 'data.txt', 'lib/final.js']);
    for (const r of rows) {
      expect(r.churn_commits, r.path).toBeGreaterThan(0);
      expect(r.churn_lines, r.path).not.toBeNull();
      expect(r.first_commit_at, r.path).not.toBeNull();
      expect(r.last_commit_at, r.path).not.toBeNull();
    }
    expect(fileRow('README.md')).toMatchObject({
      churn_commits: 1,
      churn_lines: 1,
      first_commit_at: T0 + COMMITTER_LAG,
      last_commit_at: T0 + COMMITTER_LAG,
    });
  });

  it('a file renamed twice and edited keeps its full commit count and its original first_commit_at', () => {
    expect(fileRow('lib/final.js')).toMatchObject({
      churn_commits: 4,
      churn_lines: 5 + 1 + 1, // initial add (5 lines) + edit after the move + edit with the second move
      first_commit_at: T0 + COMMITTER_LAG,
      last_commit_at: T0 + 3000 + COMMITTER_LAG,
    });
  });

  it('binary changes count as commits but add 0 lines', () => {
    // c1 and c2 are binary in numstat (NULL counts); c3 adds one text line.
    expect(fileRow('data.txt')).toMatchObject({ churn_commits: 3, churn_lines: 1, first_commit_at: T0 + COMMITTER_LAG });
  });

  it('complexity columns are filled alongside the history columns', () => {
    expect(fileRow('lib/final.js')).toMatchObject({ function_count: 1, complexity_sum: 3, complexity_max: 3 });
  });
});

describe('churn · shallow clone', () => {
  let source;
  let shallow;
  let userDataPath;
  let db;
  let result;

  beforeAll(async () => {
    await ensureGrammarsLoaded();
    source = makeFixtureRepo();
    shallow = makeShallowClone(source.dir);
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    ({ db, result } = analyse(shallow.dir, shallow.headSha, userDataPath));
  });
  afterAll(() => {
    if (db?.open) db.close();
    for (const d of [source?.dir, shallow?.dir, userDataPath]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  it('skips extract_history, still completes transform and leaves history columns NULL', () => {
    expect(result.status).toBe('done');
    expect(result.stages.map((s) => [s.stage, s.status])).toEqual([
      ['extract_files', 'done'],
      ['extract_history', 'skipped'],
      ['transform', 'done'],
    ]);
    const rows = db.prepare('SELECT * FROM metric_file WHERE commit_sha = ? ORDER BY path').all(shallow.headSha);
    expect(rows).toHaveLength(3);
    for (const r of rows) {
      for (const col of ['churn_commits', 'churn_lines', 'first_commit_at', 'last_commit_at']) expect(r[col], `${r.path}.${col}`).toBeNull();
    }
    const final = rows.find((r) => r.path === 'lib/final.js');
    expect(final).toMatchObject({ function_count: 1, complexity_sum: 3, complexity_max: 3 });
    expect(final.loc).toBeGreaterThan(0);
  });
});
