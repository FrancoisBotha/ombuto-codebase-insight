// Narrative graph node 2: guard. Resolves the active provider for request
// kind 'summary' through the injected getProvider(requestKind): the local
// provider, or for a remote one the guarded wrapper from ../guard/guardedSend.js
// (providerFor({ db, requestKind: 'summary' })). That wrapper checks every
// request (the retry included), redacts, confirms or blocks it, and writes its
// guard_log row before anything leaves the machine (FR-154). Any other remote
// provider is refused here, before a request is made (NFR-019). Local
// providers are not logged.
import { assertProvider } from '../providers/provider.js';
import { isGuardedProvider } from '../guard/guardedSend.js';
import { NARRATIVE_REQUEST_KIND, NarrativeError, emitStep, narrativeContext } from './context.js';

export const NO_PROVIDER_MESSAGE = 'No AI provider is set up. Choose one in Settings → LLM Provider to add an AI narrative.';

export async function guardNode(state, config) {
  emitStep(config, 'guard', state);
  const ctx = narrativeContext(config);
  const provider = ctx.getProvider(NARRATIVE_REQUEST_KIND);
  if (!provider) throw new NarrativeError(NO_PROVIDER_MESSAGE, 'no-provider');
  assertProvider(provider);
  const described = provider.describe() ?? {};
  const guarded = isGuardedProvider(provider);
  if (described.remote === true && !guarded) {
    throw new NarrativeError('A remote provider can only be used through the outbound guard.', 'guard_required');
  }
  ctx.run.provider = provider;
  return { provider: described.provider, model: described.model, guarded };
}
