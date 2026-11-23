// Investigate node: runTools (epic 36 TOOLS-007, FR-202, NFR-069, NFR-070).
// Runs the model's pending tool calls in order, one step each:
//
//   parse → schema check → registry.callTool → guard node (remote) → append
//
// - Only the offered tools (the registry's tools in the enabled scopes) run.
//   An unknown tool, a tool whose scope is off, or arguments that are not a
//   JSON object or fail the tool's schema return an error result to the
//   model, and still count as a call.
// - Bounds: at most limits.maxToolCalls calls, limits.maxDurationMs since the
//   run started, and the tool-output budget (estimated tokens of results
//   sent to the model, sized from the provider's context by snippetBudget).
//   A call past a bound is not run; a result past the budget is cut and the
//   budget bound is set. The graph then tells the model to answer.
// - Remote providers: every result goes through the guard node
//   (provider.guardText, request_kind 'tool') before it is appended. A blocked
//   result is replaced with "[withheld by the outbound guard]"; a redacted
//   one is sent redacted. Local providers skip the guard.
// - The tools run on the tools' read-only connection (ctx.toolsCtx); nothing
//   here writes. The steps are stored by the store node, on the AI writer.
import { checkArgs } from '../tools/argSchema.js';
import { estimateTokens } from '../retrieval.js';
import { stepResultText, WITHHELD_BY_GUARD } from './prompt.js';
import { investigateContext, emit, emitStep, reachedBound } from './context.js';

/** Most characters of a result stored in ai_tool_call.result_json. */
export const MAX_STORED_RESULT_CHARS = 200_000;

const CHARS_PER_TOKEN = 4;

const errorResult = (status, code, message, field) => ({
  status,
  rows: null,
  truncated: false,
  resultText: JSON.stringify({ error: field === undefined ? { code, message } : { code, message, field } }),
});

/**
 * Models send "" for an optional string they mean to leave out (get_history's
 * path, TOOLS-008). An empty string for an optional argument that can't be
 * empty (minLength > 0) is treated as not given; required ones are still checked.
 */
function dropEmptyOptionals(schema, args) {
  const required = new Set(Array.isArray(schema?.required) ? schema.required : []);
  for (const [key, value] of Object.entries(args)) {
    if (value !== '' || required.has(key)) continue;
    if ((schema?.properties?.[key]?.minLength ?? 0) > 0) delete args[key];
  }
}

/** Parses, checks and runs one call. Never throws. */
async function runOne(call, ctx) {
  const { name } = call;
  const tool = ctx.offered.get(name);
  if (!tool) {
    const scope = ctx.known.get(name);
    if (scope) return errorResult('rejected', 'scope_off', `${name} is not available: the ${scope} scope is turned off in Settings`);
    return errorResult('error', 'unknown_tool', `Unknown tool ${JSON.stringify(name)}: it is not one of the offered tools`);
  }
  const raw = call.arguments ?? {};
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return errorResult('error', 'invalid_argument', '(arguments): must be a JSON object', '(arguments)');
  }
  // Investigate always reads the current analysed commit; a `commit` the model sends is ignored (TOOLS-008).
  const { commit: _commit, ...args } = raw;
  dropEmptyOptionals(tool.inputSchema, args);
  const problem = checkArgs(tool.inputSchema, args);
  if (problem) {
    // Name what the tool does take, so the model can fix the call (TOOLS-008: models invented filters).
    const accepted = Object.keys(tool.inputSchema?.properties ?? {}).filter((k) => k !== 'commit');
    const message = /: unknown argument$/.test(problem.message) ? `${problem.message}; ${name} takes: ${accepted.join(', ') || 'no arguments'}` : problem.message;
    return errorResult('error', 'invalid_argument', message, problem.field);
  }

  let r;
  try {
    r = await ctx.tools.callTool(name, args, ctx.toolsCtx);
  } catch (err) {
    return errorResult('error', 'failed', `${name} failed: ${err?.message ?? String(err)}`);
  }
  if (r?.ok) {
    const rows = Array.isArray(r.result?.rows) ? r.result.rows.length : 0;
    return { status: 'ok', rows, truncated: r.result?.truncated === true, resultText: JSON.stringify(r.result) };
  }
  const error = r?.error ?? { code: 'failed', message: `${name} failed` };
  const status = r?.status === 'timeout' ? 'timeout' : r?.status === 'rejected' || error.code === 'scope_off' ? 'rejected' : 'error';
  return { status, rows: null, truncated: false, resultText: JSON.stringify({ error }) };
}

/** "Step 2 · list_chokepoints · 14 rows" */
export function stepLabel({ seq, tool, status, rows }) {
  const what = status === 'ok' ? `${rows} ${rows === 1 ? 'row' : 'rows'}` : status;
  return `Step ${seq} · ${tool} · ${what}`;
}

/** The step as the Ask screen and the done result show it. */
export function publicStep(s) {
  return {
    seq: s.seq,
    tool: s.tool,
    args: s.args,
    status: s.status,
    rows: s.rows,
    truncated: s.truncated,
    guardDecision: s.guardDecision,
    guardLogId: s.guardLogId,
    durationMs: s.durationMs,
    label: stepLabel(s),
  };
}

export async function runToolsNode(state, config) {
  const ctx = investigateContext(config);
  const signal = config?.signal;
  emitStep(config, 'runTools', state);

  const steps = [...(state.steps ?? [])];
  const run = [];
  const toolMessages = [];
  let calls = state.calls ?? 0;
  let used = state.outputTokens ?? 0;
  let bound = state.bound ?? null;

  for (const call of state.pendingCalls ?? []) {
    bound = bound ?? reachedBound({ ...state, calls, outputTokens: used }, ctx);
    if (bound) break;
    if (signal?.aborted) return { cancelled: true };
    calls += 1;
    const seq = calls;
    const started = ctx.clock();
    const outcome = await runOne(call, ctx);

    // The tool-output budget: cut a result that doesn't fit, then stop.
    let text = outcome.resultText;
    let cut = false;
    const remaining = Math.max(0, ctx.toolOutputBudget - used);
    if (estimateTokens(text) > remaining) {
      text = text.slice(0, remaining * CHARS_PER_TOKEN);
      cut = true;
      bound = 'budget';
    }
    used += estimateTokens(text);

    // The guard node (remote providers only).
    let status = outcome.status;
    let sent = text;
    let guardDecision = null;
    let guardLogId = null;
    if (ctx.remote) {
      const g = await ctx.provider.guardText({ text, requestKind: 'tool', signal });
      guardDecision = g.decision;
      guardLogId = Number.isInteger(g.guardLogId) ? g.guardLogId : null;
      if (g.decision === 'withheld') {
        sent = WITHHELD_BY_GUARD;
        status = 'withheld';
      } else sent = g.text;
    }

    const step = {
      seq,
      tool: String(call.name),
      args: call.arguments ?? {},
      status,
      rows: outcome.rows,
      truncated: outcome.truncated || cut,
      resultJson: outcome.resultText.length > MAX_STORED_RESULT_CHARS ? outcome.resultText.slice(0, MAX_STORED_RESULT_CHARS) : outcome.resultText,
      sentText: sent,
      guardDecision,
      guardLogId,
      durationMs: Math.max(0, Math.round(ctx.clock() - started)),
      createdAt: ctx.now(),
    };
    steps.push(step);
    run.push(call);
    toolMessages.push({
      role: 'tool',
      toolCallId: call.id,
      name: step.tool,
      content: stepResultText({ seq, tool: step.tool, status, rows: step.rows, truncated: step.truncated, result: sent }),
    });
    emit(config, { type: 'step', step: publicStep(step) });
  }

  // The assistant turn keeps only the calls that ran, so every call has its result.
  const messages = [...state.messages];
  if (run.length > 0) messages.push({ role: 'assistant', content: state.answer ?? '', toolCalls: run }, ...toolMessages);
  return { messages, steps, calls, outputTokens: used, bound, pendingCalls: [] };
}

/** After the calls: at a bound, ask for the answer; else the next turn. */
export function afterTools(state, config) {
  if (state.cancelled) return 'end';
  return reachedBound(state, investigateContext(config)) ? 'limit' : 'generate';
}
