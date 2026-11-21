// Shared helpers for the report narrative graph's nodes (epic 22 SHARE-006).
// Each run's context (the report model, the provider resolver, the database
// the store node writes to, the clock) travels in config.configurable.narrative,
// so the compiled graph is reused across runs. Nodes report progress through
// LangGraph's custom stream (config.writer).

/** guard_log.request_kind of every narrative request (FR-154). */
export const NARRATIVE_REQUEST_KIND = 'summary';

/** Most generations per run: the first narrative plus one retry when validation rejects it. */
export const MAX_NARRATIVE_ATTEMPTS = 2;

/** The step shown for each node. */
export const NARRATIVE_NODE_STEPS = Object.freeze({
  buildPrompt: 'reading_report',
  guard: 'checking',
  loadModel: 'loading',
  generate: 'generating',
  validate: 'validating',
  store: 'storing',
});

/** A narrative run failure with a stable code (no-provider, guard_required, no_report, narrative_invalid). */
export class NarrativeError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'NarrativeError';
    this.code = code;
  }
}

/**
 * @returns {{model: object, getProvider: (requestKind: string) => object|null,
 *            db: import('better-sqlite3').Database, now: () => number, run: {provider: object|null}}}
 */
export function narrativeContext(config) {
  const ctx = config?.configurable?.narrative;
  if (!ctx) throw new Error('Narrative graph node run without a narrative context');
  return ctx;
}

/** Writes a custom stream event, when the run streams them. */
export function emit(config, event) {
  config?.writer?.(event);
}

/** Announces that `node` started. */
export function emitStep(config, node, state) {
  emit(config, { type: 'node', node, step: NARRATIVE_NODE_STEPS[node], attempt: state?.attempt ?? 1 });
}
