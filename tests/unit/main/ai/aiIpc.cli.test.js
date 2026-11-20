// LCLI-005: activating a local CLI provider uses the existing provider flow
// (PROVIDER_SETTINGS_SET { activeProvider }) and updates the active provider
// badge and the privacy mode ("Local CLI · <name>", FR-075 / epic 13 §3).
// Without the guarded send path a CLI stays unselectable.
import { describe, it, expect, vi } from 'vitest';
import { createAiHandlers } from '../../../../src/main/ai/aiIpc.js';
import { createGuardedSend } from '../../../../src/main/ai/guard/guardedSend.js';
import { remoteSetup } from './guard/guardedSendHarness.js';

function setup({ guarded = true, notifyPrivacyMode } = {}) {
  const env = remoteSetup({ provider: 'openrouter' });
  const guardedSend = guarded ? createGuardedSend({ ...env, cli: { spawn: vi.fn(), platform: 'linux' } }) : null;
  const modelStore = { registry: { models: [] }, listModels: () => [], getActiveModelId: () => 'qwen-3b', getState: () => 'ready', setActiveModelId: (id) => id };
  const embedded = { describe: () => ({ provider: 'embedded', model: 'qwen-3b', badge: 'Local · Embedded' }), generate: vi.fn(), status: async () => null };
  const ollama = { describe: () => ({ provider: 'ollama', model: '', badge: 'Local · Ollama' }), generate: vi.fn(), test: vi.fn() };
  const handlers = createAiHandlers({
    modelStore,
    modelsDir: 'C:\\models',
    providerSettings: env.providerSettings,
    providers: { embedded, ollama },
    guardedSend,
    keyStore: env.keyStore,
    ...(notifyPrivacyMode ? { notifyPrivacyMode } : {}),
    totalMemBytes: 8 * 1024 ** 3,
    currentRepo: () => null,
    openAskDb: () => null,
    readHistory: () => [],
  });
  return { env, handlers };
}

describe('activating a local CLI provider (LCLI-005)', () => {
  it.each([
    ['cli:claude', 'Local CLI · Claude Code', 'Claude Code'],
    ['cli:codex', 'Local CLI · Codex', 'Codex'],
    ['cli:gemini', 'Local CLI · Gemini CLI', 'Gemini CLI'],
  ])('PROVIDER_SETTINGS_SET { activeProvider: %s } activates it and badges it %s', (id, badge, name) => {
    const { handlers, env } = setup();
    const r = handlers.setProviderSettings({ activeProvider: id });
    expect(r).toMatchObject({ ok: true, settings: { activeProvider: id, badge } });
    expect(env.providerSettings.getActiveProvider()).toBe(id);
    expect(handlers.getProviderSettings()).toMatchObject({ activeProvider: id, badge });
    expect(handlers.privacyMode()).toEqual({ mode: 'local_cli', label: badge, remote: true, provider: id, model: name, bypass: false, readiness: 'ready' });
  });

  it('reports the bypass state in the privacy mode while a CLI is active', () => {
    const { handlers, env } = setup();
    handlers.setProviderSettings({ activeProvider: 'cli:claude' });
    env.providerSettings.setCliBypassGuard(true);
    expect(handlers.privacyMode()).toMatchObject({ mode: 'local_cli', bypass: true });
  });

  it('notifies the privacy mode change so the title-bar badge follows', () => {
    const notifyPrivacyMode = vi.fn();
    const { handlers } = setup({ notifyPrivacyMode });
    handlers.setProviderSettings({ activeProvider: 'cli:codex' });
    expect(notifyPrivacyMode).toHaveBeenCalledTimes(1);
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ mode: 'local_cli', label: 'Local CLI · Codex', provider: 'cli:codex' }));
    handlers.setProviderSettings({ activeProvider: 'cli:gemini' });
    expect(notifyPrivacyMode).toHaveBeenLastCalledWith(expect.objectContaining({ label: 'Local CLI · Gemini CLI' }));
  });

  it('refuses an unknown CLI id, and every CLI without the guarded send path', () => {
    const { handlers } = setup();
    expect(handlers.setProviderSettings({ activeProvider: 'cli:cursor' })).toMatchObject({ ok: false, code: 'bad_request' });
    const unguarded = setup({ guarded: false }).handlers;
    expect(unguarded.setProviderSettings({ activeProvider: 'cli:claude' })).toMatchObject({ ok: false, code: 'bad_request' });
  });
});
