// The Ask graph (epic 10 ASK-006, FR-063/FR-064; retrieval modes epic 16
// SEMRET-005, FR-102), on LangGraph.js:
//
//   routeRetrieval ─┬─ lexical ───────────────────────→ retrieve ─┬→ buildPrompt
//                   ├─ semantic → semanticRetrieve ──→ fuse ───────┤
//                   └─ hybrid ──→ semanticRetrieve ──→ retrieve → fuse
//
//   buildPrompt → generate → validateCitations ─┬→ store → END
//                    ↑                          │
//                    └──────── retry ←──────────┘ (once, when no citation is valid)
//   generate → END when cancelled.
//
// Retrieval modes: lexical runs only retrieve (snippets tagged leg='lexical');
// semantic runs only semanticRetrieve (leg='semantic'); hybrid runs both and
// fuses them by reciprocal-rank fusion within the same snippet budget, merging
// overlapping ranges into one snippet that keeps both leg tags. Semantic or
// hybrid without an embedding model or vectors (or a failed question
// embedding) runs lexical and emits a 'lexical_fallback' thinking step. The
// mode actually used is stored as ai_answer.retrieval_mode. With no mode (or
// lexical) the run is exactly the Epic 10 one.
//
// Context sources (epic 35 EGRS-009): buildPrompt also adds structured
// analysis results the question is about, such as the destination inventory
// for "what external services does this call?" (./askContextSources.js).
//
// LangGraph is used for orchestration only: the nodes are fixed code in
// ./askNodes/ (one module per node), the model never chooses tools, and the
// provider is our own interface (./providers/provider.js), not a LangChain
// model wrapper.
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
//   { type: 'node', node: 'semanticRetrieve', step: 'searched_by_meaning', matches, label }
//                                           after the semantic leg's search
//                                           ('Searched by meaning: N matches')
//   { type: 'node', node: 'routeRetrieval', step: 'lexical_fallback', requestedMode, reason, label }
//                                           semantic search can't run (reason:
//                                           no_model, no_vectors, embed_failed)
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
import { routeRetrievalNode, firstLeg } from './askNodes/routeRetrieval.js';
import { semanticRetrieveNode, afterSemantic } from './askNodes/semanticRetrieve.js';
import { fuseNode, afterLexical } from './askNodes/fuse.js';
import { DEFAULT_RETRIEVAL_MODE, RETRIEVAL_MODES, isRetrievalMode } from './semanticRetrieval.js';
import { buildPromptNode } from './askNodes/buildPrompt.js';
import { generateNode } from './askNodes/generate.js';
import { validateCitationsNode } from './askNodes/validateCitations.js';
import { retryNode, shouldRetry } from './askNodes/retry.js';
import { storeNode } from './askNodes/store.js';

export { NODE_STEPS };
export const ASK_NODES = Object.freeze(['retrieve', 'buildPrompt', 'generate', 'validateCitations', 'retry', 'store']);
/** The retrieval-mode nodes epic 16 adds in front of buildPrompt (SEMRET-005). */
export const RETRIEVAL_NODES = Object.freeze(['routeRetrieval', 'retrieve', 'semanticRetrieve', 'fuse']);
export { RETRIEVAL_MODES };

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
    retrievalMode: last(),
    lexicalSnippets: last(),
    semanticSnippets: last(),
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
    .addNode('routeRetrieval', routeRetrievalNode)
    .addNode('retrieve', retrieveNode)
    .addNode('semanticRetrieve', semanticRetrieveNode)
    .addNode('fuse', fuseNode)
    .addNode('buildPrompt', buildPromptNode)
    .addNode('generate', generateNode)
    .addNode('validateCitations', validateCitationsNode)
    .addNode('retry', retryNode)
    .addNode('store', storeNode)
    .addEdge(START, 'routeRetrieval')
    .addConditionalEdges('routeRetrieval', firstLeg, ['retrieve', 'semanticRetrieve'])
    .addConditionalEdges('semanticRetrieve', afterSemantic, ['retrieve', 'fuse'])
    .addConditionalEdges('retrieve', afterLexical, ['fuse', 'buildPrompt'])
    .addEdge('fuse', 'buildPrompt')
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
  const mode = opts.retrievalMode;
  if (mode !== undefined && mode !== null && !isRetrievalMode(mode)) {
    throw new TypeError(`Ask retrieval mode must be one of ${RETRIEVAL_MODES.join(', ')}`);
  }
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
 * @property {Function} [retrieve]    replaces the lexical retrieval step (tests)
 * @property {'lexical'|'semantic'|'hybrid'} [retrievalMode]  default lexical (FR-102)
 * @property {{embed: (texts: string[]) => Promise<Float32Array[]>, modelId: string, topK?: number} | null} [semantic]
 *           the embedding model: inferenceClient.embed and its registry id. Without it,
 *           semantic and hybrid fall back to lexical
 * @property {Array<{kind: 'host'|'env', value: string}>} [egressAllowlist]  the repo's expected services: the
 *           destination-inventory context source (EGRS-009, ./askContextSources.js) applies them to its flags
 */

/**
 * Runs the Ask graph and yields its events; the last one is done, cancelled
 * or error.
 *
 * @param {AskOptions} opts
 */
export async function* streamAsk(opts) {
  checkOptions(opts);
  const { db, provider, question, commitSha, tokenBudget, scope, signal, retrieve, semantic } = opts;
  const egressAllowlist = Array.isArray(opts.egressAllowlist) ? opts.egressAllowlist : [];
  const retrievalMode = opts.retrievalMode ?? DEFAULT_RETRIEVAL_MODE;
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
      configurable: { ask: { db, provider, tokenBudget, scope, now, retrieve, retrievalMode, semantic, egressAllowlist } },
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
      retrievalMode: final.retrievalMode ?? DEFAULT_RETRIEVAL_MODE,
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
