// Diagram graph node 4: generate. Sends the prompt through the provider the
// guard node resolved (our own provider interface, not a LangChain model
// wrapper), asking for JSON. Tokens go to the custom stream with their
// attempt. A guarded (remote) provider's result carries the guard_log id of
// the request, which the store node writes as ai_diagram.guard_log_id. A
// cancelled generation ends the graph.
import { ProviderError } from '../providers/provider.js';
import { buildDiagramMessages } from './prompt.js';
import { diagramContext, emit, emitStep } from './context.js';

async function loadIfNeeded(provider, state, config) {
  if (typeof provider.needsLoad !== 'function' || typeof provider.load !== 'function') return;
  if (!provider.needsLoad()) return;
  emitStep(config, 'loadModel', state);
  await provider.load();
}

export async function generateNode(state, config) {
  const { run } = diagramContext(config);
  const provider = run.provider;
  const signal = config?.signal;
  const attempt = state.attempt ?? 1;
  const described = provider.describe() ?? {};
  const messages = Array.isArray(state.messages) && state.messages.length ? state.messages : buildDiagramMessages(state);

  let text = '';
  let result;
  try {
    await loadIfNeeded(provider, state, config);
    if (signal?.aborted) return { cancelled: true, messages };
    if (attempt === 1) emitStep(config, 'generate', state);
    const stream = provider.generate({ messages, stream: true, signal, format: 'json' });
    for await (const token of stream) {
      text += token;
      emit(config, { type: 'token', token, attempt });
    }
    result = (await stream.result) ?? {};
  } catch (err) {
    if (signal?.aborted || err?.name === 'AbortError') return { cancelled: true, messages };
    if (err instanceof ProviderError) throw err;
    throw new ProviderError(err?.message ?? String(err), { provider: described.provider, cause: err });
  }

  return {
    messages,
    reply: typeof result.text === 'string' && result.text !== '' ? result.text : text,
    cancelled: result.cancelled === true || signal?.aborted === true,
    provider: result.provider ?? described.provider,
    model: result.model ?? described.model,
    guardLogId: Number.isInteger(result.guardLogId) ? result.guardLogId : null,
  };
}
