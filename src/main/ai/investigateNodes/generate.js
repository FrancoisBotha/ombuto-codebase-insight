// Investigate node: generate. One model turn with the offered tool
// definitions. Text tokens stream out tagged with the turn; the result's
// toolCalls ([{ id, name, arguments }], TOOLS-006) become the pending calls
// the runTools node parses and runs. After a bound (state.final) the tools
// are still described (some APIs refuse tool turns without them), but any
// call the model makes is ignored and its text is the answer. An empty final
// answer becomes the CANNOT_ANSWER sentence.
import { ProviderError } from '../providers/provider.js';
import { INVESTIGATE_CANNOT_ANSWER } from './prompt.js';
import { investigateContext, emit, emitStep, reachedBound } from './context.js';

async function loadIfNeeded(provider, state, config) {
  if (typeof provider.needsLoad !== 'function' || typeof provider.load !== 'function') return;
  if (!provider.needsLoad()) return;
  emitStep(config, 'loadModel', state);
  await provider.load();
}

export async function generateNode(state, config) {
  const { provider, toolDefs } = investigateContext(config);
  const signal = config?.signal;
  const turn = state.turn ?? 1;
  const described = provider.describe() ?? {};

  let text = '';
  let result;
  try {
    await loadIfNeeded(provider, state, config);
    if (signal?.aborted) return { cancelled: true };
    emitStep(config, 'generate', state);
    const stream = provider.generate({ messages: state.messages, stream: true, signal, tools: toolDefs });
    for await (const token of stream) {
      text += token;
      emit(config, { type: 'token', token, turn });
    }
    result = (await stream.result) ?? {};
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') return { cancelled: true };
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(err?.message ?? String(err), { provider: described.provider, cause: err });
  }

  const answer = typeof result.text === 'string' && result.text !== '' ? result.text : text;
  const calls = state.final ? [] : Array.isArray(result.toolCalls) ? result.toolCalls.filter((c) => c && typeof c.name === 'string') : [];
  return {
    answer: calls.length === 0 && answer.trim() === '' ? INVESTIGATE_CANNOT_ANSWER : answer,
    pendingCalls: calls,
    turn: turn + 1,
    cancelled: result.cancelled === true || signal?.aborted === true,
    provider: result.provider ?? described.provider,
    model: result.model ?? described.model,
    guardLogId: Number.isInteger(result.guardLogId) ? result.guardLogId : null,
  };
}

/** After a turn: stop when cancelled; answer when there are no calls; ask for the answer at a bound; else run the calls. */
export function afterGenerate(state, config) {
  if (state.cancelled) return 'end';
  if (state.final || (state.pendingCalls ?? []).length === 0) return 'validate';
  return reachedBound(state, investigateContext(config)) ? 'limit' : 'runTools';
}
