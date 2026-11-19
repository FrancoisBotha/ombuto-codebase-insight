// @vitest-environment happy-dom
// LCLI-007 (epic 13 FR-086): a request blocked with guard_failed_closed (the
// local-LLM guard check is on but the local model is unavailable) shows its
// reason — in Ask and in the explain / summary AI blocks that share the error
// display — rather than a generic error.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AskView from '../../../src/renderer/views/AskView.vue';
import { askErrorKind, errorMessage, guardBlockCopy } from '../../../src/renderer/lib/askModel.js';
import { explainFailureMessage } from '../../../src/renderer/lib/explainModel.js';
import { aiErrorView } from '../../../src/renderer/lib/aiExplanationModel.js';

const REASON = 'The local guard model is not downloaded. Download it in Settings → LLM Provider, or turn off the Local-LLM check.';
const FAILED_CLOSED = { code: 'guard_failed_closed', message: REASON, provider: 'cli:claude' };

describe('failed-closed copy (LCLI-007)', () => {
  it('Ask keeps the reason and gives failed-closed its own title', () => {
    const m = errorMessage(FAILED_CLOSED, 'q');
    expect(askErrorKind(FAILED_CLOSED)).toBe('blocked');
    expect(m.code).toBe('guard_failed_closed');
    expect(m.message).toBe(REASON);
    const copy = guardBlockCopy('guard_failed_closed');
    expect(copy.title).toMatch(/guard check/i);
    expect(copy.title).not.toMatch(/^Blocked by the outbound guard/);
    expect(copy.hint).toMatch(/nothing was sent/i);
    expect(guardBlockCopy('guard_blocked').title).toMatch(/Blocked by the outbound guard/);
  });

  it('Explain This Hotspot shows the reason', () => {
    const text = explainFailureMessage(FAILED_CLOSED);
    expect(text).toContain(REASON);
    expect(text).toMatch(/nothing was sent/i);
    expect(explainFailureMessage({ code: 'guard_failed_closed' })).toMatch(/could not check/i);
  });

  it('the AI explanation / summary block shows the reason under a failed-closed title', () => {
    const v = aiErrorView({ ok: false, ...FAILED_CLOSED });
    expect(v.kind).toBe('blocked');
    expect(v.message).toBe(REASON);
    expect(v.title).toMatch(/guard check/i);
    expect(aiErrorView({ ok: false, code: 'guard_blocked', message: 'x' }).title).toBe('Blocked by the outbound guard');
  });
});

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
      settings: vi.fn(async () => ({ activeProvider: 'cli:claude', badge: 'Local CLI · Claude Code', ollama: { endpoint: '', model: '' }, cpuOnly: false })),
    },
    files: { content: vi.fn(async () => null) },
  };
  window.insight = b;
  return b;
}

describe('Ask: failed closed (LCLI-007)', () => {
  let pinia;
  let wrapper;
  const q = (sel) => wrapper.find(`[data-test="${sel}"]`);
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
  });

  it('shows the failed-closed reason, not a generic error', async () => {
    const b = makeBridge();
    wrapper = mount(AskView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } } });
    await flushPromises();
    await q('ask-input').setValue('Where is the payroll export?');
    await q('ask-send').trigger('click');
    await flushPromises();
    b.emit({ requestId: 'r1', type: 'error', error: FAILED_CLOSED });
    await flushPromises();
    const err = q('ask-error');
    expect(err.attributes('data-kind')).toBe('blocked');
    expect(err.attributes('data-code')).toBe('guard_failed_closed');
    expect(q('ask-blocked-title').text()).toMatch(/guard check/i);
    expect(q('ask-blocked-reason').text()).toBe(REASON);
    expect(err.text()).toMatch(/nothing was sent/i);
    expect(err.text()).not.toMatch(/couldn’t be written/);
  });
});
