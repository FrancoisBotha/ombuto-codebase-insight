// The AI diagram graph (epic 18 AIDIAG-002: FR-120, FR-121, FR-127, NFR-034),
// on LangGraph.js, next to the Ask graph:
//
//   skeleton → retrieve → guard → generate → validate ─┬→ store → END
//                                    ↑                 │
//                                    └─────────────────┘ once, when the reply is not valid JSON
//   generate → END when cancelled.
//
// The code supplies the structure and the AI only interprets it:
//   skeleton  the kind's skeleton builder (fixed code: ./diagramSkeletons/ by
//             default, or injected) returns elements and edges with stable
//             IDs tied to raw_* lines, truncated to the run's skeleton cap
//             (per provider class, ./diagramSkeletons/skeletonCaps.js); a
//             type that can't be built for the target ends the run as
//             'unavailable' with the reason. It is checked against the
//             contract and hashed (SHA-256)
//   retrieve  reads the lines behind each element and edge
//   guard     resolves the active provider for request kind 'diagram'; a
//             remote provider must be the guarded wrapper from
//             ./guard/guardedSend.js (the existing guard), which checks every
//             request and writes its guard_log row; any other remote provider
//             is refused
//   generate  asks the provider for JSON in the kind's output schema
//   validate  parses the JSON (one retry when invalid, then the run fails
//             with the reason) and drops every ID not in the skeleton and
//             every citation that is not real lines
//   store     writes ai_diagram / ai_diagram_citation, keyed by commit and
//             skeleton hash
//
// LangGraph is orchestration only: the nodes are fixed code in
// ./diagramNodes/ (one module per node), the model never chooses tools, and
// the provider is our own interface. LangSmith tracing is forced off on every
// run (NFR-027).
//
// Events (streamDiagram yields them; runDiagram passes them to onEvent):
//   { type: 'node', node, step, attempt }  as each node starts: building_skeleton,
//                                          retrieving, checking, generating,
//                                          validating, storing; and loading
//                                          (node 'loadModel') when the model must load
//   { type: 'retry', attempt: 2, reason }  the reply was not valid JSON; asking once more
//   { type: 'token', token, attempt }
//   { type: 'done', result }               stored; see runDiagram
//   { type: 'cancelled' }                  nothing stored
//   { type: 'error', error: {code, message} }  nothing stored
//   { type: 'unavailable', kind, code, reason }  the type can't be built for this
//                                          target (e.g. no Epic 19 call path); nothing stored
import { disableTracing } from './askGraph.js';
import { isAiDiagramKind, AI_DIAGRAM_KINDS, OUTPUT_SCHEMAS } from '../../shared/diagrams/aiDiagramContract.js';
import { DIAGRAM_NODE_STEPS, DIAGRAM_REQUEST_KIND, MAX_DIAGRAM_ATTEMPTS, DiagramError, DiagramUnavailableError } from './diagramNodes/context.js';
import { skeletonNode, skeletonSha256 } from './diagramNodes/skeleton.js';
import { retrieveNode, DEFAULT_SNIPPET_LINE_BUDGET } from './diagramNodes/retrieve.js';
import { guardNode } from './diagramNodes/guard.js';
import { generateNode } from './diagramNodes/generate.js';
import { validateNode, afterValidate } from './diagramNodes/validate.js';
import { storeNode } from './diagramNodes/store.js';
import { DIAGRAM_TASKS } from './diagramNodes/prompt.js';
import { SKELETON_BUILDERS } from './diagramSkeletons/index.js';
import { buildSequenceSkeleton } from './diagramSkeletons/sequenceSkeleton.js';
import { buildQuestionSkeleton } from './diagramSkeletons/questionSkeleton.js';

export { DIAGRAM_NODE_STEPS, DIAGRAM_REQUEST_KIND, MAX_DIAGRAM_ATTEMPTS, DiagramError, DiagramUnavailableError, skeletonSha256 };

/** The default skeleton builder per kind, for runs needing their own call graph or retrieval options (sequence and question: AIDIAG-004). */
const DEFAULT_SKELETON_BUILDERS = Object.freeze({
  sequence: buildSequenceSkeleton,
  question: buildQuestionSkeleton,
});

/**
 * What the graph has registered per diagram kind: the task the prompt gives
 * the model, the JSON output schema it must answer in, and the default
 * skeleton builder (null where a run must bring its own).
 */
export const DIAGRAM_KIND_SPECS = Object.freeze(
  Object.fromEntries(
    AI_DIAGRAM_KINDS.map((kind) => [
      kind,
      Object.freeze({
        task: DIAGRAM_TASKS[kind],
        outputSchema: OUTPUT_SCHEMAS[kind],
        buildSkeleton: SKELETON_BUILDERS[kind] ?? DEFAULT_SKELETON_BUILDERS[kind] ?? null,
      }),
    ]),
  ),
);

/** The fixed nodes, in order (FR-120). */
export const DIAGRAM_NODES = Object.freeze(['skeleton', 'retrieve', 'guard', 'generate', 'validate', 'store']);

let graphPromise = null;

function compile({ Annotation, StateGraph, START, END }) {
  const last = () => Annotation();
  const State = Annotation.Root({
    kind: last(),
    scopeRef: last(),
    question: last(),
    commitSha: last(),
    skeletonData: last(), // the skeleton; LangGraph forbids a channel named like the 'skeleton' node
    skeletonSha256: last(),
    snippets: last(),
    guarded: last(),
    messages: last(),
    attempt: last(),
    reply: last(),
    retryReason: last(),
    cancelled: last(),
    provider: last(),
    model: last(),
    guardLogId: last(),
    diagram: last(),
    dropped: last(),
    droppedItems: last(),
    citations: last(),
    diagramId: last(),
    createdAt: last(),
  });
  return new StateGraph(State)
    .addNode('skeleton', skeletonNode)
    .addNode('retrieve', retrieveNode)
    .addNode('guard', guardNode)
    .addNode('generate', generateNode)
    .addNode('validate', validateNode)
    .addNode('store', storeNode)
    .addEdge(START, 'skeleton')
    .addEdge('skeleton', 'retrieve')
    .addEdge('retrieve', 'guard')
    .addEdge('guard', 'generate')
    .addConditionalEdges('generate', (s) => (s.cancelled ? END : 'validate'), ['validate', END])
    .addConditionalEdges('validate', afterValidate, ['generate', 'store'])
    .addEdge('store', END)
    .compile();
}

/** The compiled diagram graph, built once, on first use. */
export function getDiagramGraph() {
  if (!graphPromise) {
    disableTracing();
    graphPromise = import('@langchain/langgraph').then(compile);
    graphPromise.catch(() => (graphPromise = null));
  }
  return graphPromise;
}

/** The kind's registered builder, given the run's call graph and retrieval options; undefined when none. */
function defaultSkeletonBuilder(kind, { callGraph, retrieval }) {
  const build = DIAGRAM_KIND_SPECS[kind].buildSkeleton;
  if (!build) return undefined;
  return (req) => build({ ...req, ...(callGraph ? { callGraph } : {}), ...(retrieval ? { retrieval } : {}) });
}

function errorInfo(err) {
  const info = { code: err?.code ?? 'diagram_failed', message: err?.message ?? String(err) };
  if (err?.provider) info.provider = err.provider;
  return info;
}

function checkOptions(opts) {
  const { db, commitSha, kind, getProvider, question } = opts ?? {};
  if (!db || typeof db.prepare !== 'function') throw new TypeError('A diagram run needs an open insight.db');
  if (typeof commitSha !== 'string' || commitSha === '') throw new TypeError('A diagram run needs the current commit');
  if (!isAiDiagramKind(kind)) throw new TypeError(`Diagram kind must be one of ${AI_DIAGRAM_KINDS.join(', ')}`);
  if (typeof getProvider !== 'function') throw new TypeError('A diagram run needs getProvider(requestKind)');
  if (opts.scopeRef !== undefined && typeof opts.scopeRef !== 'string') throw new TypeError('scopeRef must be a string');
  if (kind === 'question' && (typeof question !== 'string' || question.trim() === '')) throw new TypeError('A question diagram needs a question');
  if (opts.skeletonCap !== undefined && !(Number.isFinite(opts.skeletonCap) && opts.skeletonCap >= 1)) throw new TypeError('skeletonCap must be a number >= 1');
}

/**
 * @typedef {object} DiagramOptions
 * @property {import('better-sqlite3').Database} db  the repo's writable insight.db
 * @property {string} commitSha   the current analysed commit
 * @property {'sequence'|'c4'|'domain'|'annotation'|'question'} kind
 * @property {string} [scopeRef]  route, function, computed diagram id or module scope; '' = whole repo
 * @property {string} [question]  for kind question
 * @property {(requestKind: 'diagram') => object|null} getProvider
 *           the local provider, or the guarded wrapper (guardedSend.providerFor({ db, requestKind })) for a remote one
 * @property {(req: {db, commitSha, kind, scopeRef, question, cap, signal}) => object|Promise<object>} [buildSkeleton]
 *           the kind's skeleton builder; default DIAGRAM_KIND_SPECS[kind].buildSkeleton
 * @property {number} [skeletonCap]  most skeleton elements: skeletonCapFor(provider)
 *           (./diagramSkeletons/skeletonCaps.js); default the smallest (embedded) cap
 * @property {object} [callGraph]  the Epic 19 call graph source for sequence and question
 *           skeletons (./diagramSkeletons/callGraph.js); default the registered one
 * @property {{mode?: 'lexical'|'semantic'|'hybrid', semantic?: object|null, tokenBudget?: number}} [retrieval]
 *           Ask retrieval for question skeletons: the selected Epic 16 mode and its embedder
 * @property {number} [snippetLineBudget]  total snippet lines in the prompt
 * @property {AbortSignal} [signal]  Cancel
 * @property {() => number} [now]  clock, unix seconds
 */

/**
 * Runs the diagram graph and yields its events; the last one is done,
 * cancelled or error. Throws a TypeError for bad options.
 *
 * @param {DiagramOptions} opts
 */
export async function* streamDiagram(opts) {
  checkOptions(opts);
  const { db, commitSha, kind, getProvider, signal } = opts;
  const buildSkeleton = opts.buildSkeleton === undefined ? defaultSkeletonBuilder(kind, opts) : opts.buildSkeleton;
  const skeletonCap = opts.skeletonCap;
  const scopeRef = opts.scopeRef ?? '';
  const question = kind === 'question' ? opts.question.trim() : null;
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const snippetLineBudget = opts.snippetLineBudget ?? DEFAULT_SNIPPET_LINE_BUDGET;
  if (signal?.aborted) {
    yield { type: 'cancelled' };
    return;
  }

  const graph = await getDiagramGraph();
  disableTracing();
  const input = { kind, scopeRef, question, commitSha, attempt: 1 };
  const final = { ...input };
  const run = { provider: null };
  try {
    const stream = await graph.stream(input, {
      streamMode: ['custom', 'updates'],
      ...(signal ? { signal } : {}),
      configurable: { diagram: { db, getProvider, buildSkeleton, skeletonCap, now, snippetLineBudget, run } },
    });
    for await (const [mode, chunk] of stream) {
      if (mode === 'custom') yield chunk;
      else if (mode === 'updates' && chunk) {
        for (const update of Object.values(chunk)) if (update) Object.assign(final, update);
      }
    }
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') yield { type: 'cancelled' };
    else if (err instanceof DiagramUnavailableError) yield { type: 'unavailable', kind, code: err.code, reason: err.message };
    else yield { type: 'error', error: errorInfo(err) };
    return;
  }

  if (final.cancelled || signal?.aborted || final.diagramId === undefined) {
    yield { type: 'cancelled' };
    return;
  }
  yield {
    type: 'done',
    result: {
      status: 'done',
      id: final.diagramId,
      commitSha,
      kind,
      scopeRef,
      question,
      skeletonSha256: final.skeletonSha256,
      skeleton: final.skeletonData,
      provider: final.provider,
      model: final.model,
      createdAt: final.createdAt,
      diagram: final.diagram,
      dropped: final.dropped ?? 0,
      droppedItems: final.droppedItems ?? [],
      citations: final.citations ?? [],
      guardLogId: Number.isInteger(final.guardLogId) ? final.guardLogId : null,
      guarded: final.guarded === true,
      attempts: final.attempt,
      outOfDate: false,
    },
  };
}

/**
 * Runs the diagram graph to the end. Resolves with the stored result
 * ({status: 'done', id, diagram, dropped, ...}), {status: 'cancelled'},
 * {status: 'unavailable', kind, code, reason} (the type can't be built for
 * the target, e.g. no Epic 19 call path) or {status: 'error', error: {code,
 * message}}. Rejects only for bad options.
 *
 * @param {DiagramOptions & {onEvent?: (event: object) => void}} opts
 */
export async function runDiagram({ onEvent, ...opts } = {}) {
  let outcome = { status: 'cancelled' };
  for await (const event of streamDiagram(opts)) {
    onEvent?.(event);
    if (event.type === 'done') outcome = event.result;
    else if (event.type === 'cancelled') outcome = { status: 'cancelled' };
    else if (event.type === 'error') outcome = { status: 'error', error: event.error };
    else if (event.type === 'unavailable') outcome = { status: 'unavailable', kind: event.kind, code: event.code, reason: event.reason };
  }
  return outcome;
}
