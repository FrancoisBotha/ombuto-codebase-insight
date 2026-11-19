// Shared helpers for the AI diagram graph's nodes (epic 18 AIDIAG-002). Each
// run's context (database, provider resolver, skeleton builder, clock) travels
// in config.configurable.diagram, so the compiled graph is reused across runs.
// Nodes report progress through LangGraph's custom stream (config.writer).

/** guard_log.request_kind of every diagram request (FR-120). */
export const DIAGRAM_REQUEST_KIND = 'diagram';

/** Most generations per diagram: the first reply plus one retry for invalid JSON (FR-121). */
export const MAX_DIAGRAM_ATTEMPTS = 2;

/** The generation step shown for each node, like Ask's thinking steps. */
export const DIAGRAM_NODE_STEPS = Object.freeze({
  skeleton: 'building_skeleton',
  retrieve: 'retrieving',
  guard: 'checking',
  loadModel: 'loading',
  generate: 'generating',
  validate: 'validating',
  store: 'storing',
});

/** A diagram run failure with a stable code, e.g. invalid_json or guard_required. */
export class DiagramError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'DiagramError';
    this.code = code;
  }
}

/**
 * The diagram type cannot be built for this target, for a reason the user can
 * act on (e.g. no Epic 19 call path for a route). The graph reports it as
 * {status: 'unavailable', reason} instead of failing (AIDIAG-004).
 */
export class DiagramUnavailableError extends DiagramError {
  constructor(reason, code) {
    super(reason, code);
    this.name = 'DiagramUnavailableError';
    this.unavailable = true;
  }
}

/**
 * @returns {{db:import('better-sqlite3').Database, getProvider: (requestKind: string) => object|null,
 *            buildSkeleton?: Function, now: () => number, snippetLineBudget: number,
 *            run: {provider: object|null}}}
 */
export function diagramContext(config) {
  const ctx = config?.configurable?.diagram;
  if (!ctx) throw new Error('Diagram graph node run without a diagram context');
  return ctx;
}

/** Writes a custom stream event, when the run streams them. */
export function emit(config, event) {
  config?.writer?.(event);
}

/** Announces that `node` started. */
export function emitStep(config, node, state, extra) {
  emit(config, { type: 'node', node, step: DIAGRAM_NODE_STEPS[node], attempt: state?.attempt ?? 1, ...extra });
}
