// AIDIAG-001 spike: analyse a real repository with the real pipeline worker
// (attachWorker + the registered STAGES, no stubs) into a throwaway userData
// folder, so the skeleton builders read a current-schema insight.db. Online
// lookups, the secret scan, module summaries and embeddings are off: the
// bench needs modules, module edges, infrastructure nodes and direct packages.
//
//   node scripts/spikes/aidiag-001/analyse.mjs <repoPath> [--out <userDataDir>]
//
// Prints { repoPath, userDataDir, headSha, durationMs } as JSON. The repo is
// only read (git objects and the working tree).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { repoId } from '../../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';
import { attachWorker } from '../../../src/worker/pipeline.js';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';

export function runWorker({ repoPath, userDataDir, headSha, branch }) {
  return new Promise((resolve) => {
    let handler = null;
    const port = {
      on: (_event, fn) => {
        handler = fn;
      },
      postMessage: (msg) => {
        if (msg.type === WORKER_MSG.RUN_COMPLETED || msg.type === WORKER_MSG.RUN_FAILED) resolve(msg);
        else if (msg.type === WORKER_MSG.STAGE_STARTED || msg.type === 'stage-started') process.stderr.write(`  stage ${msg.stage ?? ''}\n`);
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
        branch,
        committedAt: Math.floor(Date.now() / 1000),
        onlineLookups: false,
        secretScan: false,
        moduleSummaries: false,
        semanticSearch: false,
        historyMonths: 12,
      },
    });
  });
}

const isEntry = path.resolve(process.argv[1] ?? '') === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));

if (isEntry) {
  const args = process.argv.slice(2);
  const repoPath = path.resolve(args[0] ?? '.');
  const outIdx = args.indexOf('--out');
  const userDataDir = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : fs.mkdtempSync(path.join(os.tmpdir(), 'aidiag001-'));
  const git = (a) => execFileSync('git', a, { cwd: repoPath, encoding: 'utf8' }).trim();
  const headSha = git(['rev-parse', 'HEAD']);
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD']);
  const t0 = performance.now();
  const msg = await runWorker({ repoPath, userDataDir, headSha, branch });
  const out = { repoPath, userDataDir, headSha, result: msg.type, error: msg.error ?? null, durationMs: Math.round(performance.now() - t0) };
  console.log(JSON.stringify(out, null, 2));
  process.exit(msg.type === WORKER_MSG.RUN_COMPLETED ? 0 : 1);
}
