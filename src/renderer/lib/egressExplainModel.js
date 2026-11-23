// View model for Explain in the External Service Calls detail panel (EGRS-007,
// epic 35 §3 "Explain a destination", FR-198). The flow (idle → loading →
// done / error, a per-destination cache) is the shared explainer of
// explainModel.js, keyed by destination key; the explanation comes from main
// as kind 'egress' with its four `sections` (src/shared/egress/
// explainSections.js), parsed from bodyMd when a reply has none.
import { EXPLAIN_STATUS, explainFailureMessage, explanationMeta } from './explainModel.js';
import { EGRESS_EXPLAIN_SECTIONS, parseEgressExplanation } from '../../shared/egress/explainSections.js';

export const EGRESS_EXPLANATION_KIND = 'egress';

/** The inline message for a failed egress explanation. */
export function egressExplainFailureMessage(f) {
  const known = ['guard_blocked', 'guard_failed_closed', 'cancelled', 'provider_failed', 'empty_answer', 'busy', 'no-bridge', 'ipc-error'];
  if (known.includes(f?.code)) return explainFailureMessage(f);
  const msg = typeof f?.message === 'string' && f.message.trim() ? f.message.trim() : '';
  return msg || 'Could not explain this destination.';
}

/** The four sections, in order: [{ key, heading, text }], text null when the answer left it out. */
export function egressSections(explanation) {
  if (!explanation) return [];
  const given = explanation.sections && typeof explanation.sections === 'object' ? explanation.sections : null;
  const fields = given ?? parseEgressExplanation(explanation.bodyMd);
  return EGRESS_EXPLAIN_SECTIONS.map((s) => ({ key: s.key, heading: s.heading, text: typeof fields[s.key] === 'string' && fields[s.key].trim() ? fields[s.key].trim() : null }));
}

/** The Explain block's view model for one explainer state. */
export function egressExplainBlock(state = {}) {
  const status = state.status ?? EXPLAIN_STATUS.IDLE;
  const e = state.explanation ?? null;
  const loading = status === EXPLAIN_STATUS.LOADING;
  const done = !loading && !!e && (status === EXPLAIN_STATUS.DONE || status === EXPLAIN_STATUS.ERROR);
  const sections = done ? egressSections(e) : [];
  // An answer without any of the headings is shown as it came.
  const fallback = done && sections.every((s) => s.text === null) ? String(e.bodyMd ?? '').trim() : '';
  const failed = status === EXPLAIN_STATUS.ERROR;
  return {
    idle: !loading && !done && !failed,
    loading,
    done,
    sections: fallback ? [] : sections,
    fallback,
    meta: done ? explanationMeta(e) : null,
    error: failed ? egressExplainFailureMessage(state.error) : null,
  };
}
