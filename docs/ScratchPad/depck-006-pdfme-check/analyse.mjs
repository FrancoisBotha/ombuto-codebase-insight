// DEPCK-006: analyse a repository headless with this checkout's pipeline into
// a throw-away user-data folder (never the app's own insight.db), the same
// way scripts/bench-reanalysis.mjs runs it. AI stages off. Online dependency
// lookups (OSV.dev and the registries) only with --online.
//
//   node docs/ScratchPad/depck-006-pdfme-check/analyse.mjs <repoPath> <userDataDir> [--online] [--budget-ms N] [exclusion]...
//
// --budget-ms N lowers the per-registry time budget (REGISTRY_BUDGET_MS,
// 240 s) for this run only: the registry lookup runs lowBudgetRegistries.mjs
// in the sync bridge's worker thread instead of registries/index.js. Product
// code is unchanged.
//
// Prints the insight.db path; read it with scripts/dependency-baseline.mjs.
import { execFileSync } from 'node:child_process';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { withOnlineLookups } from '../../../src/worker/pipeline.js';
import { createSyncAdvisoryLookup, createSyncRegistryLookup } from '../../../src/worker/deps/lookups/syncBridge.js';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';

const argv = process.argv.slice(2);
const online = argv.includes('--online');
const budgetAt = argv.indexOf('--budget-ms');
const budgetMs = budgetAt === -1 ? null : Number(argv[budgetAt + 1]);
const rest = argv.filter((a, i) => a !== '--online' && (budgetAt === -1 || (i !== budgetAt && i !== budgetAt + 1)));
const [repoPath, userDataPath, ...exclusions] = rest;
const git = (args) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();

function stagesFor() {
  if (!online) return STAGES;
  if (budgetMs === null) return withOnlineLookups(STAGES);
  // Worker threads share process.env, so the scratch module reads the budget there.
  process.env.DEPCK006_REGISTRY_BUDGET_MS = String(budgetMs);
  return withOnlineLookups(STAGES, {
    lookupAdvisories: createSyncAdvisoryLookup(),
    lookupRegistries: createSyncRegistryLookup({
      moduleUrl: new URL('./lowBudgetRegistries.mjs', import.meta.url).href,
      exportName: 'lookupRegistriesLowBudget',
    }),
  });
}

await ensureGrammarsLoaded();
const headSha = git(['rev-parse', 'HEAD']);
const committedAt = Number(git(['log', '-1', '--format=%ct', 'HEAD']));
const db = openInsightDb(repoPath, { userDataPath });
try {
  const t = performance.now();
  let result = runPipeline({
    db,
    stages: stagesFor(),
    post: () => {},
    retention: false,
    startRun: { repoPath, repoId: repoId(repoPath), headSha, branch: 'main', committedAt, exclusions, onlineLookups: online, moduleSummaries: false },
  });
  if (result && typeof result.then === 'function') result = await result;
  console.log(`status ${result.status} in ${Math.round(performance.now() - t)} ms${result.error ? `: ${result.error}` : ''}`);
  console.log(result.stages.map((s) => `${s.stage}:${s.status}`).join(' '));
} finally {
  db.close();
}
console.log(insightDbPath(repoId(repoPath), { userDataPath }));
