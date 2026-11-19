// INTERNAL MODULE — the remote provider clients (epic 11 GUARD-003).
//
// NFR-019: there is exactly one code path to any remote provider, and it
// always runs the outbound guard. So these clients are NOT exported for the
// Ask graph or anything else: only the guarded send path (GUARD-004) imports
// this module and constructs them. A boundary test
// (tests/unit/main/ai/providers/remote/remoteInternal.test.js) fails if any
// other source file imports from providers/remote/.
//
// All three are thin plain-HTTP (fetch) clients — no vendor SDKs — that
// implement the provider interface in ../provider.js, read the API key from
// the GUARD-002 key store at call time, and read model ids from settings.
import { DIRECT_ACTIVE_PROVIDER } from '../../../settings/providerSettingsStore.js';
import { PROVIDER_IDS } from '../provider.js';
import { createAnthropicClient } from './anthropicClient.js';
import { createOpenAIClient } from './openaiClient.js';
import { createOpenRouterClient } from './openrouterClient.js';

export { createOpenRouterClient, OPENROUTER_CHAT_URL, OPENROUTER_MODELS_URL, listOpenRouterModels, openRouterProviderPreferences } from './openrouterClient.js';
export { createAnthropicClient, ANTHROPIC_MESSAGES_URL, ANTHROPIC_VERSION, DEFAULT_ANTHROPIC_MAX_TOKENS } from './anthropicClient.js';
export { createOpenAIClient, OPENAI_CHAT_URL } from './openaiClient.js';
export { REMOTE_ERROR_CODES } from './remoteClientCore.js';

/**
 * The remote client for the active provider in settings, or null when the
 * active provider is local (embedded or Ollama). The client reads its config
 * from `settings` on every call, so later settings changes take effect.
 *
 * @param {object} deps
 * @param {object} deps.settings   from createProviderSettingsStore
 * @param {{getKey: Function}} deps.keyStore  from createApiKeyStore
 * @param {typeof fetch} [deps.fetch]
 */
export function createRemoteClient({ settings, keyStore, fetch } = {}) {
  if (!settings || typeof settings.getActiveProvider !== 'function') {
    throw new TypeError('createRemoteClient needs the provider settings store');
  }
  const active = settings.getActiveProvider();
  if (active === PROVIDER_IDS.OPENROUTER) {
    return createOpenRouterClient({ keyStore, fetch, getConfig: () => settings.getOpenRouterConfig() });
  }
  if (active === DIRECT_ACTIVE_PROVIDER) {
    const provider = settings.getDirectProvider();
    const getConfig = () => ({ model: settings.getDirectModel(provider) });
    return provider === PROVIDER_IDS.OPENAI
      ? createOpenAIClient({ keyStore, fetch, getConfig })
      : createAnthropicClient({ keyStore, fetch, getConfig });
  }
  return null;
}
