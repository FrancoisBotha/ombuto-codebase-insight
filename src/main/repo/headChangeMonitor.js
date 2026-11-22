// HEAD-change detection on window focus (epic 14 FR-091, TREND-005). Pure of
// Electron: main calls check() from 'browser-window-focus' and broadcasts the
// event on IPC.HEAD_CHANGED_EVENT.
//
// check():
//   1. skipped while a pipeline run is in flight (the run owns the database,
//      and its RUN_EVENTs already tell the renderer what is happening);
//   2. asks the opener whether HEAD differs from the open commit (a pull, a
//      branch switch or a checkout outside the app); no change → no event;
//   3. on a change, with "Auto re-analyse on branch switch" on and no
//      snapshot for the new HEAD, starts an incremental re-analysis
//      (opener.reanalyse) — a HEAD that already has a snapshot just opens it.
//      That run goes through main's startRun like every other, so it carries
//      the repo's stage switches as START_RUN.stages (epic 32, PIPE-003);
//   4. emits { changed: true, repoId, previousSha, headSha, branch,
//      committedAt, hasSnapshot, autoReanalyse, started } so Overview can show
//      "This branch hasn't been analysed" with Analyse Branch.
// Overlapping focus events share one check. Never throws: a git failure
// resolves to { changed: false, reason: 'error' }.

/**
 * @param {object} deps
 * @param {{checkHead: () => Promise<object>, reanalyse: () => Promise<object>}} deps.opener
 * @param {{getAutoReanalyseOnBranchSwitch: () => boolean}} deps.settings
 * @param {(repoId?: string) => boolean} deps.isRunning
 * @param {(event: object) => void} deps.emit
 */
export function createHeadChangeMonitor({ opener, settings, isRunning, emit } = {}) {
  if (!opener || typeof opener.checkHead !== 'function' || typeof opener.reanalyse !== 'function') {
    throw new TypeError('createHeadChangeMonitor needs an opener with checkHead() and reanalyse()');
  }
  if (!settings || typeof settings.getAutoReanalyseOnBranchSwitch !== 'function') {
    throw new TypeError('createHeadChangeMonitor needs the settings store');
  }
  if (typeof isRunning !== 'function') throw new TypeError('createHeadChangeMonitor needs isRunning()');
  if (typeof emit !== 'function') throw new TypeError('createHeadChangeMonitor needs emit(event)');

  let inFlight = null;

  async function run() {
    if (isRunning()) return { changed: false, reason: 'busy' };
    let change;
    try {
      change = await opener.checkHead();
    } catch (err) {
      return { changed: false, reason: 'error', message: err?.message ?? String(err) };
    }
    if (!change?.changed) return change ?? { changed: false };

    const autoReanalyse = settings.getAutoReanalyseOnBranchSwitch() === true;
    let started = false;
    let runResult = null;
    if (autoReanalyse && !change.hasSnapshot) {
      try {
        runResult = await opener.reanalyse();
        started = runResult?.ok === true;
      } catch (err) {
        runResult = { ok: false, reason: 'run-failed', message: err?.message ?? String(err) };
      }
    }
    const event = { ...change, autoReanalyse, started };
    emit(event);
    return runResult ? { ...event, run: runResult } : event;
  }

  return {
    /** One focus check; concurrent calls share the pending one. */
    check() {
      if (!inFlight) inFlight = run().finally(() => (inFlight = null));
      return inFlight;
    },
  };
}
