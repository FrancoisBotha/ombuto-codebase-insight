// EXCL-008 (epic 15, FR-094): a commit whose changed files are all excluded
// is not written to raw_commit. Its kept descendants must not point at it,
// or every walk from HEAD stops at the gap and loses the included history
// behind it. Extract history rewrites a kept commit's parent_shas to the
// nearest kept ancestors, through any run of dropped commits.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { extractHistoryStage } from '../../../src/worker/stages/extractHistory.js';

const T0 = 1_700_000_000;
const ANN = { name: 'Ann Author', email: 'ann@example.com' };
const TOOL = { name: 'Tool Bot', email: 'tool@example.com' };
const EXCLUDED = '.ombutocode/';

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

/**
 * History (oldest first; T = tooling-only, dropped when .ombutocode/ is excluded):
 *   c1 Ann:        src/app.js, README.md                      kept
 *   c2 Tool (T):   .ombutocode/x.js                           dropped
 *   c3 Tool (T):   .ombutocode/x.js edited                    dropped
 *   c4 Ann:        src/app.js edited + .ombutocode/y.json     kept (mixed)    parent c3 → c1
 *   t5 Tool (T):   feature: .ombutocode/z.js                  dropped
 *   f6 Ann:        feature: src/f.js                          kept            parent t5 → c4
 *   m7 Ann:        main: README.md edited                     kept            parent c4
 *   M8 Ann:        merge feature into main (no file lines)    kept            parents m7 f6
 */
function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-excl-parents-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  const sha = () => git(dir, ['rev-parse', 'HEAD']);
  const s = {};

  write(dir, 'src/app.js', 'export const a = 1;\n');
  write(dir, 'README.md', '# Fixture\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Initial'], { time: T0 });
  s.c1 = sha();

  write(dir, '.ombutocode/x.js', 'export const x = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Add tooling'], { who: TOOL, time: T0 + 100 });
  s.c2 = sha();

  write(dir, '.ombutocode/x.js', 'export const x = 2;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'fix tooling'], { who: TOOL, time: T0 + 200 });
  s.c3 = sha();

  write(dir, 'src/app.js', 'export const a = 2;\n');
  write(dir, '.ombutocode/y.json', '{"y":1}\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Mixed change'], { time: T0 + 300 });
  s.c4 = sha();

  git(dir, ['checkout', '-q', '-b', 'feature']);
  write(dir, '.ombutocode/z.js', 'export const z = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'feature tooling'], { who: TOOL, time: T0 + 400 });
  s.t5 = sha();

  write(dir, 'src/f.js', 'export const f = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Feature'], { time: T0 + 500 });
  s.f6 = sha();

  git(dir, ['checkout', '-q', 'main']);
  write(dir, 'README.md', '# Fixture\n\nMore.\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Docs'], { time: T0 + 600 });
  s.m7 = sha();

  git(dir, ['merge', '-q', '--no-ff', '-m', "Merge branch 'feature'", 'feature'], { time: T0 + 700 });
  s.M8 = sha();

  return { dir, headSha: s.M8, shas: s };
}

/** Every sha reachable from `head` through raw_commit.parent_shas. */
function reachable(db, head) {
  const parents = new Map(
    db.prepare('SELECT sha, parent_shas FROM raw_commit').all().map((r) => [r.sha, r.parent_shas === '' ? [] : r.parent_shas.split(' ')]),
  );
  const seen = new Set();
  const stack = [head];
  while (stack.length > 0) {
    const sha = stack.pop();
    if (seen.has(sha) || !parents.has(sha)) continue;
    seen.add(sha);
    stack.push(...parents.get(sha));
  }
  return seen;
}

describe('extractHistory · parents of kept commits skip dropped commits (EXCL-008)', () => {
  let fx;
  let userDataPath;
  let db;

  beforeAll(() => {
    fx = makeFixtureRepo();
  });
  afterAll(() => {
    fs.rmSync(fx.dir, { recursive: true, force: true });
  });
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fx.dir, { userDataPath });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = (exclusions) =>
    runPipeline({
      db,
      stages: [extractHistoryStage],
      startRun: { repoPath: fx.dir, repoId: repoId(fx.dir), headSha: fx.headSha, branch: 'main', exclusions },
    });
  const parentsOf = (sha) => db.prepare('SELECT parent_shas FROM raw_commit WHERE sha = ?').pluck().get(sha);

  it('points a kept commit at its nearest kept ancestor, through one or several dropped commits', () => {
    expect(run([EXCLUDED]).status).toBe('done');
    const { c1, c4, t5, f6, m7, M8 } = fx.shas;
    expect(parentsOf(c4)).toBe(c1); // c3 and c2 dropped
    expect(parentsOf(f6)).toBe(c4); // t5 dropped
    expect(parentsOf(m7)).toBe(c4); // untouched
    expect(parentsOf(M8)).toBe(`${m7} ${f6}`); // merge parents untouched
    expect(parentsOf(c1)).toBe('');
    expect(db.prepare('SELECT COUNT(*) AS n FROM raw_commit WHERE sha = ?').get(t5).n).toBe(0);
  });

  it('makes every kept commit reachable from HEAD, so no included history is lost', () => {
    run([EXCLUDED]);
    const { c1, c4, f6, m7, M8 } = fx.shas;
    const kept = db.prepare('SELECT sha FROM raw_commit').all().map((r) => r.sha).sort();
    expect(kept).toEqual([c1, c4, f6, m7, M8].sort());
    expect([...reachable(db, fx.headSha)].sort()).toEqual(kept);
  });

  it('never points at a sha that is missing from raw_commit', () => {
    run([EXCLUDED]);
    const dangling = db
      .prepare(
        `SELECT c.sha FROM raw_commit c, json_each('["' || replace(c.parent_shas, ' ', '","') || '"]') p
         WHERE c.parent_shas <> '' AND p.value NOT IN (SELECT sha FROM raw_commit)`,
      )
      .all();
    expect(dangling).toEqual([]);
  });

  it('is idempotent: a second run with the same exclusions leaves the same parents', () => {
    run([EXCLUDED]);
    const before = db.prepare('SELECT sha, parent_shas FROM raw_commit ORDER BY sha').all();
    run([EXCLUDED]);
    const after = db.prepare('SELECT sha, parent_shas FROM raw_commit ORDER BY sha').all();
    expect(after).toEqual(before);
  });

  it('leaves parent_shas as git reports them when nothing is excluded', () => {
    run([]);
    const { c1, c2, c3, c4, t5, f6, m7, M8 } = fx.shas;
    expect(parentsOf(c4)).toBe(c3);
    expect(parentsOf(c3)).toBe(c2);
    expect(parentsOf(f6)).toBe(t5);
    expect(parentsOf(M8)).toBe(`${m7} ${f6}`);
    expect(reachable(db, fx.headSha).size).toBe(8);
    expect(parentsOf(c1)).toBe('');
  });
});
