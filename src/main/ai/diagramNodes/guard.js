// Diagram graph node 3: guard. Resolves the active provider for request kind
// 'diagram' through the injected getProvider(requestKind): the local
// provider, or for a remote one the guarded wrapper from
// ../guard/guardedSend.js (providerFor({ db, requestKind: 'diagram' })).
// That wrapper is the existing guard: every request it sends is checked,
// redacted, confirmed or blocked, and written to guard_log with request kind
// 'diagram' (the retry included) before anything leaves the machine. Any
// other remote provider is refused here, before a request is made (FR-120,
// NFR-019).
import { assertProvider } from '../providers/provider.js';
import { isGuardedProvider } from '../guard/guardedSend.js';
import { DIAGRAM_REQUEST_KIND, DiagramError, diagramContext, emitStep } from './context.js';

export async function guardNode(state, config) {
  emitStep(config, 'guard', state);
  const ctx = diagramContext(config);
  const provider = ctx.getProvider(DIAGRAM_REQUEST_KIND);
  if (!provider) throw new DiagramError('No AI provider is available. Choose one in Settings → LLM Provider.', 'provider_unavailable');
  assertProvider(provider);
  const described = provider.describe() ?? {};
  const guarded = isGuardedProvider(provider);
  if (described.remote === true && !guarded) {
    throw new DiagramError('A remote provider can only be used through the outbound guard.', 'guard_required');
  }
  ctx.run.provider = provider;
  return { provider: described.provider, model: described.model, guarded };
}
