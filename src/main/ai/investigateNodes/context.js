// Shared helpers for the Investigate graph's nodes (epic 36 TOOLS-007). Each
// run's context (AI writer, provider, tools, bounds, clocks) travels in
// config.configurable.investigate, so the compiled graph is reused across
// runs. Nodes report progress through LangGraph's custom stream.

/** The Ask screen's thinking step for each node. */
export const INVESTIGATE_STEPS = Object.freeze({
  guardQuestion: 'checking',
  buildPrompt: 'prompting',
  loadModel: 'loading',
  generate: 'generating',
  runTools: 'calling_tools',
  limit: 'limit_reached',
  validate: 'validating',
  retry: 'retrying',
  store: 'storing',
});

/**
 * @returns {{db: import('better-sqlite3').Database, provider: object, remote: boolean,
 *            tools: {callTool: Function}, toolsCtx: object, offered: Map<string, object>, known: Map<string, string>,
 *            toolDefs: Array<{name: string, description: string, parameters: object}>,
 *            limits: {maxToolCalls: number, maxDurationMs: number}, toolOutputBudget: number,
 *            now: () => number, clock: () => number, startedAt: number}}
 */
export function investigateContext(config) {
  const ctx = config?.configurable?.investigate;
  if (!ctx) throw new Error('Investigate graph node run without an investigate context');
  return ctx;
}

/** Writes a custom stream event, when the run streams them. */
export function emit(config, event) {
  config?.writer?.(event);
}

/** Announces that `node` started (a thinking step). */
export function emitStep(config, node, state, extra) {
  emit(config, { type: 'node', node, step: INVESTIGATE_STEPS[node], turn: state?.turn ?? 1, ...extra });
}

/** The bound the loop has reached now, or null: 8 calls, 2 minutes, or the tool-output budget. */
export function reachedBound(state, ctx) {
  if (state.bound) return state.bound;
  if ((state.calls ?? 0) >= ctx.limits.maxToolCalls) return 'calls';
  if (ctx.clock() - ctx.startedAt >= ctx.limits.maxDurationMs) return 'time';
  if ((state.outputTokens ?? 0) >= ctx.toolOutputBudget) return 'budget';
  return null;
}
