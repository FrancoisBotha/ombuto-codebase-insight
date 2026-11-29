// SCORE-008: analyse a repository headless with this checkout's pipeline into
// a throw-away user-data folder (never the app's own insight.db), the same
// way scripts/bench-reanalysis.mjs runs it. AI stages and module summaries
// off; full history; secret scan on; online dependency lookups (OSV.dev and
// the registries) only with --online, as the app's pdfme setting has them.
//
//   node docs/ScratchPad/score-008-pdfme-check/analyse.mjs <repoPath> <userDataDir> [--online] [exclusion]...
//
// Prints the insight.db path; read it with figures.mjs.
import { execFileSync } from 'node:child_process';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { withOnlineLookups } from '../../../src/worker/pipeline.js';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';

const argv = process.argv.slice(2);
const online = argv.includes('--online');
const [repoPath, userDataPath, ...exclusions] = argv.filter((a) => a !== '--online');
const git = (args) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();

await ensureGrammarsLoaded();
const headSha = git(['rev-parse', 'HEAD']);
const committedAt = Number(git(['log', '-1', '--format=%ct', 'HEAD']));
const db = openInsightDb(repoPath, { userDataPath });
try {
  const t = performance.now();
  let result = runPipeline({
    db,
    stages: online ? withOnlineLookups(STAGES) : STAGES,
    post: () => {},
    retention: false,
    startRun: { repoPath, repoId: repoId(repoPath), headSha, branch: 'main', committedAt, exclusions, onlineLookups: online, secretScan: true, moduleSummaries: false },
  });
  if (result && typeof result.then === 'function') result = await result;
  console.log(`status ${result.status} in ${Math.round(performance.now() - t)} ms${result.error ? `: ${result.error}` : ''}`);
  console.log(result.stages.map((s) => `${s.stage}:${s.status}`).join(' '));
} finally {
  db.close();
}
console.log(insightDbPath(repoId(repoPath), { userDataPath }));
