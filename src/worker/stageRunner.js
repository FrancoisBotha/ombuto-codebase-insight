// Stage runner: runs the registered pipeline stages for one commit with
// pipeline_run / pipeline_stage bookkeeping and progress events (Architecture
// §3, NFR-003/004). Pure: takes an open insight.db, a stage list and a `post`
// callback, so tests drive it without a utilityProcess. src/worker/pipeline.js
// wires it to parentPort.
//
// A stage is `{ id, label, run }`. `run(ctx)` is synchronous and executes inside
// its own transaction (better-sqlite3 transactions cannot span awaits); it
// returns the number of rows written (or `{ rowsWritten }`). A stage with
// `run: null` is not implemented yet and is recorded as `skipped`. Re-running a
// stage for the same commit must produce the same rows (idempotent writes).
//
// A stage may instead return `{ skipped: '<human-readable reason>' }` when it
// ran but could not do its work (extract_history on a shallow clone): it is
// recorded as `skipped` with the reason in pipeline_stage.error, and the run
// continues. A stage flagged `ownsTransactions: true` is called outside any
// runner transaction and commits its own batches (large inputs such as git
// history); it must still be idempotent.
//
// A stage that finished but hit non-fatal problems (extract_blame: one file's
// blame failed) returns `{ rowsWritten, warning: '<text>' }`. It is recorded
// as `done` with the warning in pipeline_stage.error and on STAGE_COMPLETED.
//
// A stage flagged `async: true` (ai_enrichment, AIEXP-002) runs outside any
// runner transaction and may return a promise; runPipeline then returns a
// promise for the run result, and later stages run once it settles. A stage
// that returns synchronously (e.g. `{ skipped }`) keeps the whole run
// synchronous. A stage flagged `optional: true` that fails is recorded as
// `failed` (STAGE_FAILED) but the run carries on and can still be `done`.
//
// A stage may also return `stats` (a plain JSON-safe object, e.g. transform's
// `{ imports: { resolved, unresolved } }`). It is passed through on
// STAGE_COMPLETED only; nothing is stored for it (no schema change), so a stage
// that needs it after the run also writes a warning note.
//
// Before the run row is written, a run whose exclusions differ from the
// latest pipeline_run's empties the database first (src/worker/exclusionsRebuild.js,
// FR-095): extraction reuses stored blobs, which is only sound under one list.
// Likewise a run whose stored extractor version (schema_meta extract_version,
// src/worker/extractVersion.js) differs from EXTRACT_VERSION, or is missing
// on a database with earlier runs (FR-105); RUN_STARTED then carries
// `rebuildReason`. A `done` run records EXTRACTOR_VERSION (EXTRACT_VERSION plus the security catalogue version).
//
// After a run whose stages all finished (status `done`), the snapshot
// retention rule runs (src/worker/snapshotRetention.js, FR-088): earlier
// snapshots are kept per that rule, and raw rows no remaining snapshot
// references are pruned. It is housekeeping: a failure there is reported on
// the result's `retention.error` and never fails the run. A failed run prunes
// nothing.
//
// Per-repo stage switches (epic 32 FR-189, PIPE-004): startRun.stages is
// `{[switchId]: boolean}` (src/shared/pipeline/stageSwitches.js); missing,
// or a missing id, means on. They are resolved against the global settings
// (secretScan, moduleSummaries, semanticSearch), which win: a stage that is
// off in Settings runs as before and skips or clears as it always has. A
// stage whose switches are all off for this repo is recorded as `skipped`
// with "Off for this repo" (or "Needs Extract history" for Extract blame)
// and its run is never called, so its delete-then-insert step does not run
// and none of its rows change. deps_secrets has two switches: it is skipped
// only when both are off, and otherwise gets ctx.dependenciesSwitch /
// ctx.secretScanSwitch (false = that part is skipped, not cleared). Stages
// also get ctx.secretFindingsCarried, true once the secret findings were
// carried to this commit (PIPE-008), so Load reporting reports them. Just
// before Load reporting (or at the end, if it is not registered) the
// carry-forward step copies commit-keyed results of switched-off stages to
// the new commit (src/worker/carryForward.js). pipeline_run.stage_switches
// records `{[switchId]: {state, fromCommit}}`: written at run start and
// rewritten after carry-forward. A done result carries `stageSwitches` and
// `carryForward` (`{ copied, durationMs }`, or `{ error }`).
//
// Events posted, in order, all carrying `runId`, `repoId` and `commitSha`:
//   RUN_STARTED     { stages: [{ id, label }], rebuildReason }   (rebuildReason: string|null, FR-105)
//   STAGE_STARTED   { stage, label }
//   STAGE_PROGRESS  { stage, label, done, total, unit, message }   (from ctx.progress)
//   STAGE_COMPLETED { stage, label, rowsWritten, durationMs, warning, stats? }   (warning: string|null; stats only when the stage returned some)
//   STAGE_SKIPPED   { stage, label, reason }
//   STAGE_FAILED    { stage, label, error }
//   RUN_COMPLETED   { stages: [{ stage, status, rowsWritten }] }
//   RUN_FAILED      { stage, error }
import { WORKER_MSG } from '../shared/ipcChannels.js';
import { createPathMatcher, normalisePatterns } from '../shared/files/pathExclusions.js';
import { normaliseOwnershipRisksSetting } from '../shared/report/ownershipRisks.js';
import { normaliseUserEntryPoints } from '../shared/files/userEntryPoints.js';
import { normaliseSuppressionRules } from '../shared/security/suppressionRules.js';
import { normaliseAuthorAliases, resolveAuthorAliases } from '../shared/history/authorAliases.js';
import { rebuildIfExclusionsChanged, rebuildIfExtractVersionChanged } from './exclusionsRebuild.js';
import { EXTRACT_UPGRADE_REASON, recordExtractVersion } from './extractVersion.js';
import { applySnapshotRetention } from './snapshotRetention.js';
import { STAGE_SWITCHES, SWITCH_STATE, resolveSwitches } from '../shared/pipeline/stageSwitches.js';
import { carryForward, planStageSwitches } from './carryForward.js';

/** Load reporting: the carry-forward step runs just before it (epic 32 §8). */
const LOAD_REPORTING_STAGE_ID = 'load_reporting';

const nowSeconds = () => Math.floor(Date.now() / 1000);

function errorMessage(err) {
  if (err instanceof Error) return err.message || String(err);
  return typeof err === 'string' ? err : JSON.stringify(err);
}

function validateStart(startRun) {
  if (!startRun || typeof startRun !== 'object') throw new TypeError('stageRunner: startRun message is required');
  const { repoPath, repoId, headSha } = startRun;
  if (typeof repoPath !== 'string' || repoPath === '') throw new TypeError('stageRunner: startRun.repoPath is required');
  if (typeof repoId !== 'string' || repoId === '') throw new TypeError('stageRunner: startRun.repoId is required');
  if (typeof headSha !== 'string' || !/^[0-9a-f]{7,64}$/i.test(headSha)) {
    throw new TypeError('stageRunner: startRun.headSha must be a commit sha');
  }
  if (startRun.exclusions !== undefined && startRun.exclusions !== null && !Array.isArray(startRun.exclusions)) {
    throw new TypeError('stageRunner: startRun.exclusions must be an array of patterns');
  }
  const switches = startRun.stages;
  if (switches !== undefined && switches !== null && (typeof switches !== 'object' || Array.isArray(switches))) {
    throw new TypeError('stageRunner: startRun.stages must be an object of per-repo stage switches ({switchId: boolean})');
  }
  const months = startRun.historyMonths;
  if (months !== undefined && months !== null && !(Number.isInteger(months) && months > 0 && months <= 1200)) {
    throw new TypeError('stageRunner: startRun.historyMonths must be a positive whole number of months, or null for full history');
  }
}

/** A frozen { id, dimensions } for a usable embedding model reference, else null. */
function embeddingModelOf(model) {
  if (!model || typeof model !== 'object') return null;
  const { id, dimensions } = model;
  if (typeof id !== 'string' || id === '' || !Number.isSafeInteger(dimensions) || dimensions <= 0) return null;
  return Object.freeze({ id, dimensions });
}

function validateStages(stages) {
  if (!Array.isArray(stages)) throw new TypeError('stageRunner: stages must be an array');
  const ids = new Set();
  for (const s of stages) {
    if (!s || typeof s.id !== 'string' || typeof s.label !== 'string') {
      throw new TypeError('stageRunner: every stage needs a string id and label');
    }
    if (s.run !== null && s.run !== undefined && typeof s.run !== 'function') {
      throw new TypeError(`stageRunner: stage ${s.id} run must be a function or null`);
    }
    if (ids.has(s.id)) throw new TypeError(`stageRunner: duplicate stage id ${s.id}`);
    ids.add(s.id);
  }
}

/**
 * Run the pipeline for one commit.
 *
 * @param {object} args
 * @param {import('better-sqlite3').Database} args.db  open, writable insight.db
 * @param {Array<{id: string, label: string, run: ((ctx: object) => number | {rowsWritten?: number}) | null}>} args.stages
 * @param {(event: object) => void} args.post  receives each progress event
 * @param {{repoPath: string, repoId: string, headSha: string, branch?: string|null, committedAt?: number|null,
 *          exclusions?: string[], onlineLookups?: boolean, secretScan?: boolean, ownershipRisks?: 'auto'|boolean,
 *          moduleSummaries?: boolean,
 *          historyMonths?: number|null, semanticSearch?: boolean,
 *          embeddingModel?: {id: string, dimensions: number}|null, userEntryPoints?: string[],
 *          securitySuppressions?: Array<{ruleId: string, path?: string|null}>,
 *          authorAliases?: Array<{authors: Array<{name: string, email: string}>, kind?: string, standalone?: boolean}>,
 *          stages?: Record<string, boolean>|null}} args.startRun
 *          authorAliases: the repo's author aliases (AUTHID-009), entries by (name, email), default [];
 *          stages get them as ctx.authorAliases resolved to raw_author ids;
 *          stages: the repo's stage switches (epic 32, PIPE-004), `{[switchId]: boolean}`; missing = all on;
 *          userEntryPoints: the repo's user entry points (FLOW-002), file paths or path#symbol, default [];
 *          securitySuppressions: the repo's security suppression rules (SECF-008), [{ruleId, path}], default [];
 *          exclusions: path patterns to leave out (epic 15), default []; onlineLookups: the "Online dependency
 *          lookups" setting (epic 8 FR-054), default true; secretScan: the "Secret scan" setting (epic 9 FR-060),
 *          default true; ownershipRisks: the repo's "single-owner risks" setting (OVHS-006), default 'auto';
 *          moduleSummaries: the "Module summaries (LLM)" setting (epic 12 FR-079), default false;
 *          historyMonths: the history range (epic 14 FR-092) in months back from the analysed commit, default
 *          null (full history). Extract history records the window start in raw_snapshot.history_since;
 *          semanticSearch: the "Semantic search" setting (epic 16 FR-101), default false; embeddingModel: the
 *          downloaded embedding model's registry id and vector length, null when none is ready. Embed code is
 *          skipped unless semanticSearch is on and embeddingModel is set
 * @param {((request: object) => Promise<object>) | null} [args.requestAi]  sends an AI request to main and resolves
 *          with its answer (src/worker/aiRequester.js). Stages get it as ctx.requestAi, with runId, repoId and
 *          commitSha added; null when there is no AI service.
 * @param {{keepCount?: number, isCommitOnRef?: (sha: string) => boolean|null} | false} [args.retention]
 *          options for the snapshot retention rule (src/worker/snapshotRetention.js) applied after a `done` run;
 *          false skips it (tests)
 * @returns {RunResult | Promise<RunResult>}  synchronous unless an `async` stage returned a promise
 *
 * @typedef {{runId: number, status: 'done'|'failed', error: string|null,
 *            stages: Array<{stage: string, status: string, rowsWritten: number|null}>,
 *            stageSwitches?: Record<string, {state: string, fromCommit: string|null}>,
 *            carryForward?: {copied: Record<string, number>, durationMs: number} | {error: string} | null,
 *            retention?: object}} RunResult  retention: what the retention rule deleted (or `{ error }`), done runs only;
 *            stageSwitches / carryForward: done runs only (PIPE-004)
 */
export function runPipeline({ db, stages, post = () => {}, startRun, requestAi = null, retention = {} }) {
  validateStart(startRun);
  validateStages(stages);
  const { repoPath, repoId, headSha: commitSha } = startRun;
  const branch = startRun.branch ?? null;
  // Exclusions (epic 15, FR-094): normalised once, recorded on pipeline_run and
  // handed to every stage with a matcher. Extract files / Extract history
  // filter paths; later stages read raw_* and need nothing more.
  const exclusions = Object.freeze(normalisePatterns(startRun.exclusions ?? []));
  const isExcluded = createPathMatcher(exclusions);
  // Online dependency lookups (FR-054): only an explicit false turns them off,
  // so a run started without the flag gets the setting's default (on).
  const onlineLookups = startRun.onlineLookups !== false;
  // Secret scan (FR-060): likewise on unless explicitly false.
  const secretScan = startRun.secretScan !== false;
  // Single-owner risks (OVHS-006, FR-150): the repo's 'auto' | true | false
  // setting; anything else (absent) is 'auto'. Load reporting resolves 'auto'.
  const ownershipRisks = normaliseOwnershipRisksSetting(startRun.ownershipRisks);
  // Module summaries (FR-079): off unless explicitly true, so a run started
  // without the flag makes no AI request.
  const moduleSummaries = startRun.moduleSummaries === true;
  // History range (FR-092): months of history the window-based transforms
  // use; null = full history. Extract history turns it into
  // raw_snapshot.history_since.
  const historyMonths = startRun.historyMonths ?? null;
  // Semantic search (FR-101): off unless explicitly true, so a run started
  // without the flag makes no embed request. embeddingModel is the
  // downloaded embedding model main found at run start, else null.
  const semanticSearch = startRun.semanticSearch === true;
  const embeddingModel = embeddingModelOf(startRun.embeddingModel);
  // User entry points (FLOW-002, FR-167): the repo's "Entry points" setting,
  // normalised; Transform applies them. Not part of any rebuild key, so a
  // changed list reuses every extracted blob and only Transform's rows change.
  const userEntryPoints = Object.freeze(normaliseUserEntryPoints(startRun.userEntryPoints ?? []));
  // Security suppression rules (SECF-008, FR-177): the repo's "Suppressions"
  // setting, normalised; Transform marks matching findings suppressed (repo).
  // Not part of any rebuild key, so a changed list re-matches no blob and only
  // metric_security_finding changes.
  const securitySuppressions = Object.freeze(normaliseSuppressionRules(startRun.securitySuppressions ?? []));
  // Author aliases (epic 46 FR-224, AUTHID-009): the repository's alias list,
  // entries naming records by (name, email), normalised once. Stages get it as
  // ctx.authorAliases resolved to raw_author ids when the stage starts (after
  // Extract history added this run's authors), the form resolveIdentities
  // takes. Not part of any rebuild key: a changed list only changes
  // Transform's output.
  const authorAliasEntries = Object.freeze(normaliseAuthorAliases(startRun.authorAliases ?? []));
  const authorAliasesNow = () =>
    Object.freeze(
      authorAliasEntries.length === 0
        ? []
        : resolveAuthorAliases(authorAliasEntries, db.prepare('SELECT id, name, email FROM raw_author').all()),
    );
  // Per-repo stage switches (epic 32, PIPE-004), resolved against the global
  // settings as this run reads them (an absent moduleSummaries or
  // semanticSearch is off, so those stages are off_global).
  const resolvedSwitches = resolveSwitches(startRun.stages ?? {}, { secretScan, moduleSummaries, semanticSearch });
  const isRepoOff = (id) => resolvedSwitches[id]?.state === SWITCH_STATE.OFF;
  /** The skip reason when every switch of `stageId` is off for this repo, else null. */
  const offReasonFor = (stageId) => {
    const own = STAGE_SWITCHES.filter((s) => s.stage === stageId);
    if (own.length === 0 || !own.every((s) => isRepoOff(s.id))) return null;
    return resolvedSwitches[own[0].id].reason;
  };

  const q = {
    upsertSnapshot: db.prepare(`
      INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at)
      VALUES (@commitSha, @branch, @committedAt, @analysedAt)
      ON CONFLICT(commit_sha) DO UPDATE SET
        branch = COALESCE(excluded.branch, raw_snapshot.branch),
        analysed_at = excluded.analysed_at`),
    // excluded_files is 0 when nothing is excluded; otherwise extract_files
    // counts the removed tracked files and updates it.
    insertRun: db.prepare(
      "INSERT INTO pipeline_run (commit_sha, started_at, status, exclusions, excluded_files) VALUES (?, ?, 'running', ?, ?)",
    ),
    insertStage: db.prepare("INSERT INTO pipeline_stage (run_id, stage, status) VALUES (?, ?, 'pending')"),
    stageRunning: db.prepare("UPDATE pipeline_stage SET status = 'running', started_at = ? WHERE run_id = ? AND stage = ?"),
    stageDone: db.prepare(
      "UPDATE pipeline_stage SET status = 'done', finished_at = ?, rows_written = ?, error = ? WHERE run_id = ? AND stage = ?",
    ),
    stageSkipped: db.prepare("UPDATE pipeline_stage SET status = 'skipped', started_at = ?, finished_at = ? WHERE run_id = ? AND stage = ?"),
    // A stage that ran but decided it could not do its work (e.g. shallow history).
    stageSkippedWithReason: db.prepare(
      "UPDATE pipeline_stage SET status = 'skipped', finished_at = ?, error = ? WHERE run_id = ? AND stage = ?",
    ),
    stageFailed: db.prepare("UPDATE pipeline_stage SET status = 'failed', finished_at = ?, error = ? WHERE run_id = ? AND stage = ?"),
    // A stage switched off for this repo: never started, so started = finished.
    stageSwitchedOff: db.prepare(
      "UPDATE pipeline_stage SET status = 'skipped', started_at = ?, finished_at = ?, error = ? WHERE run_id = ? AND stage = ?",
    ),
    runSwitches: db.prepare('UPDATE pipeline_run SET stage_switches = ? WHERE id = ?'),
    runDone: db.prepare("UPDATE pipeline_run SET status = 'done', finished_at = ? WHERE id = ?"),
    runFailed: db.prepare("UPDATE pipeline_run SET status = 'failed', finished_at = ?, error = ? WHERE id = ?"),
  };

  // Extraction is incremental (TREND-001), so a run with another extractor
  // version than the database holds (FR-105), or whose exclusions differ from
  // the previous run's (FR-095), starts from an empty database. Only the
  // version rebuild carries a reason for Indexing.
  const rebuildReason = rebuildIfExtractVersionChanged(db) ? EXTRACT_UPGRADE_REASON : null;
  rebuildIfExclusionsChanged(db, exclusions);

  // Run start: snapshot (idempotent per commit), run row and one pending row
  // per registered stage, in one transaction.
  const startedAt = nowSeconds();
  const runId = db.transaction(() => {
    q.upsertSnapshot.run({
      commitSha,
      branch,
      committedAt: startRun.committedAt ?? startedAt,
      analysedAt: startedAt,
    });
    const id = Number(
      q.insertRun.run(commitSha, startedAt, JSON.stringify(exclusions), exclusions.length === 0 ? 0 : null).lastInsertRowid,
    );
    for (const s of stages) q.insertStage.run(id, s.id);
    return id;
  })();
  // The switch record starts as planned (ran / off / off_global, with the
  // origin of an off switch's results); carry-forward updates it.
  const stageSwitches = planStageSwitches(db, resolvedSwitches, { runId, commitSha });
  q.runSwitches.run(JSON.stringify(stageSwitches), runId);
  let carried = null;
  /** The carry-forward step, once per run; housekeeping, so a failure is reported, not fatal. */
  function runCarryForward() {
    if (carried) return;
    try {
      const out = carryForward(db, stageSwitches, { runId, commitSha });
      q.runSwitches.run(JSON.stringify(stageSwitches), runId);
      carried = { copied: out.copied, durationMs: out.durationMs };
    } catch (err) {
      carried = { error: errorMessage(err) };
    }
  }

  const base = { runId, repoId, commitSha };
  const emit = (type, fields) => post({ type, ...base, ...fields });
  const summary = stages.map((s) => ({ stage: s.id, status: 'pending', rowsWritten: null }));
  // AI requests (AIEXP-002) go to main with the run's identity attached; the
  // stage only says what it wants (kind and target).
  const requestAiForRun = typeof requestAi === 'function' ? (payload) => requestAi({ ...payload, runId, repoId, commitSha }) : null;

  emit(WORKER_MSG.RUN_STARTED, { stages: stages.map((s) => ({ id: s.id, label: s.label })), rebuildReason });

  /** Normalises what a stage's run returned. */
  function outcomeOf(result) {
    if (result && typeof result === 'object' && typeof result.skipped === 'string' && result.skipped !== '') {
      return { skipped: result.skipped };
    }
    const n = typeof result === 'number' ? result : result?.rowsWritten;
    const warning = typeof result?.warning === 'string' && result.warning !== '' ? result.warning : null;
    const stats = result && typeof result === 'object' && result.stats && typeof result.stats === 'object' ? result.stats : null;
    return { rowsWritten: Number.isFinite(n) ? n : 0, warning, stats };
  }

  /** Records a stage that finished: skipped with a reason, or done. */
  function finishStage(i, outcome, startedMs) {
    const stage = stages[i];
    const stageFields = { stage: stage.id, label: stage.label };
    if (outcome.skipped) {
      q.stageSkippedWithReason.run(nowSeconds(), outcome.skipped, runId, stage.id);
      summary[i].status = 'skipped';
      emit(WORKER_MSG.STAGE_SKIPPED, { ...stageFields, reason: outcome.skipped });
      return;
    }
    q.stageDone.run(nowSeconds(), outcome.rowsWritten, outcome.warning, runId, stage.id);
    summary[i].status = 'done';
    summary[i].rowsWritten = outcome.rowsWritten;
    emit(WORKER_MSG.STAGE_COMPLETED, {
      ...stageFields,
      rowsWritten: outcome.rowsWritten,
      durationMs: Date.now() - startedMs,
      warning: outcome.warning,
      ...(outcome.stats ? { stats: outcome.stats } : {}),
    });
  }

  /**
   * Records a failed stage. An `optional` stage's failure leaves the run going
   * (returns null); any other stage's ends the run (returns the failed result).
   */
  function failStage(i, err) {
    const stage = stages[i];
    const message = errorMessage(err);
    const t = nowSeconds();
    q.stageFailed.run(t, message, runId, stage.id);
    summary[i].status = 'failed';
    emit(WORKER_MSG.STAGE_FAILED, { stage: stage.id, label: stage.label, error: message });
    if (stage.optional) return null;
    q.runFailed.run(t, message, runId);
    emit(WORKER_MSG.RUN_FAILED, { stage: stage.id, error: message });
    return { runId, status: 'failed', error: message, stages: summary };
  }

  /** Snapshot retention and pruning (FR-088) after a done run; never throws. */
  function applyRetention() {
    if (retention === false) return null;
    try {
      return applySnapshotRetention(db, { commitSha, repoPath, ...retention });
    } catch (err) {
      return { error: errorMessage(err) };
    }
  }

  /** Runs the stages from index `start`. Returns the result, or a promise for it once an async stage is awaited. */
  function runFrom(start) {
    for (let i = start; i < stages.length; i++) {
      const stage = stages[i];
      const stageFields = { stage: stage.id, label: stage.label };

      if (!stage.run) {
        const t = nowSeconds();
        q.stageSkipped.run(t, t, runId, stage.id);
        summary[i].status = 'skipped';
        emit(WORKER_MSG.STAGE_SKIPPED, { ...stageFields, reason: 'not implemented' });
        continue;
      }

      if (stage.id === LOAD_REPORTING_STAGE_ID) runCarryForward();

      // Switched off for this repo: skipped without calling run, so nothing
      // of the stage is deleted or rewritten.
      const offReason = offReasonFor(stage.id);
      if (offReason !== null) {
        const t = nowSeconds();
        q.stageSwitchedOff.run(t, t, offReason, runId, stage.id);
        summary[i].status = 'skipped';
        emit(WORKER_MSG.STAGE_SKIPPED, { ...stageFields, reason: offReason });
        continue;
      }

      const stageStartedAt = nowSeconds();
      const startedMs = Date.now();
      q.stageRunning.run(stageStartedAt, runId, stage.id);
      emit(WORKER_MSG.STAGE_STARTED, stageFields);

      const ctx = {
        db,
        runId,
        repoPath,
        repoId,
        commitSha,
        exclusions,
        isExcluded,
        onlineLookups,
        secretScan,
        // deps_secrets parts (PIPE-004): false = skipped, not cleared. Off in
        // Settings is not "off" here: the global secretScan keeps its behaviour.
        dependenciesSwitch: !isRepoOff('dependencies'),
        secretScanSwitch: !isRepoOff('secret_scan'),
        // Secret findings carried forward to this commit (PIPE-008): Load
        // reporting reports them like scanned ones. Read when the stage
        // starts, so it reflects the carry-forward step that just ran.
        secretFindingsCarried: stageSwitches.secret_scan?.state === SWITCH_STATE.CARRIED,
        ownershipRisks,
        moduleSummaries,
        historyMonths,
        semanticSearch,
        embeddingModel,
        userEntryPoints,
        securitySuppressions,
        // Resolved on first read, so only the stage that uses it (Transform) queries raw_author.
        get authorAliases() {
          const value = authorAliasesNow();
          Object.defineProperty(this, 'authorAliases', { value, enumerable: true });
          return value;
        },
        requestAi: requestAiForRun,
        stage: { id: stage.id, label: stage.label },
        progress: ({ done = null, total = null, unit = null, message = null } = {}) =>
          emit(WORKER_MSG.STAGE_PROGRESS, { ...stageFields, done, total, unit, message }),
      };

      let outcome;
      try {
        if (stage.async) {
          // An async stage runs outside any runner transaction; when it
          // returns a promise the rest of the run waits for it.
          const result = stage.run(ctx);
          if (result && typeof result.then === 'function') {
            return Promise.resolve(result).then(
              (value) => {
                finishStage(i, outcomeOf(value), startedMs);
                return runFrom(i + 1);
              },
              (err) => failStage(i, err) ?? runFrom(i + 1),
            );
          }
          outcome = outcomeOf(result);
        } else {
          const runStage = () => {
            const result = stage.run(ctx);
            if (result && typeof result.then === 'function') {
              throw new Error(`stage ${stage.id} returned a promise; stages must be synchronous`);
            }
            return outcomeOf(result);
          };
          // By default the stage's writes commit together or not at all; a stage
          // with `ownsTransactions` commits its own batches (large inputs).
          outcome = stage.ownsTransactions ? runStage() : db.transaction(runStage)();
        }
      } catch (err) {
        const failed = failStage(i, err);
        if (failed) return failed;
        continue;
      }
      finishStage(i, outcome, startedMs);
    }

    // No Load reporting registered (tests, partial registries): carry at the end.
    runCarryForward();
    q.runDone.run(nowSeconds(), runId);
    // FR-105: only a successful analysis records the extractor version, so a
    // failed rebuild is retried from empty on the next run.
    recordExtractVersion(db);
    const pruned = applyRetention();
    emit(WORKER_MSG.RUN_COMPLETED, { stages: summary });
    return {
      runId,
      status: 'done',
      error: null,
      stages: summary,
      stageSwitches,
      carryForward: carried,
      ...(pruned ? { retention: pruned } : {}),
    };
  }

  return runFrom(0);
}
