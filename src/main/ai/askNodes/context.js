// Shared helpers for the Ask graph's nodes (ASK-006). Each run's context
// (database, provider, budget, clock) travels in config.configurable.ask, so
// the compiled graph is reused across runs. Nodes report progress through
// LangGraph's custom stream (config.writer).

/**
 * The Ask screen's thinking step for each node. 'loadModel' is not a graph
 * node: the Ask IPC handler emits it before sizing the snippet budget when
 * the embedded model isn't resident, and the generate node emits it before
 * 'generating' if the model still needs loading then (ASK-012, NFR-028).
 * 'semanticRetrieve' reports 'searched_by_meaning' (with matches) once its
 * vector search is done; 'routeRetrieval' reports 'lexical_fallback' (with
 * requestedMode and reason) only when semantic search can't run (SEMRET-005).
 */
export const NODE_STEPS = Object.freeze({
  routeRetrieval: 'lexical_fallback',
  retrieve: 'retrieving',
  semanticRetrieve: 'searched_by_meaning',
  buildPrompt: 'prompting',
  loadModel: 'loading',
  generate: 'generating',
  validateCitations: 'validating',
  retry: 'retrying',
  store: 'storing',
});

/**
 * @returns {{db: import('better-sqlite3').Database, provider: object, tokenBudget: number, scope?: object, now: () => number,
 *            retrieve?: Function, retrievalMode: 'lexical'|'semantic'|'hybrid',
 *            semantic?: {embed: Function, modelId: string, topK?: number} | null}}
 */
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
export function emitStep(config, node, state, extra) {
  emit(config, { type: 'node', node, step: NODE_STEPS[node], attempt: state?.attempt ?? 1, ...extra });
}
