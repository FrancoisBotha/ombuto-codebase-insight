// PROMPT-001 (epic 25, FR-160): prompt overrides live in electron-store under
// promptOverrides, one { text, savedAt, defaultSha256 } per prompt and part.
// Main validates every save.
import { describe, it, expect } from 'vitest';
import { createPromptOverridesStore, PROMPT_OVERRIDES_KEY } from '../../../../../src/main/ai/prompts/promptOverridesStore.js';
import { defaultPartText, sha256 } from '../../../../../src/main/ai/prompts/promptRegistry.js';

function memoryStore(initial = {}) {
  const data = { ...initial };
  return {
    data,
    get: (k, d) => (k in data ? data[k] : d),
    set: (k, v) => {
      data[k] = structuredClone(v);
    },
  };
}

const NOW = '2026-11-21T10:00:00.000Z';
const make = (initial) => {
  const store = memoryStore(initial);
  return { store, overrides: createPromptOverridesStore({ store, now: () => NOW }) };
};

describe('promptOverridesStore (AC5)', () => {
  it('stores { text, savedAt, defaultSha256 } per prompt and part under promptOverrides', () => {
    const { store, overrides } = make();
    expect(PROMPT_OVERRIDES_KEY).toBe('promptOverrides');
    overrides.save('ask.system', { instructions: 'Answer in at most five bullet points.' });
    expect(store.data.promptOverrides).toEqual({
      'ask.system': {
        instructions: {
          text: 'Answer in at most five bullet points.',
          savedAt: NOW,
          defaultSha256: sha256(defaultPartText('ask.system', 'instructions')),
        },
      },
    });
    expect(overrides.getAll()['ask.system'].instructions.text).toBe('Answer in at most five bullet points.');
  });

  it('rejects empty text', () => {
    const { store, overrides } = make();
    expect(() => overrides.save('ask.system', { instructions: '   ' })).toThrow(/empty/i);
    expect(() => overrides.save('ask.system', { instructions: 42 })).toThrow();
    expect(store.data.promptOverrides).toBeUndefined();
  });

  it('rejects text over 20,000 characters', () => {
    const { overrides } = make();
    expect(() => overrides.save('ask.system', { instructions: 'x'.repeat(20_001) })).toThrow(/20,000/);
    expect(() => overrides.save('ask.system', { instructions: 'x'.repeat(20_000) })).not.toThrow();
    expect(overrides.getAll()['ask.system'].instructions.text).toHaveLength(20_000);
  });

  it('rejects unknown ids, unknown parts and parts that are not editable', () => {
    const { overrides } = make();
    expect(() => overrides.save('nope', { a: 'b' })).toThrow(/unknown prompt/i);
    expect(() => overrides.save('ask.system', { nope: 'b' })).toThrow(/unknown part/i);
    expect(() => overrides.save('ask.system', { injection: 'b' })).toThrow(/not editable/i);
    expect(() => overrides.save('ask.system', { question: 'b' })).toThrow(/not editable/i);
    expect(() => overrides.save('guard.classifier', { role: 'b' })).toThrow(/not editable/i);
    expect(() => overrides.save('ask.system', {})).toThrow();
  });

  it('validates every part before storing any (all or nothing)', () => {
    const { overrides } = make();
    expect(() => overrides.save('ask.system', { instructions: 'ok', injection: 'no' })).toThrow();
    expect(overrides.getAll()).toEqual({});
  });

  it('drops an override equal to the default, and resets one prompt or one part', () => {
    const { overrides } = make();
    overrides.save('ask.system', { role: 'You answer briefly.', instructions: 'Be brief.' });
    overrides.save('help.system', { style: 'Short.' });
    overrides.save('ask.system', { role: defaultPartText('ask.system', 'role') });
    expect(Object.keys(overrides.get('ask.system'))).toEqual(['instructions']);
    overrides.reset('ask.system', 'instructions');
    expect(overrides.get('ask.system')).toEqual({});
    overrides.reset('help.system');
    expect(overrides.getAll()).toEqual({});
    expect(() => overrides.reset('nope')).toThrow(/unknown prompt/i);
  });

  it('ignores corrupt or stale stored entries when reading', () => {
    const { overrides } = make({
      promptOverrides: {
        'ask.system': { instructions: { text: 'Kept.', savedAt: NOW, defaultSha256: 'x' }, injection: { text: 'Dropped.' }, gone: { text: 'x' } },
        'no.such': { a: { text: 'x' } },
        'help.system': 'garbage',
      },
    });
    expect(overrides.getAll()).toEqual({ 'ask.system': { instructions: { text: 'Kept.', savedAt: NOW, defaultSha256: 'x' } } });
  });
});
