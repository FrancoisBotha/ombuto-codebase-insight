// @vitest-environment happy-dom
// GUARD-007 (epic 11 FR-072): a request the outbound guard blocks shows the
// block reason in the Ask screen instead of an answer.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AskView from '../../../src/renderer/views/AskView.vue';
import { askErrorKind } from '../../../src/renderer/lib/askModel.js';

function makeBridge() {
  let listeners = [];
  const b = {
    emit: (ev) => listeners.forEach((l) => l(ev)),
    ask: {
      start: vi.fn(async () => ({ ok: true, requestId: 'r1' })),
      cancel: vi.fn(async () => true),
      history: vi.fn(async () => []),
      onEvent: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
    models: {
      list: vi.fn(async () => ({ modelsDir: 'C:/m', totalMemBytes: 1, activeModelId: null, models: [] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: {
      settings: vi.fn(async () => ({ activeProvider: 'openrouter', badge: 'OpenRouter', ollama: { endpoint: '', model: '' }, cpuOnly: false, openRouter: { model: 'a/b' } })),
    },
    files: { content: vi.fn(async () => null) },
  };
  window.insight = b;
  return b;
}

let pinia;
let wrapper;
const q = (sel) => wrapper.find(`[data-test="${sel}"]`);

describe('Ask: blocked by the outbound guard (GUARD-007)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('classifies guard_blocked and guard_failed_closed', () => {
    expect(askErrorKind({ code: 'guard_blocked', message: 'x' })).toBe('blocked');
    expect(askErrorKind({ code: 'guard_failed_closed', message: 'x' })).toBe('blocked');
  });

  it('shows the block reason instead of an answer', async () => {
    const b = makeBridge();
    wrapper = mount(AskView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } } });
    await flushPromises();
    await q('ask-input').setValue('Where is the payroll export?');
    await q('ask-send').trigger('click');
    await flushPromises();
    b.emit({ requestId: 'r1', type: 'error', error: { code: 'guard_blocked', message: 'Deny-listed term found: "Project X".', provider: 'openrouter' } });
    await flushPromises();
    const err = q('ask-error');
    expect(err.exists()).toBe(true);
    expect(err.attributes('data-kind')).toBe('blocked');
    expect(q('ask-blocked-reason').text()).toBe('Deny-listed term found: "Project X".');
    expect(err.text()).toMatch(/Blocked by the outbound guard/i);
    expect(err.text()).toMatch(/nothing was sent/i);
    expect(wrapper.find('[data-test="ask-answer"]').exists()).toBe(false);
  });
});
