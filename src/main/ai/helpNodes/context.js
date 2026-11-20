// Shared helpers for the help chatbot graph's nodes (epic 21 HELP-008). Each
// run's context (provider resolver, screen context builder, help reader) travels
// in config.configurable.help, so the compiled graph is reused across runs.
// Nodes report progress through LangGraph's custom stream (config.writer).

/** guard_log.request_kind of every help request (FR-147). */
export const HELP_REQUEST_KIND = 'help';

/** Most generations per question: the first answer plus one retry when it cites no source. */
export const MAX_HELP_ATTEMPTS = 2;

/** The step shown for each node, like Ask's thinking steps. */
export const HELP_NODE_STEPS = Object.freeze({
  loadHelp: 'reading_help',
  buildContext: 'reading_screen',
  guard: 'checking',
  loadModel: 'loading',
  generate: 'generating',
  validate: 'validating',
});

/** A help run failure with a stable code, e.g. no-provider or guard_required. */
export class HelpError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'HelpError';
    this.code = code;
  }
}

/**
 * @returns {{getProvider: (requestKind: string) => object|null,
 *            getScreenContext: (descriptor: object) => object|Promise<object>,
 *            readHelp: (fileName: string) => string|null,
 *            run: {provider: object|null}}}
 */
export function helpContext(config) {
  const ctx = config?.configurable?.help;
  if (!ctx) throw new Error('Help graph node run without a help context');
  return ctx;
}

/** Writes a custom stream event, when the run streams them. */
export function emit(config, event) {
  config?.writer?.(event);
}

/** Announces that `node` started. */
export function emitStep(config, node, state) {
  emit(config, { type: 'node', node, step: HELP_NODE_STEPS[node], attempt: state?.attempt ?? 1 });
}
