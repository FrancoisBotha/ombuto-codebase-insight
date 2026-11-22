#!/usr/bin/env node
// SECF-001 spike: adds epic 27 flow reach to the findings scan.mjs wrote, and
// measures the real Extract files stage time.
//
// Runs the full registered pipeline (online lookups and AI off) for the
// repository's HEAD into a throw-away insight.db in the OS temp dir, then:
//   - reads metric_flow_file.by_kind per path (production entry points
//     reaching the file, by kind; epic 27) and keeps the count of request
//     entry points (http_route, message, ipc). The spike ladder promotes a
//     finding with a non-literal, interpolated or source argument to high
//     when its file is reached by one. The real ladder (epic 29 ticket 5) uses the
//     enclosing function; file level is the spike's approximation.
//   - prints the Extract files stage's wall-clock time, the denominator for
//     the NFR-058 budget (matcher time comes from scan.mjs).
// The per-file reach and stage times are saved next to scan.mjs's findings
// (OS temp dir, secf-001-<repo>.reach.json) so scan.mjs can join them on
// later runs without re-running the pipeline; a findings file named on the
// command line gets `reach` and `confidenceWithReach` added at once.
//
// Usage: node scripts/spikes/secf-001/reach.mjs <repo-dir> [findings.json]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { applyReach, reachFileFor, REQUEST_ENTRY_KINDS } from './ladder.mjs';

const [repo, findingsFile] = process.argv.slice(2);
if (!repo) {
  console.error('usage: node scripts/spikes/secf-001/reach.mjs <repo-dir> [findings.json]');
  process.exit(2);
}

await ensureGrammarsLoaded();
const repoPath = path.resolve(repo);
const headSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim();
const committedAt = Number(execFileSync('git', ['log', '-1', '--format=%ct'], { cwd: repoPath, encoding: 'utf8' }).trim());
const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'secf001-userdata-'));
const stageMs = {};
const db = openInsightDb(repoPath, { userDataPath });
let reach;
let totalMs;
try {
  const t = performance.now();
  const result = runPipeline({
    db,
    stages: STAGES,
    post: (msg) => {
      if (msg.type === WORKER_MSG.STAGE_COMPLETED) stageMs[msg.stage] = msg.durationMs;
    },
    startRun: { repoPath, repoId: repoId(repoPath), headSha, branch: 'main', committedAt, exclusions: [], onlineLookups: false, moduleSummaries: false },
  });
  if (result && typeof result.then === 'function') throw new Error('the run went async (AI enrichment should be off)');
  if (result.status !== 'done') throw new Error(`run ${result.status}: ${result.error}`);
  totalMs = Math.round(performance.now() - t);
  // Only entry points that take outside requests count (REQUEST_ENTRY_KINDS):
  // being reached from `main` or a CLI command says nothing about who
  // controls a value (decision recorded in docs/ScratchPad/secf-001-spike.md).
  reach = new Map(
    db.prepare('SELECT path, by_kind FROM metric_flow_file WHERE commit_sha = ?').all(headSha).map((r) => {
      const byKind = JSON.parse(r.by_kind || '{}');
      return [r.path, REQUEST_ENTRY_KINDS.reduce((n, k) => n + (byKind[k] ?? 0), 0)];
    }),
  );
} finally {
  db.close();
  fs.rmSync(userDataPath, { recursive: true, force: true });
}

const summary = { repo: path.basename(repoPath), head: headSha.slice(0, 9), totalMs, stageMs, reachedFiles: reach.size };
fs.writeFileSync(reachFileFor(repoPath), JSON.stringify({ ...summary, reach: Object.fromEntries(reach) }));
if (findingsFile && fs.existsSync(findingsFile)) {
  const findings = JSON.parse(fs.readFileSync(findingsFile, 'utf8'));
  summary.byConfidenceWithReach = applyReach(findings, reach);
  fs.writeFileSync(findingsFile, JSON.stringify(findings, null, 2));
}
console.log(JSON.stringify(summary, null, 2));
