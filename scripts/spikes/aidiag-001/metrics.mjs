// AIDIAG-001 spike: run summaries and the cap projection.

const STEPS = ['skeletonMs', 'promptMs', 'generationMs', 'parseMs'];

function stats(values) {
  const v = [...values].sort((a, b) => a - b);
  if (v.length === 0) return { min: null, median: null, max: null };
  const mid = Math.floor(v.length / 2);
  const median = v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
  return { min: v[0], median, max: v[v.length - 1] };
}

/** Min / median / max per step and in total, and how many runs parsed first time. */
export function summariseRuns(runs) {
  const steps = Object.fromEntries(STEPS.map((k) => [k, stats(runs.map((r) => r.steps[k]))]));
  const totals = runs.map((r) => STEPS.reduce((n, k) => n + (r.steps[k] ?? 0), 0));
  return {
    runs: runs.length,
    steps,
    totalMs: stats(totals),
    promptTokens: stats(runs.map((r) => r.promptTokens)),
    outputTokens: stats(runs.map((r) => r.outputTokens).filter((n) => Number.isFinite(n))),
    parsedFirstTime: runs.filter((r) => r.parsedFirstTime).length,
  };
}

/**
 * The largest element count n whose prompt evaluation plus generation fits
 * targetMs, from measured throughput:
 *   (fixedPrompt + n·promptPerElement) / promptTps + (fixedOutput + n·outputPerElement) / genTps ≤ target
 */
export function maxElementsWithin({
  targetMs,
  fixedPromptTokens,
  promptTokensPerElement,
  fixedOutputTokens = 0,
  outputTokensPerElement,
  promptTokensPerSec,
  genTokensPerSec,
}) {
  const budgetS = targetMs / 1000 - fixedPromptTokens / promptTokensPerSec - fixedOutputTokens / genTokensPerSec;
  const perElementS = promptTokensPerElement / promptTokensPerSec + outputTokensPerElement / genTokensPerSec;
  if (budgetS <= 0 || perElementS <= 0) return 0;
  return Math.floor(budgetS / perElementS);
}
