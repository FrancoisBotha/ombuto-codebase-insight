// EXCL-007 (epic 15 closeout): exclusions end to end. A fixture repository
// with a `.ombutocode/` folder is analysed by the real pipeline worker
// (attachWorker's message loop with the registered STAGES, no stubs), first
// with `.ombutocode/` excluded and then — after the data folder is removed,
// as a re-analysis does — without it. Every assertion goes through the
// main-side query modules on a readonly connection, the way the screens read
// the data: Size & Inventory, Files, Complexity, Hotspots, Overview and
// Commit History.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { openInsightDb, repoId, removeRepoData } from '../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../src/shared/ipcChannels.js';
import { attachWorker } from '../../src/worker/pipeline.js';
import { ensureGrammarsLoaded } from '../../src/worker/parse/grammarLoader.js';
import { getInventory, getInventoryTotals } from '../../src/main/queries/inventoryQueries.js';
import { getFileTree, searchFilePaths } from '../../src/main/queries/fileQueries.js';
import { getComplexity } from '../../src/main/queries/complexityQueries.js';
import { getHotspots } from '../../src/main/queries/historyQueries.js';
import { getReportOverview, getTopHotspots } from '../../src/main/queries/reportQueries.js';
import { getCommitList, getCommitStats } from '../../src/main/queries/commitHistoryQueries.js';
import { findLastCompletedRun } from '../../src/main/queries/repoQueries.js';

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

const APP = ['export function app(x) {', '  if (x > 1) return 1;', '  return 0;', '}', ''].join('\n');
// A deliberately complex tool function so it would top Complexity and Hotspots.
const TOOL_SRC = [
  'export function toolRunner(a, b, c) {',
  '  if (a) { if (b) return 1; else if (c) return 2; }',
  '  for (let i = 0; i < 3; i++) { if (i === a) return i; }',
  '  while (b) { if (c) break; b--; }',
  '  switch (c) { case 1: return 3; case 2: return 4; default: return 5; }',
  '}',
  '',
].join('\n');

/**
 * c1 Ann:  src/app.js, README.md                               (included only)
 * c2 Tool: .ombutocode/src/runner.js, .ombutocode/data/t.json  (excluded only)
 * c3 Tool: .ombutocode/src/runner.js edited                    (excluded only)
 * c4 Ann:  src/app.js edited + .ombutocode/data/t.json edited  (mixed)
 */
function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-excl-e2e-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);

  write(dir, 'src/app.js', APP);
  write(dir, 'README.md', '# Fixture\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Initial'], { time: T0 });

  write(dir, '.ombutocode/src/runner.js', TOOL_SRC);
  write(dir, '.ombutocode/data/t.json', '{"t":1}\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Add tooling'], { who: TOOL, time: T0 + 100 });

  write(dir, '.ombutocode/src/runner.js', `${TOOL_SRC}export const more = 1;\n`);
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'fix tooling'], { who: TOOL, time: T0 + 200 });

  write(dir, 'src/app.js', `${APP}export const extra = 1;\n`);
  write(dir, '.ombutocode/data/t.json', '{"t":2}\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'Mixed change'], { time: T0 + 300 });

  return { dir, headSha: git(dir, ['rev-parse', 'HEAD']) };
}

/** Drive the real worker message loop through a fake port; resolve on the run's terminal message. */
function runWorker({ repoPath, userDataDir, headSha, exclusions }) {
  return new Promise((resolve) => {
    let handler = null;
    const port = {
      on: (_event, fn) => { handler = fn; },
      postMessage: (msg) => {
        if (msg.type === WORKER_MSG.RUN_COMPLETED || msg.type === WORKER_MSG.RUN_FAILED) resolve(msg);
      },
    };
    attachWorker(port, { ready: ensureGrammarsLoaded() });
    handler({
      data: {
        type: WORKER_MSG.START_RUN,
        repoPath,
        repoId: repoId(repoPath),
        userDataDir,
        headSha,
        branch: 'main',
        committedAt: T0 + 300,
        exclusions,
      },
    });
  });
}

const hasExcluded = (p) => typeof p === 'string' && p.startsWith('.ombutocode/');

function flattenTree(nodes, out = []) {
  for (const n of nodes) {
    out.push(n.path);
    if (n.type === 'dir') flattenTree(n.children, out);
  }
  return out;
}

/** Everything the screens show, read through main's queries on a readonly connection. */
function readScreens(repoPath, userDataPath, headSha) {
  const db = openInsightDb(repoPath, { userDataPath, readonly: true });
  try {
    const run = findLastCompletedRun(db);
    const inventory = getInventory(db, headSha);
    const tree = getFileTree(db, headSha);
    const complexity = getComplexity(db, headSha);
    const hotspots = getHotspots(db, headSha);
    const topHotspots = getTopHotspots(db, headSha);
    const overview = getReportOverview(db, headSha);
    const commits = getCommitList(db, headSha, { limit: 1000 });
    const stats = getCommitStats(db, headSha);
    return {
      run,
      totals: getInventoryTotals(db, headSha),
      inventory,
      treePaths: flattenTree(tree.children),
      treeFileCount: tree.fileCount,
      searchHits: searchFilePaths(db, headSha, 'runner').map((r) => r.path),
      complexity,
      hotspotPaths: hotspots.files.map((f) => f.path),
      hotspotsHistory: hotspots.historyAvailable,
      appChurn: hotspots.files.find((f) => f.path === 'src/app.js')?.churnCommits ?? null,
      topHotspotPaths: topHotspots.hotspots.map((h) => h.path),
      treemapPaths: topHotspots.treemap.map((h) => h.path),
      overview,
      commitSubjects: commits.commits.map((c) => c.subject),
      commitAuthors: [...new Set(commits.commits.map((c) => c.authorName))].sort(),
      commitTotal: commits.total,
      stats,
    };
  } finally {
    db.close();
  }
}

describe('analysis exclusions · end to end through the worker and main queries', () => {
  let fx;
  let userDataPath;
  let excludedRun;
  let includedRun;
  let excluded;
  let included;

  beforeAll(async () => {
    fx = makeFixtureRepo();
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));

    excludedRun = await runWorker({ repoPath: fx.dir, userDataDir: userDataPath, headSha: fx.headSha, exclusions: [EXCLUDED] });
    excluded = readScreens(fx.dir, userDataPath, fx.headSha);

    // Removing the exclusion re-analyses from an empty insight.db (FR-095).
    removeRepoData(repoId(fx.dir), { userDataPath });
    includedRun = await runWorker({ repoPath: fx.dir, userDataDir: userDataPath, headSha: fx.headSha, exclusions: [] });
    included = readScreens(fx.dir, userDataPath, fx.headSha);
  }, 60_000);

  afterAll(() => {
    for (const d of [fx?.dir, userDataPath]) if (d) fs.rmSync(d, { recursive: true, force: true });
  });

  it('both runs complete through the real worker stages', () => {
    expect(excludedRun.type).toBe(WORKER_MSG.RUN_COMPLETED);
    expect(includedRun.type).toBe(WORKER_MSG.RUN_COMPLETED);
    expect(excluded.run.exclusions).toEqual([EXCLUDED]);
    expect(excluded.run.excludedFiles).toBe(2);
    expect(included.run.excludedFiles).toBe(0);
    expect(included.run.exclusions).toEqual([]);
  });

  describe('with .ombutocode/ excluded', () => {
    it('Size & Inventory totals count only included files', () => {
      expect(excluded.totals.files).toBe(2); // src/app.js, README.md
      expect(excluded.totals.lines).toBe(included.totals.lines - TOOL_SRC.split('\n').length - 1);
      const folders = excluded.inventory.folders.map((f) => f.folder);
      expect(folders.some((f) => f.startsWith('.ombutocode'))).toBe(false);
      expect(excluded.inventory.largestFiles.map((f) => f.path).some(hasExcluded)).toBe(false);
    });

    it('the Files tree and search hold no .ombutocode/ path', () => {
      expect(excluded.treeFileCount).toBe(2);
      expect(excluded.treePaths.some((p) => p === '.ombutocode' || hasExcluded(p))).toBe(false);
      expect(excluded.searchHits.some(hasExcluded)).toBe(false);
    });

    it('Complexity shows no .ombutocode/ function or module', () => {
      expect(excluded.complexity.topFunctions.some((f) => hasExcluded(f.path))).toBe(false);
      expect(excluded.complexity.modules.some((m) => m.modulePath === '.ombutocode' || hasExcluded(m.modulePath))).toBe(false);
    });

    it('Hotspots and the Overview top hotspots hold no .ombutocode/ file', () => {
      expect(excluded.hotspotsHistory).toBe(true);
      expect(excluded.hotspotPaths.length).toBeGreaterThan(0);
      expect(excluded.hotspotPaths.some(hasExcluded)).toBe(false);
      expect(excluded.topHotspotPaths.some(hasExcluded)).toBe(false);
      expect(excluded.treemapPaths.some(hasExcluded)).toBe(false);
    });

    it('Overview counts no .ombutocode/ file, commit or contributor', () => {
      expect(excluded.overview.available).toBe(true);
      expect(excluded.overview.summary.files).toBe(2);
      expect(excluded.overview.summary.commits).toBeLessThan(included.overview.summary.commits);
      expect(excluded.overview.summary.contributors).toBe(1); // Ann only
    });

    it('Commit History leaves out tooling-only commits and their author', () => {
      expect(excluded.commitSubjects).not.toContain('Add tooling');
      expect(excluded.commitSubjects).not.toContain('fix tooling');
      expect(excluded.commitAuthors).toEqual([ANN.name]);
      expect(excluded.stats.totalAuthors).toBe(1);
    });

    // Defect EXCL-008: dropping a commit whose files are all excluded leaves
    // its child's parent_shas pointing at a sha that is not in raw_commit, so
    // every walk from HEAD (Commit History, Overview commit count, churn)
    // stops there and loses the included commits behind it (here c1 'Initial').
    // These are `it.fails` until EXCL-008 lands; EXCL-008 turns them into `it`.
    describe('included commits behind a dropped commit (defect EXCL-008)', () => {
      it.fails('Commit History keeps every included commit', () => {
        expect(excluded.commitTotal).toBe(2);
        expect(excluded.commitSubjects).toEqual(['Mixed change', 'Initial']);
      });

      it.fails('Overview counts every included commit', () => {
        expect(excluded.overview.summary.commits).toBe(2); // c1, c4
      });

      it.fails('Hotspots churn of an included file counts its commits behind the dropped one', () => {
        expect(excluded.appChurn).toBe(2); // c1, c4
      });
    });
  });

  describe('after removing the exclusion and re-analysing', () => {
    it('Size & Inventory totals include .ombutocode/ files again', () => {
      expect(included.totals.files).toBe(4);
      expect(included.totals.lines).toBeGreaterThan(excluded.totals.lines);
      expect(included.inventory.folders.map((f) => f.folder).some((f) => f.startsWith('.ombutocode'))).toBe(true);
    });

    it('the Files tree shows .ombutocode/ again', () => {
      expect(included.treeFileCount).toBe(4);
      expect(included.treePaths).toContain('.ombutocode');
      expect(included.treePaths).toContain('.ombutocode/src/runner.js');
      expect(included.searchHits).toContain('.ombutocode/src/runner.js');
    });

    it('Complexity shows the .ombutocode/ function again', () => {
      expect(included.complexity.topFunctions.some((f) => f.path === '.ombutocode/src/runner.js')).toBe(true);
    });

    it('Hotspots rank the .ombutocode/ file again', () => {
      expect(included.hotspotPaths).toContain('.ombutocode/src/runner.js');
      expect(included.treemapPaths).toContain('.ombutocode/src/runner.js');
      expect(included.appChurn).toBe(2);
    });

    it('Overview counts the tooling commits and contributor again', () => {
      expect(included.overview.summary.files).toBe(4);
      expect(included.overview.summary.commits).toBe(4);
      expect(included.overview.summary.contributors).toBe(2);
    });

    it('Commit History shows the tooling commits and author again', () => {
      expect(included.commitTotal).toBe(4);
      expect(included.commitSubjects).toEqual(['Mixed change', 'fix tooling', 'Add tooling', 'Initial']);
      expect(included.commitAuthors).toEqual([ANN.name, TOOL.name]);
      expect(included.stats.totalAuthors).toBe(2);
    });
  });
});
