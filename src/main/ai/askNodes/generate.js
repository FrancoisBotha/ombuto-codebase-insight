// Ask graph node 3: generate. Streams the answer through the active provider
// (our own provider interface, not a LangChain model wrapper). Each token is
// written to the custom stream with the attempt it belongs to, so the Ask
// screen can restart the answer when the retry node runs. The run's
// AbortSignal goes to the provider; a cancelled generation ends the graph. A
// remote (guarded) provider's result carries its request's guard_log id,
// which the store node writes as ai_answer.guard_log_id. When the model is
// not resident yet, the load runs first as its own 'loading' step, so the
// one-off load time isn't shown as 'Writing answer' (ASK-012, NFR-028).
import { ProviderError } from '../providers/provider.js';
import { askContext, emit, emitStep } from './context.js';

/**
 * Loads the model first, as its own 'loading' step, when the provider says
 * it isn't resident (the Embedded provider's needsLoad/load). Providers
 * without a load phase (Ollama, remote) skip it. ASK-012, NFR-028.
 */
async function loadIfNeeded(provider, state, config) {
  if (typeof provider.needsLoad !== 'function' || typeof provider.load !== 'function') return;
  if (!provider.needsLoad()) return;
  emitStep(config, 'loadModel', state);
  await provider.load();
}

export async function generateNode(state, config) {
  const { provider } = askContext(config);
  const signal = config?.signal;
  const attempt = state.attempt ?? 1;
  const described = provider.describe() ?? {};

  let text = '';
  let result;
  try {
    await loadIfNeeded(provider, state, config);
    if (signal?.aborted) return { cancelled: true };
    emitStep(config, 'generate', state);
    const stream = provider.generate({ messages: state.messages, stream: true, signal });
    for await (const token of stream) {
      text += token;
      emit(config, { type: 'token', token, attempt });
    }
    result = (await stream.result) ?? {};
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') return { cancelled: true };
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(err?.message ?? String(err), { provider: described.provider, cause: err });
  }

  return {
    answer: typeof result.text === 'string' && result.text !== '' ? result.text : text,
    cancelled: result.cancelled === true || signal?.aborted === true,
    provider: result.provider ?? described.provider,
    model: result.model ?? described.model,
    guardLogId: Number.isInteger(result.guardLogId) ? result.guardLogId : null,
  };
}
