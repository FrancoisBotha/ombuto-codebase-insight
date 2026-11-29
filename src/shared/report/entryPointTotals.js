// Entry point totals (epic 51 FR-256, QFP-009). Wherever a total of entry
// points is shown or sent to an AI context, production and test entries are
// given separately: "153 entry points, 228 test entries". "Entry points" on
// its own always means production entry points (tests are never in reach_prod,
// chokepoints or by_kind). Used by the Flows panel and the Hotspots Flow reach
// tooltip (renderer/lib/flowReachModel.js), the code map's computed context
// (main/ai/prompts/promptFormat.js) and the flow AI tools (main/ai/tools/metricsTools.js).

const count = (v) => (Number.isFinite(v) && v > 0 ? v : 0);
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** "153 entry points, 228 test entries"; "0 entry points, 228 test entries" for tests only. */
export function entryPointTotalsText(prod, test) {
  return `${plural(count(prod), 'entry point', 'entry points')}, ${plural(count(test), 'test entry', 'test entries')}`;
}

/** { prod, test, text } for an AI tool result. */
export function entryPointTotals(prod, test) {
  return { prod: count(prod), test: count(test), text: entryPointTotalsText(prod, test) };
}
