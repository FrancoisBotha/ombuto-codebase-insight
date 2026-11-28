// Renderer-wide "open the help panel" request (epic 21). MetricTip's
// "More in help" link sends it; the help panel (HELP-006) listens for it on
// `window` and opens at the metric, so no screen has to pass it up by hand.

/** Window CustomEvent name; `detail` is `{ metricId }`. */
export const OPEN_HELP_EVENT = 'insight:open-help';

/**
 * Asks the help panel to open at a glossary metric.
 * @param {string} metricId  a glossary id (src/shared/help/metrics.json)
 */
export function requestOpenHelp(metricId) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(OPEN_HELP_EVENT, { detail: { metricId } }));
}

/** Window CustomEvent name (XLAP-029); `detail` is `{ anchor }`. */
export const OPEN_ASSUMPTIONS_EVENT = 'insight:open-assumptions';

/**
 * Asks the help panel to open Assumptions & scoring (epic 41 §3.7a), scrolled
 * to `anchor`: 'health', 'quality', a sub-score or part (`health.<key>`,
 * `quality.<part>`) or any register entry id; null for the top.
 * @param {string|null} [anchor]
 */
export function requestOpenAssumptions(anchor = null) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  window.dispatchEvent(new CustomEvent(OPEN_ASSUMPTIONS_EVENT, { detail: { anchor: typeof anchor === 'string' && anchor ? anchor : null } }));
}
