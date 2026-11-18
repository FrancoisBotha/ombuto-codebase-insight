// Pipeline worker (Electron utilityProcess). The only writer to the per-repo
// SQLite database (NFR-003). Main sends START_RUN; the worker opens insight.db,
// runs the registered stages through the stage runner and posts progress
// events back. A failed run never kills the worker: it reports RUN_FAILED and
// waits for the next message (NFR-004).
//
// Grammars load asynchronously (web-tree-sitter) while stages run
// synchronously, so the real worker loads them once at start-up and a
// START_RUN that arrives earlier waits for that `ready` promise. A grammar
// that fails to load only disables its language (NFR-007); the run still goes.
import { WORKER_MSG } from '../shared/ipcChannels.js';
import { openInsightDb } from '../shared/db/insightDb.js';
import { runPipeline } from './stageRunner.js';
import { STAGES } from './stages/index.js';
import { ensureGrammarsLoaded } from './parse/grammarLoader.js';
import { createDepsSecretsStage, DEPS_SECRETS_STAGE_ID } from './stages/depsSecrets.js';
import { createSyncAdvisoryLookup, createSyncRegistryLookup } from './deps/lookups/syncBridge.js';

function errorMessage(err) {
  return err instanceof Error ? err.message || String(err) : String(err);
}

/**
 * Attach the worker's message loop to a port (process.parentPort in the app,
 * a fake in tests). Returns the handler so a caller can detach it.
 *
 * @param {{on: Function, postMessage: Function}} port
 * @param {object} [options]
 * @param {Array} [options.stages=STAGES]   stage registry override (tests)
 * @param {Function} [options.openDb=openInsightDb]
 * @param {Promise<unknown>|null} [options.ready=null]  runs wait for this to settle (grammar loading)
 */
export function attachWorker(port, { stages = STAGES, openDb = openInsightDb, ready = null } = {}) {
  const post = (msg) => port.postMessage(msg);
  // Once settled (either way), runs start synchronously on receipt again.
  let isReady = !ready;
  const settled = ready ? ready.then(() => undefined, () => undefined).then(() => { isReady = true; }) : null;

  function handleStartRun(msg) {
    // exclusions (epic 15) is optional; the stage runner defaults it to [].
    // onlineLookups (epic 8 FR-054) and secretScan (epic 9 FR-060) are optional;
    // the stage runner defaults both to true.
    const { repoPath, repoId, userDataDir, headSha, branch, committedAt, exclusions, onlineLookups, secretScan } = msg;
    let db = null;
    try {
      if (typeof userDataDir !== 'string' || userDataDir === '') {
        throw new TypeError('startRun.userDataDir is required');
      }
      db = openDb(repoPath, { userDataPath: userDataDir });
      runPipeline({
        db,
        stages,
        post,
        startRun: { repoPath, repoId, headSha, branch, committedAt, exclusions, onlineLookups, secretScan },
      });
    } catch (err) {
      // Stage failures are already reported by the runner; this catches
      // everything before a run row exists (bad message, unopenable db).
      post({
        type: WORKER_MSG.RUN_FAILED,
        runId: null,
        repoId: repoId ?? null,
        commitSha: headSha ?? null,
        stage: null,
        error: errorMessage(err),
      });
    } finally {
      if (db?.open) db.close();
    }
  }

  const onMessage = (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case WORKER_MSG.PING:
        post({ type: WORKER_MSG.PONG });
        break;
      case WORKER_MSG.START_RUN:
        if (isReady) handleStartRun(msg);
        else settled.then(() => handleStartRun(msg));
        break;
      default:
        break;
    }
  };

  port.on('message', onMessage);
  return onMessage;
}

/**
 * The stage list the real worker runs: the registry, with the deps_secrets
 * stage given its online OSV lookup (DEPHL-004) and registry lookup
 * (DEPHL-005). Only here does the pipeline get network access; the stage
 * still sends nothing when the run's onlineLookups flag is off. When
 * `lookups` is passed, a lookup it leaves out is not wired in (tests).
 */
export function withOnlineLookups(
  stages = STAGES,
  { lookupAdvisories = null, lookupRegistries = null } = { lookupAdvisories: createSyncAdvisoryLookup(), lookupRegistries: createSyncRegistryLookup() },
) {
  return stages.map((s) => (s.id === DEPS_SECRETS_STAGE_ID ? createDepsSecretsStage({ lookupAdvisories, lookupRegistries }) : s));
}

if (process.parentPort) {
  // ensureGrammarsLoaded never rejects for a bad grammar; the catch covers
  // anything unexpected so a run can still start (every language then errors).
  attachWorker(process.parentPort, { stages: withOnlineLookups(), ready: ensureGrammarsLoaded().catch(() => null) });
}
