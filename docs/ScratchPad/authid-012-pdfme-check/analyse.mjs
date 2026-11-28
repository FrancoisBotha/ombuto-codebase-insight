// AUTHID-012: analyse a repository headless with this checkout's pipeline into
// a throw-away user-data folder (never the app's own insight.db), the same
// way docs/ScratchPad/krisk-005-pdfme-check/analyse.mjs does. AI stages and
// online lookups off (identity, ownership and machine share need neither).
// With --aliases <file> the run gets that author alias list (the shape
// Repository Settings > Contributors stores, AUTHID-009) as startRun.authorAliases.
//
//   node docs/ScratchPad/authid-012-pdfme-check/analyse.mjs <repoPath> <userDataDir> [--aliases <file>] [exclusion]...
//
// Prints the insight.db path; read it with scripts/identity-baseline.mjs.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';

const argv = process.argv.slice(2);
let authorAliases = [];
const at = argv.indexOf('--aliases');
if (at !== -1) {
  authorAliases = JSON.parse(fs.readFileSync(argv[at + 1], 'utf8'));
  argv.splice(at, 2);
}
const [repoPath, userDataPath, ...exclusions] = argv;
const git = (args) => execFileSync('git', ['-C', repoPath, ...args], { encoding: 'utf8' }).trim();
await ensureGrammarsLoaded();
const headSha = git(['rev-parse', 'HEAD']);
const committedAt = Number(git(['log', '-1', '--format=%ct', 'HEAD']));
const db = openInsightDb(repoPath, { userDataPath });
try {
  const t = performance.now();
  let result = runPipeline({
    db,
    stages: STAGES,
    post: () => {},
    retention: false,
    startRun: {
      repoPath,
      repoId: repoId(repoPath),
      headSha,
      branch: 'main',
      committedAt,
      exclusions,
      onlineLookups: false,
      moduleSummaries: false,
      authorAliases,
    },
  });
  if (result && typeof result.then === 'function') result = await result;
  console.log(`status ${result.status} in ${Math.round(performance.now() - t)} ms${result.error ? `: ${result.error}` : ''}`);
  console.log(result.stages.map((s) => `${s.stage}:${s.status}`).join(' '));
} finally {
  db.close();
}
console.log(insightDbPath(repoId(repoPath), { userDataPath }));
