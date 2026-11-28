// Help graph node 3: guard. Resolves the active provider for request kind
// 'help' through the injected getProvider(requestKind): the local provider, or
// for a remote one the guarded wrapper from ../guard/guardedSend.js
// (providerFor({ db, requestKind: 'help' })). That wrapper checks every request
// (the screen context included), redacts, confirms or blocks it, and writes its
// guard_log row with request kind 'help' (the retry included) before anything
// leaves the machine (FR-147). Any other remote provider is refused here,
// before a request is made (NFR-019). Local providers are not logged.
import { assertProvider } from '../providers/provider.js';
import { isGuardedProvider } from '../guard/guardedSend.js';
import { HELP_REQUEST_KIND, HelpError, emitStep, helpContext } from './context.js';
import { helpPromptBudget, buildBudgetedHelpMessages } from './budget.js';

export async function guardNode(state, config) {
  emitStep(config, 'guard', state);
  const ctx = helpContext(config);
  const provider = ctx.getProvider(HELP_REQUEST_KIND);
  if (!provider) throw new HelpError('No AI provider is set up. Choose one in Settings → LLM Provider.', 'no-provider');
  assertProvider(provider);
  const described = provider.describe() ?? {};
  const guarded = isGuardedProvider(provider);
  if (described.remote === true && !guarded) {
    throw new HelpError('A remote provider can only be used through the outbound guard.', 'guard_required');
  }
  ctx.run.provider = provider;
  if (provider.needsLoad?.()) emitStep(config, 'loadModel', state);
  const tokenBudget = await helpPromptBudget(provider);
  const { messages, glossary, assumptions, helpText } = buildBudgetedHelpMessages(state, tokenBudget);
  return { provider: described.provider, model: described.model, guarded, messages, glossary, assumptions, helpText, tokenBudget };
}
