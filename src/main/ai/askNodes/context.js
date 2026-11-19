// Shared helpers for the Ask graph's nodes (ASK-006). Each run's context
// (database, provider, budget, clock) travels in config.configurable.ask, so
// the compiled graph is reused across runs. Nodes report progress through
// LangGraph's custom stream (config.writer).

/** The Ask screen's thinking step for each node. */
export const NODE_STEPS = Object.freeze({
  retrieve: 'retrieving',
  buildPrompt: 'prompting',
  generate: 'generating',
  validateCitations: 'validating',
  retry: 'retrying',
  store: 'storing',
});

/** @returns {{db: import('better-sqlite3').Database, provider: object, tokenBudget: number, scope?: object, now: () => number, retrieve?: Function}} */
export function askContext(config) {
  const ctx = config?.configurable?.ask;
  if (!ctx) throw new Error('Ask graph node run without an ask context');
  return ctx;
}

/** Writes a custom stream event, when the run streams them. */
export function emit(config, event) {
  config?.writer?.(event);
}

/** Announces that `node` started (a thinking step). */
export function emitStep(config, node, state) {
  emit(config, { type: 'node', node, step: NODE_STEPS[node], attempt: state?.attempt ?? 1 });
}
