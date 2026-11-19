// Stage 6, AI enrichment (optional; epic 12 FR-079, Architecture §3). When
// the "Module summaries (LLM)" setting is on, asks the main-process AI
// service for one summary per module of the commit (metric_module), one
// request at a time, through ctx.requestAi (worker messages, see
// src/worker/aiRequester.js). Main builds the prompt from the computed facts,
// sends it through the active provider (the outbound guard for a remote one,
// request_kind 'summary'), stores the summary and reuses one that already
// exists for the commit and module. The worker holds no API keys, builds no
// provider clients and writes nothing for this stage itself.
//
// - Setting off (the default): returns `{ skipped }` synchronously and makes
//   no request.
// - A failed request is counted and reported as the stage warning; the stage
//   is still `done` and the run goes on. The stage is `optional`, so even an
//   unexpected throw is recorded as a failed stage, never a failed run.
// - rowsWritten counts summaries main wrote in this run (reused ones are not
//   counted); stats carries { modules, written, reused, failed }.
//
// The stage is `async` (it awaits main's answers) and is last in the
// registry, so nothing waits on it.

export const AI_ENRICHMENT_STAGE_ID = 'ai_enrichment';

/** The AI request kind for one module summary (WORKER_MSG.AI_REQUEST.kind). */
export const MODULE_SUMMARY_KIND = 'module_summary';

export const SUMMARIES_OFF_REASON = 'Module summaries (LLM) is off in Settings → Analysis.';
export const NO_AI_SERVICE_REASON = 'Module summaries (LLM) is on, but the AI service is not connected to the pipeline.';
export const NO_MODULES_REASON = 'No modules to summarise for this commit.';

/** How many failures the warning spells out. */
const LISTED_FAILURES = 3;

/** The commit's module paths, in a stable order. Reads metric_module only. */
export function listModulePaths(db, commitSha) {
  return db
    .prepare('SELECT module_path FROM metric_module WHERE commit_sha = ? ORDER BY module_path')
    .all(commitSha)
    .map((r) => r.module_path);
}

function failureWarning(failures, total) {
  const listed = failures.slice(0, LISTED_FAILURES).map((f) => `${f.modulePath}: ${f.error}`);
  const more = failures.length > LISTED_FAILURES ? `; and ${failures.length - LISTED_FAILURES} more` : '';
  return `${failures.length} of ${total} module summaries failed (${listed.join('; ')}${more}).`;
}

async function summariseModules(ctx, modules) {
  const total = modules.length;
  let written = 0;
  let reused = 0;
  const failures = [];
  for (let i = 0; i < total; i++) {
    const modulePath = modules[i];
    ctx.progress({ done: i, total, unit: 'modules', message: modulePath });
    let answer;
    try {
      answer = await ctx.requestAi({ kind: MODULE_SUMMARY_KIND, modulePath });
    } catch (err) {
      answer = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
    if (answer?.ok === true) {
      if (answer.reused === true) reused++;
      else written++;
    } else {
      failures.push({ modulePath, error: typeof answer?.error === 'string' && answer.error !== '' ? answer.error : 'no answer' });
    }
  }
  ctx.progress({ done: total, total, unit: 'modules', message: null });
  return {
    rowsWritten: written,
    warning: failures.length > 0 ? failureWarning(failures, total) : null,
    stats: { modules: total, written, reused, failed: failures.length },
  };
}

export const aiEnrichmentStage = Object.freeze({
  id: AI_ENRICHMENT_STAGE_ID,
  label: 'AI enrichment',
  async: true,
  optional: true,
  run(ctx) {
    if (ctx.moduleSummaries !== true) return { skipped: SUMMARIES_OFF_REASON };
    if (typeof ctx.requestAi !== 'function') return { skipped: NO_AI_SERVICE_REASON };
    const modules = listModulePaths(ctx.db, ctx.commitSha);
    if (modules.length === 0) return { skipped: NO_MODULES_REASON };
    return summariseModules(ctx, modules);
  },
});
