// The Ask graph (epic 10 ASK-006, FR-063/FR-064), on LangGraph.js:
//
//   retrieve → buildPrompt → generate → validateCitations ─┬→ store → END
//                               ↑                          │
//                               └──────── retry ←──────────┘ (once, when no citation is valid)
//   generate → END when cancelled.
//
// LangGraph is used for orchestration only: the nodes are fixed code in
// ./askNodes/ (one module per node), the model never chooses tools, and the
// provider is our own interface (./providers/provider.js), not a LangChain
// model wrapper. Epic 16 adds its semantic retrieval leg here.
//
// Remote providers (Epic 11, NFR-019) reach the graph only as the guarded
// wrapper from ./guard/guardedSend.js, which checks and logs every request;
// any other provider whose describe() says remote is refused. The guard_log
// row of the generation that is stored becomes ai_answer.guard_log_id.
//
// Events (streamAsk yields them; runAsk passes them to onEvent):
//   { type: 'node', node, step, attempt }   a thinking step, as each node starts:
//                                           retrieving, prompting, generating,
//                                           validating, retrying, storing; and
//                                           loading (node 'loadModel'), before
//                                           generating, only when the provider
//                                           must load its model first (ASK-012)
//   { type: 'token', token, attempt }       answer tokens; attempt 2 is the retry
//   { type: 'done', result }                stored: see AskResult below
//   { type: 'cancelled' }                   the AbortSignal fired; nothing stored
//   { type: 'error', error: {code, message, ...} }  e.g. a provider error; nothing stored
//
// LangGraph is imported lazily on the first Ask (about 0.5 s, ASK-001), and
// LangSmith tracing is forced off on every run so no trace ever leaves the
// machine, whatever the environment says (NFR-027).
import { assertProvider } from './providers/provider.js';
import { isGuardedProvider } from './guard/guardedSend.js';
import { NODE_STEPS } from './askNodes/context.js';
import { retrieveNode } from './askNodes/retrieve.js';
import { buildPromptNode } from './askNodes/buildPrompt.js';
import { generateNode } from './askNodes/generate.js';
import { validateCitationsNode } from './askNodes/validateCitations.js';
import { retryNode, shouldRetry } from './askNodes/retry.js';
import { storeNode } from './askNodes/store.js';

export { NODE_STEPS };
export const ASK_NODES = Object.freeze(['retrieve', 'buildPrompt', 'generate', 'validateCitations', 'retry', 'store']);

const TRACING_ENV = ['LANGSMITH_TRACING', 'LANGSMITH_TRACING_V2', 'LANGCHAIN_TRACING', 'LANGCHAIN_TRACING_V2'];

/** Forces LangSmith / LangChain tracing off for this process (NFR-027). */
export function disableTracing(env = process.env) {
  for (const key of TRACING_ENV) env[key] = 'false';
}

let graphPromise = null;

function compile({ Annotation, StateGraph, START, END }) {
  const last = () => Annotation();
  const State = Annotation.Root({
    question: last(),
    commitSha: last(),
    snippets: last(),
    filesRead: last(),
    linesRead: last(),
    messages: last(),
    attempt: last(),
    answer: last(),
    cancelled: last(),
    provider: last(),
    model: last(),
    citations: last(),
    answerId: last(),
    guardLogId: last(),
  });
  return new StateGraph(State)
    .addNode('retrieve', retrieveNode)
    .addNode('buildPrompt', buildPromptNode)
    .addNode('generate', generateNode)
    .addNode('validateCitations', validateCitationsNode)
    .addNode('retry', retryNode)
    .addNode('store', storeNode)
    .addEdge(START, 'retrieve')
    .addEdge('retrieve', 'buildPrompt')
    .addEdge('buildPrompt', 'generate')
    .addConditionalEdges('generate', (s) => (s.cancelled ? END : 'validateCitations'), ['validateCitations', END])
    .addConditionalEdges('validateCitations', (s) => (shouldRetry(s) ? 'retry' : 'store'), ['retry', 'store'])
    .addEdge('retry', 'generate')
    .addEdge('store', END)
    .compile();
}

/** The compiled Ask graph, built once, on first use. */
export function getAskGraph() {
  if (!graphPromise) {
    disableTracing();
    graphPromise = import('@langchain/langgraph').then(compile);
    graphPromise.catch(() => (graphPromise = null));
  }
  return graphPromise;
}

function errorInfo(err) {
  const info = { code: err?.code ?? 'ask_failed', message: err?.message ?? String(err) };
  if (err?.provider) info.provider = err.provider;
  if (err?.modelId) info.modelId = err.modelId;
  return info;
}

function checkOptions(opts) {
  const { db, provider, question, commitSha } = opts ?? {};
  if (!db || typeof db.prepare !== 'function') throw new TypeError('Ask needs an open insight.db');
  assertProvider(provider);
  if (provider.describe()?.remote === true && !isGuardedProvider(provider)) {
    throw new TypeError('A remote provider can only be used through the outbound guard (guardedSend)');
  }
  if (typeof question !== 'string' || question.trim() === '') throw new TypeError('Ask needs a question');
  if (typeof commitSha !== 'string' || commitSha === '') throw new TypeError('Ask needs the current commit');
}

/**
 * @typedef {object} AskOptions
 * @property {import('better-sqlite3').Database} db  the repo's insight.db (writable: ai_* rows are written)
 * @property {{generate: Function, describe: Function}} provider  the active provider
 * @property {string} question
 * @property {string} commitSha       the current (analysed) commit
 * @property {number} tokenBudget     snippet budget, sized from the active model's context (ASK-005)
 * @property {{path: string, mode?: 'restrict'|'boost'}} [scope]  Ask About File
 * @property {AbortSignal} [signal]   Stop
 * @property {() => number} [now]     clock, unix seconds
 * @property {Function} [retrieve]    replaces the retrieval step (tests, Epic 16)
 */

/**
 * Runs the Ask graph and yields its events; the last one is done, cancelled
 * or error.
 *
 * @param {AskOptions} opts
 */
export async function* streamAsk(opts) {
  checkOptions(opts);
  const { db, provider, question, commitSha, tokenBudget, scope, signal, retrieve } = opts;
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  if (signal?.aborted) {
    yield { type: 'cancelled' };
    return;
  }

  const graph = await getAskGraph();
  disableTracing();
  const input = { question: question.trim(), commitSha, attempt: 1 };
  const final = { ...input };
  try {
    const stream = await graph.stream(input, {
      streamMode: ['custom', 'updates'],
      ...(signal ? { signal } : {}),
      configurable: { ask: { db, provider, tokenBudget, scope, now, retrieve } },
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

  if (final.cancelled || signal?.aborted || final.answerId === undefined) {
    yield { type: 'cancelled' };
    return;
  }
  yield {
    type: 'done',
    result: {
      status: 'done',
      answerId: final.answerId,
      question: final.question,
      commitSha,
      answer: final.answer,
      citations: final.citations ?? [],
      provider: final.provider,
      model: final.model,
      attempts: final.attempt,
      snippets: final.snippets ?? [],
      filesRead: final.filesRead ?? 0,
      linesRead: final.linesRead ?? 0,
    },
  };
}

/**
 * Runs the Ask graph to the end. Resolves with the stored result
 * ({status: 'done', ...}), {status: 'cancelled'} or {status: 'error', error}.
 * Rejects only for bad options.
 *
 * @param {AskOptions & {onEvent?: (event: object) => void}} opts
 */
export async function runAsk({ onEvent, ...opts } = {}) {
  let outcome = { status: 'cancelled' };
  for await (const event of streamAsk(opts)) {
    onEvent?.(event);
    if (event.type === 'done') outcome = event.result;
    else if (event.type === 'cancelled') outcome = { status: 'cancelled' };
    else if (event.type === 'error') outcome = { status: 'error', error: event.error };
  }
  return outcome;
}
