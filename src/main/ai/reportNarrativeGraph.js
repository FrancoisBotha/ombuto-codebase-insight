// The Share Report's AI narrative graph (epic 22 SHARE-006, FR-154), on
// LangGraph.js next to the Ask, diagram and help graphs:
//
//   buildPrompt → guard → generate → validate ─┬→ store → END
//                            ↑                 │
//                            └─────────────────┘ once, when validation rejects the narrative
//   generate → END when cancelled.
//
//   buildPrompt  the serialised report model for the selected sections only
//                (./reportNarrativeNodes/prompt.js promptModel): metrics, file
//                paths and package / rule names, never code or secret values
//   guard        resolves the active provider for request kind 'summary'; a remote
//                provider must be the guarded wrapper from ./guard/guardedSend.js,
//                which checks every request and writes its guard_log row; any
//                other remote provider is refused. Local providers do not log
//   generate     streams the narrative through the provider; Cancel aborts it
//   validate     rejects a narrative naming files or numbers not in the data;
//                one retry, then the run fails with narrative_invalid
//   store        writes ai_report_narrative for the commit and section set,
//                replacing an earlier one (./reportNarrativeStore.js)
//
// LangGraph is orchestration only: the nodes are fixed code in
// ./reportNarrativeNodes/ (one module per node), the model never chooses tools,
// and the provider is our own interface. LangSmith tracing is forced off.
//
// Events (streamNarrative yields them; runNarrative passes them to onEvent):
//   { type: 'node', node, step, attempt }  as each node starts: reading_report, checking,
//                                          generating, validating, storing; and loading
//                                          (node 'loadModel') when the model must load
//   { type: 'retry', attempt: 2, reason }
//   { type: 'token', token, attempt }
//   { type: 'done', result }               see runNarrative
//   { type: 'cancelled' }
//   { type: 'error', error: {code, message} }
import { disableTracing } from './askGraph.js';
import {
  NARRATIVE_NODE_STEPS,
  NARRATIVE_REQUEST_KIND,
  MAX_NARRATIVE_ATTEMPTS,
  NarrativeError,
} from './reportNarrativeNodes/context.js';
import { buildPromptNode } from './reportNarrativeNodes/buildPrompt.js';
import { guardNode, NO_PROVIDER_MESSAGE } from './reportNarrativeNodes/guard.js';
import { generateNode } from './reportNarrativeNodes/generate.js';
import { validateNode, afterValidate, checkNarrative, cleanNarrative } from './reportNarrativeNodes/validate.js';
import { storeNode } from './reportNarrativeNodes/store.js';
import { promptModel } from './reportNarrativeNodes/prompt.js';

export {
  NARRATIVE_NODE_STEPS,
  NARRATIVE_REQUEST_KIND,
  MAX_NARRATIVE_ATTEMPTS,
  NarrativeError,
  NO_PROVIDER_MESSAGE,
  promptModel,
  checkNarrative,
  cleanNarrative,
};

/** The fixed nodes, in order. */
export const NARRATIVE_NODES = Object.freeze(['buildPrompt', 'guard', 'generate', 'validate', 'store']);

let graphPromise = null;

function compile({ Annotation, StateGraph, START, END }) {
  const last = () => Annotation();
  const State = Annotation.Root({
    data: last(),
    messages: last(),
    attempt: last(),
    reply: last(),
    text: last(),
    retryReason: last(),
    cancelled: last(),
    provider: last(),
    model: last(),
    guarded: last(),
    guardLogId: last(),
    stored: last(),
  });
  return new StateGraph(State)
    .addNode('buildPrompt', buildPromptNode)
    .addNode('guard', guardNode)
    .addNode('generate', generateNode)
    .addNode('validate', validateNode)
    .addNode('store', storeNode)
    .addEdge(START, 'buildPrompt')
    .addEdge('buildPrompt', 'guard')
    .addEdge('guard', 'generate')
    .addConditionalEdges('generate', (s) => (s.cancelled ? END : 'validate'), ['validate', END])
    .addConditionalEdges('validate', (s) => afterValidate(s), ['generate', 'store'])
    .addEdge('store', END)
    .compile();
}

/** The compiled narrative graph, built once, on first use. */
export function getNarrativeGraph() {
  if (!graphPromise) {
    disableTracing();
    graphPromise = import('@langchain/langgraph').then(compile);
    graphPromise.catch(() => (graphPromise = null));
  }
  return graphPromise;
}

function errorInfo(err) {
  const info = { code: err?.code ?? 'narrative_failed', message: err?.message ?? String(err) };
  if (err?.provider) info.provider = err.provider;
  return info;
}

function checkOptions(opts) {
  const { db, model, getProvider } = opts ?? {};
  if (!db || typeof db.prepare !== 'function') throw new TypeError('A narrative run needs a writable insight.db');
  if (!model || typeof model !== 'object' || typeof model.commitSha !== 'string' || !model.sections) {
    throw new TypeError('A narrative run needs a report model for an analysed commit');
  }
  if (typeof getProvider !== 'function') throw new TypeError('A narrative run needs getProvider(requestKind)');
}

/**
 * @typedef {object} NarrativeOptions
 * @property {import('better-sqlite3').Database} db  writable; the store node writes ai_report_narrative
 * @property {object} model  the report model (src/main/report/reportModel.js) for the selected sections
 * @property {(requestKind: 'summary') => object|null} getProvider
 *           the local provider, or the guarded wrapper (guardedSend.providerFor({ db, requestKind })) for a remote one
 * @property {AbortSignal} [signal]  Cancel
 * @property {() => number} [now]  clock, unix seconds
 */

/**
 * Runs the narrative graph and yields its events; the last one is done,
 * cancelled or error. Throws a TypeError for bad options.
 *
 * @param {NarrativeOptions} opts
 */
export async function* streamNarrative(opts) {
  checkOptions(opts);
  const { db, model, getProvider, signal } = opts;
  const now = typeof opts.now === 'function' ? opts.now : () => Math.floor(Date.now() / 1000);
  if (signal?.aborted) {
    yield { type: 'cancelled' };
    return;
  }

  const graph = await getNarrativeGraph();
  disableTracing();
  const input = { attempt: 1 };
  const final = { ...input };
  const run = { provider: null };
  try {
    const stream = await graph.stream(input, {
      streamMode: ['custom', 'updates'],
      ...(signal ? { signal } : {}),
      configurable: { narrative: { db, model, getProvider, now, run } },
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

  if (final.cancelled || signal?.aborted || !final.stored) {
    yield { type: 'cancelled' };
    return;
  }
  yield {
    type: 'done',
    result: {
      status: 'done',
      narrative: { ...final.stored, guarded: final.guarded === true },
      attempts: final.attempt,
    },
  };
}

/**
 * Runs the narrative graph to the end. Resolves with
 * {status: 'done', narrative: {commitSha, sectionsKey, provider, model, text, guardLogId, createdAt, guarded}, attempts},
 * {status: 'cancelled'} or {status: 'error', error: {code, message}}. Rejects only for bad options.
 *
 * @param {NarrativeOptions & {onEvent?: (event: object) => void}} opts
 */
export async function runNarrative({ onEvent, ...opts } = {}) {
  let outcome = { status: 'cancelled' };
  for await (const event of streamNarrative(opts)) {
    onEvent?.(event);
    if (event.type === 'done') outcome = event.result;
    else if (event.type === 'cancelled') outcome = { status: 'cancelled' };
    else if (event.type === 'error') outcome = { status: 'error', error: event.error };
  }
  return outcome;
}
