// Help graph node 4: generate. Sends the prompt through the provider the guard
// node resolved (our own provider interface, not a LangChain model wrapper).
// Tokens go to the custom stream with their attempt, so the answer streams to
// the help panel. The signal is passed to the provider, so Cancel stops the
// generation; a cancelled generation ends the graph. A guarded (remote)
// provider's result carries the guard_log id of the request.
import { ProviderError } from '../providers/provider.js';
import { emit, emitStep, helpContext } from './context.js';
import { ANSWER_RESERVE_TOKENS } from '../snippetBudget.js';

async function loadIfNeeded(provider, state, config) {
  if (typeof provider.needsLoad !== 'function' || typeof provider.load !== 'function') return;
  if (!provider.needsLoad()) return;
  emitStep(config, 'loadModel', state);
  await provider.load();
}

export async function generateNode(state, config) {
  const { run } = helpContext(config);
  const provider = run.provider;
  const signal = config?.signal;
  const attempt = state.attempt ?? 1;
  const described = provider.describe() ?? {};

  let text = '';
  let result;
  try {
    await loadIfNeeded(provider, state, config);
    if (signal?.aborted) return { cancelled: true };
    if (attempt === 1) emitStep(config, 'generate', state);
    const stream = provider.generate({ messages: state.messages, stream: true, signal, maxTokens: ANSWER_RESERVE_TOKENS });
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
    reply: typeof result.text === 'string' && result.text !== '' ? result.text : text,
    cancelled: result.cancelled === true || signal?.aborted === true,
    provider: result.provider ?? described.provider,
    model: result.model ?? described.model,
    guardLogId: Number.isInteger(result.guardLogId) ? result.guardLogId : null,
  };
}
