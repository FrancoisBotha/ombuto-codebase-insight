// The Investigate graph (epic 36 TOOLS-007, FR-202, NFR-069, NFR-070), on
// LangGraph.js. Ask's opt-in "Investigate with tools" mode: the model calls
// the Insight tools (./tools/registry.js) in a bounded loop.
//
//   guardQuestion → buildPrompt → generate ─┬─ no tool calls ───────────→ validate ─┬─→ store → END
//                                    ↑      ├─ tool calls ─→ runTools ─┬─ under the bounds ─┘ (back to generate)
//                                    │      │                          └─ at a bound ─→ limit ─┐
//                                    │      └─ tool calls at a bound ─→ limit ─────────────────┤
//                                    └──────────────────── final generate (answer now) ←───────┘
//   validate → retry → final generate: once, when no citation of an answer built on steps is valid (TOOLS-008).
//   generate / runTools → END when cancelled.
//
// This is the deliberate exception to Architecture §3's "the model never
// chooses tools" (decided 2026-11-22, Architecture §4). It stays safe by:
// - Offering only the registry's tools in the enabled scopes; unknown tools,
//   scope-off tools and bad arguments return error results that count as
//   calls (./investigateNodes/runTools.js).
// - Bounds: at most 8 tool calls, 2 minutes, and a tool-output budget sized
//   from the provider's context (budgetInfo() through ./snippetBudget.js). At
//   a bound the model is told to answer with what it has.
// - The guard: for a remote provider the question is checked first, and every
//   tool result passes the guard node (request_kind 'tool') before it is
//   sent; a blocked result is replaced with "[withheld by the outbound
//   guard]". Every generate request is also guarded as a whole, as in Ask.
//   Local providers skip the guard.
// - Read-only tools: the tools run on the caller's tools connection
//   (toolsCtx, the tools' read-only connection); the answer and its steps are written by the
//   store node on `db`, the AI service's writer.
//
// Citations: code claims cite [path:line] (checked as in Ask); data claims
// cite [step:N], valid when step N exists and any path cited with it appears
// in its result or in the commit's files. Unsupported claims are marked
// unverified (./investigateCitations.js). As in Ask, an answer built on tool
// steps with no valid citation is re-asked once (./investigateNodes/retry.js,
// TOOLS-008); the second answer is stored either way.
//
// Events (streamInvestigate yields them; runInvestigate passes them to onEvent):
//   { type: 'node', node, step, turn }     a thinking step (INVESTIGATE_STEPS); limit adds { bound }
//   { type: 'token', token, turn }         model text; each turn starts again
//   { type: 'step', step }                 a finished tool call: { seq, tool, args, status, rows,
//                                          truncated, guardDecision, guardLogId, durationMs, label }
//                                          label: 'Step 2 · list_chokepoints · 14 rows'
//   { type: 'done', result }               stored (see streamInvestigate)
//   { type: 'cancelled' }                  nothing stored
//   { type: 'error', error: {code, message, ...} }  nothing stored
import { assertProvider } from './providers/provider.js';
import { isGuardedProvider } from './guard/guardedSend.js';
import { listTools as registryListTools, callTool as registryCallTool, SCOPES } from './tools/registry.js';
import { createSnippetBudgeter } from './snippetBudget.js';
import { disableTracing } from './askGraph.js';
import { INVESTIGATE_STEPS } from './investigateNodes/context.js';
import { guardQuestionNode } from './investigateNodes/guardQuestion.js';
import { buildPromptNode } from './investigateNodes/prompt.js';
import { generateNode, afterGenerate } from './investigateNodes/generate.js';
import { runToolsNode, afterTools, publicStep } from './investigateNodes/runTools.js';
import { limitNode, validateNode, storeNode } from './investigateNodes/finish.js';
import { retryNode, afterValidate } from './investigateNodes/retry.js';

export { INVESTIGATE_STEPS };

/** The loop's bounds (NFR-069). */
export const INVESTIGATE_LIMITS = Object.freeze({ maxToolCalls: 8, maxDurationMs: 120_000 });

export const INVESTIGATE_NODES = Object.freeze(['guardQuestion', 'buildPrompt', 'generate', 'runTools', 'limit', 'validate', 'retry', 'store']);

let graphPromise = null;

function compile({ Annotation, StateGraph, START, END }) {
  const last = () => Annotation();
  const State = Annotation.Root({
    question: last(),
    commitSha: last(),
    messages: last(),
    turn: last(),
    answer: last(),
    pendingCalls: last(),
    steps: last(),
    calls: last(),
    outputTokens: last(),
    bound: last(),
    final: last(),
    cancelled: last(),
    provider: last(),
    model: last(),
    guardLogId: last(),
    citations: last(),
    stepCitations: last(),
    claims: last(),
    unverified: last(),
    lineHints: last(),
    retried: last(),
    answerId: last(),
  });
  const routes = (fn) => (s, config) => {
    const next = fn(s, config);
    return next === 'end' ? END : next;
  };
  return new StateGraph(State)
    .addNode('guardQuestion', guardQuestionNode)
    .addNode('buildPrompt', buildPromptNode)
    .addNode('generate', generateNode)
    .addNode('runTools', runToolsNode)
    .addNode('limit', limitNode)
    .addNode('validate', validateNode)
    .addNode('retry', retryNode)
    .addNode('store', storeNode)
    .addEdge(START, 'guardQuestion')
    .addEdge('guardQuestion', 'buildPrompt')
    .addEdge('buildPrompt', 'generate')
    .addConditionalEdges('generate', routes(afterGenerate), ['validate', 'limit', 'runTools', END])
    .addConditionalEdges('runTools', routes(afterTools), ['limit', 'generate', END])
    .addEdge('limit', 'generate')
    .addConditionalEdges('validate', afterValidate, ['retry', 'store'])
    .addEdge('retry', 'generate')
    .addEdge('store', END)
    .compile();
}

/** The compiled Investigate graph, built once, on first use. */
export function getInvestigateGraph() {
  if (!graphPromise) {
    disableTracing();
    graphPromise = import('@langchain/langgraph').then(compile);
    graphPromise.catch(() => (graphPromise = null));
  }
  return graphPromise;
}

function errorInfo(err) {
  const info = { code: err?.code ?? 'investigate_failed', message: err?.message ?? String(err) };
  if (err?.provider) info.provider = err.provider;
  if (Number.isInteger(err?.guardLogId)) info.guardLogId = err.guardLogId;
  if (err?.reason) info.reason = err.reason;
  return info;
}

function checkOptions(opts) {
  const { db, provider, question, commitSha, tools } = opts ?? {};
  if (!db || typeof db.prepare !== 'function') throw new TypeError('Investigate needs an open insight.db (the AI writer)');
  assertProvider(provider);
  if (provider.describe()?.remote === true) {
    if (!isGuardedProvider(provider)) throw new TypeError('A remote provider can only be used through the outbound guard (guardedSend)');
    if (typeof provider.guardText !== 'function') throw new TypeError('The guarded provider has no guard node for tool results');
  }
  if (typeof question !== 'string' || question.trim() === '') throw new TypeError('Investigate needs a question');
  if (typeof commitSha !== 'string' || commitSha === '') throw new TypeError('Investigate needs the current commit');
  if (tools !== undefined && (typeof tools?.listTools !== 'function' || typeof tools?.callTool !== 'function')) {
    throw new TypeError('tools must have listTools() and callTool(name, args, ctx)');
  }
}

/** The registry bound to `scopes` (default: all), as createScopedTools shapes it. */
function registryTools(scopes) {
  return {
    listTools: () => registryListTools(scopes),
    callTool: (name, args, ctx = {}) => registryCallTool(name, args, { ...ctx, scopes }),
  };
}

/** A tool's argument schema without the `commit` property. */
function withoutCommit(schema) {
  if (!schema?.properties || !('commit' in schema.properties)) return schema;
  const { commit: _commit, ...properties } = schema.properties;
  return { ...schema, properties, ...(Array.isArray(schema.required) ? { required: schema.required.filter((r) => r !== 'commit') } : {}) };
}

const positiveInt = (n, d) => (Number.isFinite(n) && n > 0 ? Math.floor(n) : d);

/**
 * @typedef {object} InvestigateOptions
 * @property {import('better-sqlite3').Database} db  the repo's insight.db on the AI service's writer (ai_* rows are written here)
 * @property {{generate: Function, describe: Function, supportsTools?: Function}} provider  the active provider (a remote one only guarded)
 * @property {string} question
 * @property {string} commitSha  the current (analysed) commit
 * @property {{listTools: () => object[], callTool: (name: string, args: object, ctx: object) => Promise<object>}} [tools]
 *           the registry as main scopes it (tools/scopedTools.js); default: the registry with `scopes`
 * @property {Iterable<string>} [scopes]  the enabled scopes when `tools` is not given (default: all)
 * @property {object} [toolsCtx]  callTool's ctx: { db }, the tools' read-only connection, or { repoPath, userDataPath }
 * @property {number} [tokenBudget]  the tool-output budget in estimated tokens; default: sized from the provider (snippetBudget)
 * @property {{maxToolCalls?: number, maxDurationMs?: number}} [limits]  default INVESTIGATE_LIMITS
 * @property {AbortSignal} [signal]
 * @property {() => number} [now]    clock, unix seconds (created_at)
 * @property {() => number} [clock]  clock, milliseconds (the time bound and durations)
 */

/**
 * Runs the Investigate graph and yields its events; the last one is done,
 * cancelled or error. The done result: { status: 'done', mode: 'investigate',
 * answerId, question, commitSha, answer, citations, stepCitations, claims,
 * unverified, steps, bound, provider, model }.
 *
 * @param {InvestigateOptions} opts
 */
export async function* streamInvestigate(opts) {
  checkOptions(opts);
  const { db, provider, question, commitSha, signal } = opts;
  const now = opts.now ?? (() => Math.floor(Date.now() / 1000));
  const clock = opts.clock ?? (() => Date.now());
  const limits = {
    maxToolCalls: positiveInt(opts.limits?.maxToolCalls, INVESTIGATE_LIMITS.maxToolCalls),
    maxDurationMs: positiveInt(opts.limits?.maxDurationMs, INVESTIGATE_LIMITS.maxDurationMs),
  };
  if (signal?.aborted) {
    yield { type: 'cancelled' };
    return;
  }

  try {
    if (typeof provider.supportsTools === 'function') {
      const support = await provider.supportsTools();
      if (support?.supported !== true) {
        yield { type: 'error', error: { code: 'tools_unsupported', message: support?.reason || 'This provider does not support tool calls.' } };
        return;
      }
    }
  } catch (err) {
    yield { type: 'error', error: errorInfo(err) };
    return;
  }

  const tools = opts.tools ?? registryTools(opts.scopes === undefined ? undefined : [...opts.scopes]);
  const offeredList = tools.listTools();
  const offered = new Map(offeredList.map((t) => [t.name, t]));
  const known = new Map(registryListTools(SCOPES).map((t) => [t.name, t.scope]));
  // Investigate answers about the current analysed commit, so the model is not offered `commit`
  // (TOOLS-008: models filled it with "latest", "HEAD" or "", failing every call); runTools drops it.
  const toolDefs = offeredList.map((t) => ({ name: t.name, description: t.description, parameters: withoutCommit(t.inputSchema) }));
  const toolOutputBudget = positiveInt(opts.tokenBudget, 0) || positiveInt(await createSnippetBudgeter()(provider, { question }), 1);

  const graph = await getInvestigateGraph();
  disableTracing();
  const input = { question: question.trim(), commitSha, turn: 1, steps: [], calls: 0, outputTokens: 0, bound: null, final: false };
  const final = { ...input };
  const context = {
    db,
    provider,
    remote: provider.describe()?.remote === true,
    tools,
    toolsCtx: opts.toolsCtx ?? {},
    offered,
    known,
    toolDefs,
    limits,
    toolOutputBudget,
    now,
    clock,
    startedAt: clock(),
  };
  try {
    const stream = await graph.stream(input, {
      streamMode: ['custom', 'updates'],
      recursionLimit: 4 * limits.maxToolCalls + 24,
      ...(signal ? { signal } : {}),
      configurable: { investigate: context },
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
      mode: 'investigate',
      answerId: final.answerId,
      question: final.question,
      commitSha,
      answer: final.answer,
      citations: final.citations ?? [],
      stepCitations: final.stepCitations ?? [],
      claims: final.claims ?? [],
      unverified: final.unverified === true,
      steps: (final.steps ?? []).map(publicStep),
      bound: final.bound ?? null,
      provider: final.provider,
      model: final.model,
    },
  };
}

/**
 * Runs the Investigate graph to the end. Resolves with the stored result
 * ({status: 'done', ...}), {status: 'cancelled'} or {status: 'error', error}.
 * Rejects only for bad options.
 *
 * @param {InvestigateOptions & {onEvent?: (event: object) => void}} opts
 */
export async function runInvestigate({ onEvent, ...opts } = {}) {
  let outcome = { status: 'cancelled' };
  for await (const event of streamInvestigate(opts)) {
    onEvent?.(event);
    if (event.type === 'done') outcome = event.result;
    else if (event.type === 'cancelled') outcome = { status: 'cancelled' };
    else if (event.type === 'error') outcome = { status: 'error', error: event.error };
  }
  return outcome;
}
