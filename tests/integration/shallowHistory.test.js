// A shallow clone end to end (HSPOT-005, FR-023): the real stages run against
// a `git clone --depth 1` of a fixture repo. The run completes (no error
// screen), the worker's events fold into an Indexing model that explains the
// shallow history, and the read-only queries report "history unavailable"
// with the reason while Hotspots still ranks by complexity and the Files
// History tab gets empty lists. Nothing in the clone is modified.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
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
import { getHistoryStatus, getHotspots, getFileHistory, getFileTimeline } from '../../src/main/queries/historyQueries.js';
import { emptyRun, applyRunEvent } from '../../src/renderer/lib/indexingModel.js';
import { historyIssue, historyUnavailable } from '../../src/renderer/lib/historyModel.js';

const T0 = 1_700_000_000;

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

const SIMPLE = 'export const one = () => 1;\n';
const COMPLEX = [
  'export function grade(x) {',
  '  if (x > 90) return "A";',
  '  if (x > 80) return "B";',
  '  if (x > 70) return "C";',
  '  if (x > 60) return "D";',
  '  return "F";',
  '}',
  '',
].join('\n');

function makeSource() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-shallow-src-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  write(dir, 'src/simple.js', SIMPLE);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Initial'], T0);
  write(dir, 'src/complex.js', COMPLEX);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Add grading'], T0 + 1000);
  return dir;
}

const listTree = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory() && e.name === '.git') continue; // checked through git itself below
      if (e.isDirectory()) walk(abs);
      else out.push([path.relative(dir, abs), fs.statSync(abs).mtimeMs, fs.readFileSync(abs).length]);
    }
  };
  walk(dir);
  return out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
};

describe('shallow clone, end to end', () => {
  let source;
  let clone;
  let userDataPath;
  let db;
  let result;
  let headSha;
  let run;
  let before;

  beforeAll(async () => {
    await ensureGrammarsLoaded();
    source = makeSource();
    clone = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-shallow-'));
    execFileSync('git', ['clone', '-q', '--depth', '1', pathToFileURL(source).href, clone], { stdio: 'ignore' });
    headSha = git(clone, ['rev-parse', 'HEAD']);
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-shallow-ud-'));
    before = listTree(clone);

    db = openInsightDb(clone, { userDataPath });
    const events = [];
    result = runPipeline({
      db,
      stages: [extractFilesStage, extractHistoryStage, transformStage],
      post: (e) => events.push(e),
      startRun: { repoPath: clone, repoId: repoId(clone), headSha, branch: 'main' },
    });
    run = events.reduce((r, e) => applyRunEvent(r, e), emptyRun());
  }, 60_000);

  afterAll(() => {
    db?.close();
    for (const d of [source, clone, userDataPath]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  it('completes the run with history skipped, not failed', () => {
    expect(result.status).toBe('done');
    expect(result.error).toBeNull();
    expect(result.stages.map((s) => [s.stage, s.status])).toEqual([
      ['extract_files', 'done'],
      ['extract_history', 'skipped'],
      ['transform', 'done'],
    ]);
  });

  it('gives Indexing a finished run and a shallow-history explanation', () => {
    expect(run.status).toBe('done');
    expect(run.error).toBeNull();
    const issue = historyIssue(run);
    expect(issue.kind).toBe('shallow');
    expect(issue.reason).toMatch(/shallow clone/);
  });

  it('reports history unavailable with the reason', () => {
    const status = getHistoryStatus(db, headSha);
    expect(status.available).toBe(false);
    expect(status.reason).toBe('shallow');
    const u = historyUnavailable(status);
    expect(u.title).toBe('History unavailable');
    expect(u.reason).toMatch(/shallow clone/);
  });

  it('ranks Hotspots by complexity only', () => {
    const hs = getHotspots(db, headSha);
    expect(hs.historyAvailable).toBe(false);
    expect(hs.files.map((f) => f.path)).toEqual(['src/complex.js', 'src/simple.js']);
    for (const f of hs.files) {
      expect(f.churnCommits).toBeNull();
      expect(f.metrics.churn_x_complexity).toBeNull();
    }
    const byCx = getHotspots(db, headSha, { metric: 'complexity' });
    expect(byCx.files[0].path).toBe('src/complex.js');
    expect(byCx.files[0].metrics.complexity).toBeGreaterThan(byCx.files[1].metrics.complexity);
  });

  it('gives the inspector no timeline and the Files History tab empty lists', () => {
    expect(getFileTimeline(db, headSha, 'src/complex.js').timeline).toBeNull();
    const fh = getFileHistory(db, headSha, 'src/complex.js');
    expect(fh.historyAvailable).toBe(false);
    expect(fh.months).toEqual([]);
    expect(fh.commits).toEqual([]);
  });

  it('leaves the clone untouched (still shallow, same files, same HEAD)', () => {
    expect(git(clone, ['rev-parse', '--is-shallow-repository'])).toBe('true');
    expect(git(clone, ['rev-parse', 'HEAD'])).toBe(headSha);
    expect(listTree(clone)).toEqual(before);
  });
});
