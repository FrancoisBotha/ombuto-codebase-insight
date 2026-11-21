// PROMPT-001 (epic 25, FR-159, FR-160): the handlers behind prompts:list,
// prompts:get, prompts:save and prompts:reset.
import { describe, it, expect } from 'vitest';
import { createPromptsHandlers } from '../../../../../src/main/ai/prompts/promptsIpc.js';
import { createPromptOverridesStore } from '../../../../../src/main/ai/prompts/promptOverridesStore.js';
import { defaultPartText } from '../../../../../src/main/ai/prompts/promptRegistry.js';
import { IPC } from '../../../../../src/shared/ipcChannels.js';

function setup(initial = {}) {
  const data = { ...initial };
  const store = { get: (k, d) => (k in data ? data[k] : d), set: (k, v) => (data[k] = structuredClone(v)) };
  const overrides = createPromptOverridesStore({ store, now: () => '2026-11-21T10:00:00.000Z' });
  return { data, handlers: createPromptsHandlers({ overrides }) };
}

describe('prompts IPC (AC6)', () => {
  it('defines the four channels', () => {
    expect(IPC.PROMPTS_LIST).toBe('prompts:list');
    expect(IPC.PROMPTS_GET).toBe('prompts:get');
    expect(IPC.PROMPTS_SAVE).toBe('prompts:save');
    expect(IPC.PROMPTS_RESET).toBe('prompts:reset');
  });

  it('lists every prompt with its flow, screens and customised flag', () => {
    const { handlers } = setup();
    const list = handlers.list();
    const ask = list.find((p) => p.id === 'ask.system');
    expect(ask).toMatchObject({ flow: 'ask', customised: false, defaultChanged: false, viewOnly: false });
    expect(ask.usedBy.length).toBeGreaterThan(0);
    expect(list.find((p) => p.id === 'guard.classifier').viewOnly).toBe(true);
  });

  it('gets the composed preview with placeholder markers and per-part data', () => {
    const { handlers } = setup();
    const p = handlers.get('ask.system');
    expect(p.customised).toBe(false);
    expect(p.messages.map((m) => m.role)).toEqual(['system', 'user']);
    expect(p.messages[1].content).toContain('«numbered snippets»');
    const instructions = p.parts.find((x) => x.key === 'instructions');
    expect(instructions).toMatchObject({ kind: 'editable', customised: false, text: instructions.default });
    const locked = p.parts.find((x) => x.key === 'injection');
    expect(locked.kind).toBe('locked');
    expect(locked.reason).toMatch(/\S/);
    expect(handlers.get('nope')).toBeNull();
  });

  it('saves, marks customised, and resets to the default', () => {
    const { handlers } = setup();
    const saved = handlers.save({ id: 'ask.system', parts: { instructions: 'Answer in at most five bullet points.' } });
    expect(saved.ok).toBe(true);
    expect(saved.prompt.customised).toBe(true);
    expect(saved.prompt.messages[0].content).toContain('five bullet points');
    expect(handlers.list().find((p) => p.id === 'ask.system').customised).toBe(true);
    const reset = handlers.reset('ask.system');
    expect(reset.ok).toBe(true);
    expect(reset.prompt.customised).toBe(false);
    expect(reset.prompt.parts.find((x) => x.key === 'instructions').text).toBe(defaultPartText('ask.system', 'instructions'));
  });

  it('returns { ok: false } for invalid saves', () => {
    const { handlers } = setup();
    expect(handlers.save({ id: 'ask.system', parts: { instructions: '' } })).toMatchObject({ ok: false });
    expect(handlers.save({ id: 'guard.classifier', parts: { role: 'x' } })).toMatchObject({ ok: false });
    expect(handlers.save(null)).toMatchObject({ ok: false });
    expect(handlers.reset('nope')).toMatchObject({ ok: false });
  });

  it('flags defaultChanged when the stored defaultSha256 differs from the current default', () => {
    const { handlers } = setup({
      promptOverrides: { 'ask.system': { instructions: { text: 'Mine.', savedAt: '2026-01-01T00:00:00.000Z', defaultSha256: '0'.repeat(64) } } },
    });
    const p = handlers.get('ask.system');
    expect(p.customised).toBe(true);
    expect(p.defaultChanged).toBe(true);
    expect(p.parts.find((x) => x.key === 'instructions')).toMatchObject({ customised: true, defaultChanged: true, text: 'Mine.' });
    expect(handlers.list().find((x) => x.id === 'ask.system').defaultChanged).toBe(true);
  });
});
