// The computed context of the code map prompt (epic 26 §3, FR-173), built
// from the FLOW-004 queries for the analysed commit:
// - the production entry points by kind (FLOW_KIND_ORDER), with label, the
//   handler's path:line and the reach size (files reached), after the
//   totals with production and test entries apart (epic 51 FR-256);
// - the CODEMAP_TOP_FILES files with the highest production flow reach, with
//   their reach and chokepoint counts;
// - every chokepoint file and the production entry points it dominates.
//
// The rendered text (promptFormat.renderCodemapComputedContext) is capped at
// CODEMAP_CONTEXT_MAX_TOKENS estimated tokens (retrieval.estimateTokens).
// Above that the lowest-reach entry points are left out first, from the entry
// list and from the chokepoint lines, and the text says how many. The number
// kept is the largest that fits, found by binary search (the text only grows
// with more entry points).
import { getEntryPoints, getFlowReach, listFlowReach } from '../../queries/flowQueries.js';
import { renderCodemapComputedContext } from '../prompts/promptFormat.js';
import { estimateTokens } from '../retrieval.js';

/** The cap of the computed context, in estimated tokens (epic 26 §3). */
export const CODEMAP_CONTEXT_MAX_TOKENS = 8000;

/** How many of the highest-reach files are listed. */
export const CODEMAP_TOP_FILES = 30;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha  the analysed commit
 * @param {{maxTokens?: number}} [options]
 * @returns {{text: string, estimatedTokens: number, totalEntryPoints: number, totalTestEntries: number, omittedEntryPoints: number,
 *   entryPoints: Array<{entryId, kind, label, path, line, reachFiles}>,
 *   topFiles: Array<{path, reachProd, chokepointCount, approximate}>,
 *   chokepoints: Array<{path, entryPoints: string[]}>}}
 */
export function buildComputedContext(db, commitSha, { maxTokens = CODEMAP_CONTEXT_MAX_TOKENS } = {}) {
  const all = getEntryPoints(db, commitSha)
    .entryPoints.filter((e) => e.kind !== 'test')
    .map((e) => ({ entryId: e.entryId, kind: e.kind, label: e.label, path: e.path, line: e.line, reachFiles: e.reachFiles }));
  const kindOrder = new Map(all.map((e, i) => [e.entryId, i])); // getEntryPoints is in kind, then location order

  const reach = listFlowReach(db, commitSha);
  const topFiles = reach.files
    .filter((f) => f.reachProd > 0)
    .slice(0, CODEMAP_TOP_FILES)
    .map((f) => ({ path: f.path, reachProd: f.reachProd, chokepointCount: f.chokepointCount, approximate: f.approximate }));

  const chokepointsAll = reach.files
    .filter((f) => f.chokepointCount > 0)
    .sort((a, b) => b.chokepointCount - a.chokepointCount || cmp(a.path, b.path))
    .map((f) => ({
      path: f.path,
      entryPoints: getFlowReach(db, commitSha, f.path)
        .groups.flatMap((g) => g.entryPoints)
        .filter((e) => e.chokepoint)
        .map((e) => e.entryId),
    }))
    .filter((c) => c.entryPoints.length > 0);

  // Highest reach first; ties keep the display order. Dropping takes from the end.
  const byReach = [...all].sort((a, b) => b.reachFiles - a.reachFiles || kindOrder.get(a.entryId) - kindOrder.get(b.entryId));

  const render = (kept) => {
    const keep = new Set(byReach.slice(0, kept).map((e) => e.entryId));
    const entryPoints = all.filter((e) => keep.has(e.entryId));
    const chokepoints = chokepointsAll.map((c) => {
      const ids = c.entryPoints.filter((id) => keep.has(id));
      return ids.length === c.entryPoints.length ? { path: c.path, entryPoints: ids } : { path: c.path, entryPoints: ids, omitted: c.entryPoints.length - ids.length };
    });
    const ctx = {
      commitSha,
      totalProd: reach.totalProd,
      totalTest: reach.totalTest,
      entryPoints,
      omittedEntryPoints: all.length - entryPoints.length,
      maxTokens,
      topFiles,
      topLimit: CODEMAP_TOP_FILES,
      chokepoints,
    };
    const text = renderCodemapComputedContext(ctx);
    return { ...ctx, text, estimatedTokens: estimateTokens(text) };
  };

  let best = render(all.length);
  if (best.estimatedTokens > maxTokens) {
    let lo = 0;
    let hi = all.length - 1;
    best = render(0);
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = render(mid);
      if (r.estimatedTokens <= maxTokens) {
        best = r;
        lo = mid + 1;
      } else hi = mid - 1;
    }
  }

  return {
    text: best.text,
    estimatedTokens: best.estimatedTokens,
    totalEntryPoints: all.length,
    totalTestEntries: reach.totalTest,
    omittedEntryPoints: best.omittedEntryPoints,
    entryPoints: best.entryPoints,
    topFiles,
    chokepoints: best.chokepoints.map(({ path, entryPoints }) => ({ path, entryPoints })),
  };
}
