// The help chatbot graph (epic 21 HELP-008: FR-146, FR-147), on LangGraph.js,
// next to the Ask and diagram graphs:
//
//   loadHelp → buildContext → guard → generate → validate ─┬→ END
//                                        ↑                 │
//                                        └─────────────────┘ once, when the answer cites no source
//   generate → END when cancelled.
//
//   loadHelp      the screen's bundled help and the glossary entries for the screen,
//                 and the relevant assumption-register entries for a "why was this
//                 flagged / scored" question (XLAP-029)
//   buildContext  the screen context (HELP-007, built in main from the query
//                 modules) and the prompt: only that material, the session's
//                 earlier turns on this screen and the question; the model is
//                 told to answer only from it and to say when it can't
//   guard         resolves the active provider for request kind 'help'; a remote
//                 provider must be the guarded wrapper from ./guard/guardedSend.js,
//                 which checks every request and writes its guard_log row; any
//                 other remote provider is refused. Local providers do not log
//   generate      streams the answer through the provider; Cancel aborts it
//   validate      keeps the answer's valid source markers (help, glossary:<id>,
//                 assumption:<id>, screen data); one retry when there are none
//
// LangGraph is orchestration only: the nodes are fixed code in ./helpNodes/
// (one module per node), the model never chooses tools, and the provider is our
// own interface. Nothing is stored: help chats are session-only (no ai_* table).
// LangSmith tracing is forced off on every run (NFR-027).
//
// Events (streamHelp yields them; runHelp passes them to onEvent):
//   { type: 'node', node, step, attempt }  as each node starts: reading_help, reading_screen,
//                                          checking, generating, validating; and loading
//                                          (node 'loadModel') when the model must load
//   { type: 'retry', attempt: 2, reason }  the answer cited no source; asking once more
//   { type: 'token', token, attempt }
//   { type: 'done', result }               see runHelp
//   { type: 'cancelled' }
//   { type: 'error', error: {code, message} }
import { disableTracing } from './askGraph.js';
import { SCREEN_IDS } from '../../shared/help/glossary.js';
import { HELP_NODE_STEPS, HELP_REQUEST_KIND, MAX_HELP_ATTEMPTS, HelpError } from './helpNodes/context.js';
import { loadHelpNode, readBundledHelp } from './helpNodes/loadHelp.js';
import { buildContextNode } from './helpNodes/buildContext.js';
import { guardNode } from './helpNodes/guard.js';
import { generateNode } from './helpNodes/generate.js';
import { validateNode, afterValidate, parseSources, stripMarkers } from './helpNodes/validate.js';
import { CANNOT_ANSWER } from './helpNodes/prompt.js';

export { HELP_NODE_STEPS, HELP_REQUEST_KIND, MAX_HELP_ATTEMPTS, HelpError, CANNOT_ANSWER, parseSources, stripMarkers, readBundledHelp };

/** The fixed nodes, in order. */
export const HELP_NODES = Object.freeze(['loadHelp', 'buildContext', 'guard', 'generate', 'validate']);

/** Longest question accepted. */
export const HELP_QUESTION_MAX = 2000;

let graphPromise = null;

function compile({ Annotation, StateGraph, START, END }) {
  const last = () => Annotation();
  const State = Annotation.Root({
    screen: last(),
    question: last(),
    descriptor: last(),
    history: last(),
    title: last(),
    helpText: last(),
    glossary: last(),
    assumptions: last(),
    screenData: last(),
    messages: last(),
    tokenBudget: last(),
    attempt: last(),
    reply: last(),
    retryReason: last(),
    cancelled: last(),
    provider: last(),
    model: last(),
    guarded: last(),
    guardLogId: last(),
    answer: last(),
    sources: last(),
    sourceLabels: last(),
    answered: last(),
    unverified: last(),
  });
  return new StateGraph(State)
    .addNode('loadHelp', loadHelpNode)
    .addNode('buildContext', buildContextNode)
    .addNode('guard', guardNode)
    .addNode('generate', generateNode)
    .addNode('validate', validateNode)
    .addEdge(START, 'loadHelp')
    .addEdge('loadHelp', 'buildContext')
    .addEdge('buildContext', 'guard')
    .addEdge('guard', 'generate')
    .addConditionalEdges('generate', (s) => (s.cancelled ? END : 'validate'), ['validate', END])
    .addConditionalEdges('validate', (s) => (afterValidate(s) === 'generate' ? 'generate' : END), ['generate', END])
    .compile();
}

/** The compiled help graph, built once, on first use. */
export function getHelpGraph() {
  if (!graphPromise) {
    disableTracing();
    graphPromise = import('@langchain/langgraph').then(compile);
    graphPromise.catch(() => (graphPromise = null));
  }
  return graphPromise;
}

function errorInfo(err) {
  const info = { code: err?.code ?? 'help_failed', message: err?.message ?? String(err) };
  if (err?.provider) info.provider = err.provider;
  return info;
}

function checkOptions(opts) {
  const { screen, question, getProvider } = opts ?? {};
  if (!SCREEN_IDS.includes(screen)) throw new TypeError(`screen must be one of ${SCREEN_IDS.join(', ')}`);
  if (typeof question !== 'string' || question.trim() === '') throw new TypeError('A help question is required');
  if (question.length > HELP_QUESTION_MAX) throw new TypeError(`A help question is at most ${HELP_QUESTION_MAX} characters`);
  if (typeof getProvider !== 'function') throw new TypeError('A help run needs getProvider(requestKind)');
  if (opts.history !== undefined && !Array.isArray(opts.history)) throw new TypeError('history must be an array');
}

/**
 * @typedef {object} HelpOptions
 * @property {string} screen      a SCREEN_IDS id
 * @property {string} question
 * @property {{selection?: string|null, tab?: string|null, filters?: object}} [descriptor]  the screen descriptor (HELP-007)
 * @property {Array<{question: string, answer: string}>} [history]  earlier turns on this screen, this session
 * @property {(requestKind: 'help') => object|null} getProvider
 *           the local provider, or the guarded wrapper (guardedSend.providerFor({ db, requestKind })) for a remote one
 * @property {(descriptor: object) => ({text: string}|Promise<{text: string}>)} [getScreenContext]  the screen context builder
 * @property {(fileName: string) => string|null} [readHelp]  reads a help file (default: the bundled files)
 * @property {AbortSignal} [signal]  Cancel
 */

/**
 * Runs the help graph and yields its events; the last one is done, cancelled
 * or error. Throws a TypeError for bad options.
 *
 * @param {HelpOptions} opts
 */
export async function* streamHelp(opts) {
  checkOptions(opts);
  const { screen, getProvider, getScreenContext, readHelp, signal } = opts;
  const question = opts.question.trim();
  if (signal?.aborted) {
    yield { type: 'cancelled' };
    return;
  }

  const graph = await getHelpGraph();
  disableTracing();
  const input = { screen, question, descriptor: opts.descriptor ?? {}, history: opts.history ?? [], attempt: 1 };
  const final = { ...input };
  const run = { provider: null };
  try {
    const stream = await graph.stream(input, {
      streamMode: ['custom', 'updates'],
      ...(signal ? { signal } : {}),
      configurable: { help: { getProvider, getScreenContext, readHelp, run } },
    });
    for await (const [mode, chunk] of stream) {
      if (mode === 'custom') yield chunk;
      else if (mode === 'updates' && chunk) {
        for (const update of Object.values(chunk)) if (update) Object.assign(final, update);
      }
    }
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') yield { type: 'cancelled' };
    else yield { type: 'error', error: errorInfo(err) };
    return;
  }

  if (final.cancelled || signal?.aborted || final.answer === undefined) {
    yield { type: 'cancelled' };
    return;
  }
  yield {
    type: 'done',
    result: {
      status: 'done',
      screen,
      question,
      answer: final.answer,
      sources: final.sources ?? [],
      sourceLabels: final.sourceLabels ?? [],
      answered: final.answered !== false,
      unverified: final.unverified === true,
      provider: final.provider,
      model: final.model,
      guarded: final.guarded === true,
      guardLogId: Number.isInteger(final.guardLogId) ? final.guardLogId : null,
      attempts: final.attempt,
    },
  };
}

/**
 * Runs the help graph to the end. Resolves with the answer
 * ({status: 'done', answer, sources, sourceLabels, answered, unverified,
 * provider, model, guarded, guardLogId, attempts}), {status: 'cancelled'} or
 * {status: 'error', error: {code, message}}. Rejects only for bad options.
 *
 * @param {HelpOptions & {onEvent?: (event: object) => void}} opts
 */
export async function runHelp({ onEvent, ...opts } = {}) {
  let outcome = { status: 'cancelled' };
  for await (const event of streamHelp(opts)) {
    onEvent?.(event);
    if (event.type === 'done') outcome = event.result;
    else if (event.type === 'cancelled') outcome = { status: 'cancelled' };
    else if (event.type === 'error') outcome = { status: 'error', error: event.error };
  }
  return outcome;
}
