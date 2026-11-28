// LOCLLM-002 (epic 43 §4): while "Local LLM only" is on, main's privacy mode
// carries localLlmOnly: true and the title-bar privacy badge says "Local only".
import { describe, it, expect } from 'vitest';
import { LOCAL_ONLY_LABEL, privacyBadge, privacyModeFromState } from '../../../src/renderer/lib/privacyModel.js';
import { providerIndicator } from '../../../src/renderer/lib/providerIndicatorModel.js';

const mode = (m, over = {}) => ({ mode: m, label: '', remote: false, provider: '', model: null, ...over });

describe('privacy badge: Local LLM only (LOCLLM-002)', () => {
  it('says "Local only" while the setting is on', () => {
    expect(LOCAL_ONLY_LABEL).toBe('Local only');
    const on = privacyBadge(mode('local_embedded', { localLlmOnly: true }));
    expect(on.localOnly).toBe(true);
    expect(on.localOnlyLabel).toBe('Local only');
    expect(on.title).toMatch(/Local LLM only/);
    expect(on.remote).toBe(false);
    // The provider label itself is kept.
    expect(on.label).toBe('Local · Embedded');
    expect(privacyBadge(mode('local_ollama', { localLlmOnly: true })).localOnly).toBe(true);
  });

  it('does not say it while the setting is off or main does not report it', () => {
    for (const m of [mode('local_embedded'), mode('local_embedded', { localLlmOnly: false }), mode('local_ollama', { localLlmOnly: 'yes' }), null]) {
      const b = privacyBadge(m);
      expect(b.localOnly).toBe(false);
      expect(b.localOnlyLabel).toBe('');
      expect(b.title).not.toMatch(/Local LLM only/);
    }
  });

  it("keeps main's flag through privacyModeFromState", () => {
    const fromMain = mode('local_ollama', { localLlmOnly: true });
    expect(privacyBadge(privacyModeFromState({ llm: 'local', privacyMode: fromMain })).localOnly).toBe(true);
  });

  it('the title-bar indicator carries it', () => {
    const ind = providerIndicator(mode('local_embedded', { localLlmOnly: true, model: 'qwen' }));
    expect(ind.localOnly).toBe(true);
    expect(ind.localOnlyLabel).toBe('Local only');
    expect(providerIndicator(mode('local_embedded')).localOnly).toBe(false);
  });
});
