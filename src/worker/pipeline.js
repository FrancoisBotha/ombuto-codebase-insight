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
//
// The AI enrichment stage (AIEXP-002) is async: it asks main for module
// summaries (AI_REQUEST) and waits for the answers (AI_RESPONSE), which this
// loop routes to the requester. The Embed code stage (SEMRET-004) asks for
// embeddings the same way (AI_REQUEST kind 'embed'). Such a run returns a promise; the database
// stays open until it settles, and a START_RUN that arrives meanwhile waits
// for it.
import { WORKER_MSG } from '../shared/ipcChannels.js';
import { openInsightDb } from '../shared/db/insightDb.js';
import { runPipeline } from './stageRunner.js';
import { STAGES } from './stages/index.js';
import { ensureGrammarsLoaded } from './parse/grammarLoader.js';
import { createDepsSecretsStage, DEPS_SECRETS_STAGE_ID } from './stages/depsSecrets.js';
import { createSyncAdvisoryLookup, createSyncRegistryLookup } from './deps/lookups/syncBridge.js';
import { createAiRequester } from './aiRequester.js';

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
 * @param {{timeoutMs?: number}} [options.aiRequests]  AI request options (tests)
 */
export function attachWorker(port, { stages = STAGES, openDb = openInsightDb, ready = null, aiRequests = {} } = {}) {
  const post = (msg) => port.postMessage(msg);
  const ai = createAiRequester(post, aiRequests);
  // Once settled (either way), runs start synchronously on receipt again.
  let isReady = !ready;
  const settled = ready ? ready.then(() => undefined, () => undefined).then(() => { isReady = true; }) : null;
  /** The async run in flight (AI enrichment awaiting main), or null. */
  let inFlight = null;

  const postStartFailure = (repoId, headSha, err) =>
    post({
      type: WORKER_MSG.RUN_FAILED,
      runId: null,
      repoId: repoId ?? null,
      commitSha: headSha ?? null,
      stage: null,
      error: errorMessage(err),
    });

  function handleStartRun(msg) {
    // exclusions (epic 15) is optional; the stage runner defaults it to [].
    // onlineLookups (epic 8 FR-054) and secretScan (epic 9 FR-060) are optional;
    // the stage runner defaults both to true. ownershipRisks (OVHS-006) is
    // optional and defaults to 'auto'. moduleSummaries (epic 12 FR-079)
    // is optional and defaults to false. historyMonths (epic 14 FR-092) is
    // optional; null or absent means full history. semanticSearch and
    // embeddingModel (epic 16 SEMRET-004) are optional; absent means the
    // Embed code stage is skipped.
    const {
      repoPath,
      repoId,
      userDataDir,
      headSha,
      branch,
      committedAt,
      exclusions,
      onlineLookups,
      secretScan,
      ownershipRisks,
      moduleSummaries,
      historyMonths,
      semanticSearch,
      embeddingModel,
      // FLOW-002: the repo's user entry points, optional (default []).
      userEntryPoints,
      // SECF-008: the repo's security suppression rules, optional (default []).
      securitySuppressions,
      // AUTHID-009: the repo's author aliases, optional (default []).
      authorAliases,
      // PIPE-004: the repo's stage switches, optional (absent = all on).
      stages: stageSwitches,
    } = msg;
    let db = null;
    let pending = null;
    try {
      if (typeof userDataDir !== 'string' || userDataDir === '') {
        throw new TypeError('startRun.userDataDir is required');
      }
      db = openDb(repoPath, { userDataPath: userDataDir });
      const out = runPipeline({
        db,
        stages,
        post,
        requestAi: (payload) => ai.request(payload),
        startRun: {
          repoPath,
          repoId,
          headSha,
          branch,
          committedAt,
          exclusions,
          onlineLookups,
          secretScan,
          ownershipRisks,
          moduleSummaries,
          historyMonths,
          semanticSearch,
          embeddingModel,
          userEntryPoints,
          securitySuppressions,
          authorAliases,
          stages: stageSwitches,
        },
      });
      if (out && typeof out.then === 'function') {
        const openDbHandle = db;
        pending = Promise.resolve(out)
          .catch((err) => postStartFailure(repoId, headSha, err))
          .finally(() => {
            if (openDbHandle?.open) openDbHandle.close();
            if (inFlight === pending) inFlight = null;
          });
        inFlight = pending;
      }
    } catch (err) {
      // Stage failures are already reported by the runner; this catches
      // everything before a run row exists (bad message, unopenable db).
      postStartFailure(repoId, headSha, err);
    } finally {
      if (!pending && db?.open) db.close();
    }
  }

  function startWhenFree(msg) {
    if (inFlight) inFlight.then(() => startWhenFree(msg));
    else handleStartRun(msg);
  }

  const onMessage = (event) => {
    const msg = event?.data;
    if (!msg || typeof msg !== 'object') return;
    switch (msg.type) {
      case WORKER_MSG.PING:
        post({ type: WORKER_MSG.PONG });
        break;
      case WORKER_MSG.START_RUN:
        if (isReady) startWhenFree(msg);
        else settled.then(() => startWhenFree(msg));
        break;
      case WORKER_MSG.AI_RESPONSE:
        ai.handleResponse(msg);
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
