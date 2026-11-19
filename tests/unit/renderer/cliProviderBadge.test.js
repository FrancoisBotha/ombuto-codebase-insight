// LCLI-005: the renderer follows an activated CLI provider. Main's active
// provider 'cli:<name>' maps to the Local CLI Settings tab (and back, so the
// existing "Use This Provider" flow can select it), and the 'local_cli'
// privacy mode gives the badge main's "Local CLI · <name>" label, marked
// remote because the CLI sends prompts to its own provider.
import { describe, it, expect } from 'vitest';
import { tabForActiveProvider, activeProviderForTab } from '../../../src/renderer/lib/remoteAiModel.js';
import { privacyBadge, privacyModeFromState, PRIVACY_MODES } from '../../../src/renderer/lib/privacyModel.js';

describe('CLI providers in the Settings tab mapping', () => {
  it('maps a CLI active provider to the Local CLI tab', () => {
    expect(tabForActiveProvider('cli:claude')).toBe('cli');
    expect(tabForActiveProvider('cli:gemini')).toBe('cli');
  });

  it('maps the Local CLI tab and a CLI id to its provider id', () => {
    expect(activeProviderForTab('cli', 'claude')).toBe('cli:claude');
    expect(activeProviderForTab('cli', 'cli:codex')).toBe('cli:codex');
    expect(activeProviderForTab('cli', 'cursor')).toBeNull();
    expect(activeProviderForTab('cli')).toBeNull();
  });
});

describe('the local_cli privacy mode badge', () => {
  const mode = { mode: 'local_cli', label: 'Local CLI · Codex', remote: true, provider: 'cli:codex', model: 'Codex', bypass: false };

  it('is a known mode with main’s label, shown as remote', () => {
    expect(PRIVACY_MODES.LOCAL_CLI).toBe('local_cli');
    const badge = privacyBadge(mode);
    expect(badge).toMatchObject({ mode: 'local_cli', label: 'Local CLI · Codex', remote: true });
  });

  it('falls back to a generic label without one, and is preferred from main', () => {
    expect(privacyBadge({ mode: 'local_cli' }).label).toBe('Local CLI');
    expect(privacyModeFromState({ llm: 'local', localProvider: 'embedded', privacyMode: mode }).mode).toBe('local_cli');
  });
});
