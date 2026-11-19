// @vitest-environment happy-dom
// GUARD-008 (epic 11 FR-074): each remote answer in Ask shows a "What was
// sent" link that opens its guard_log entry in Settings; local answers show
// no link. Covers stored answers (history carries guardLogId) and a fresh
// answer (the id is looked up through guard.logIdForAnswer). Bridge stubbed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AskView from '../../../src/renderer/views/AskView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const M3B = { id: 'qwen2.5-coder-3b-instruct-q4_k_m', name: 'Qwen2.5-Coder 3B Instruct (Q4_K_M)', sizeBytes: 2104932800, default: true, state: 'ready', active: true };

function makeBridge({ history = [], logIds = {} } = {}) {
  let listeners = [];
  const b = {
    emit: (ev) => listeners.forEach((l) => l(ev)),
    ask: {
      start: vi.fn(async () => ({ ok: true, requestId: 'r1' })),
      cancel: vi.fn(async () => true),
      history: vi.fn(async () => history),
      onEvent: vi.fn((cb) => { listeners.push(cb); return () => { listeners = listeners.filter((l) => l !== cb); }; }),
    },
    models: {
      list: vi.fn(async () => ({ activeModelId: M3B.id, models: [M3B] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: { settings: vi.fn(async () => ({ activeProvider: 'embedded', ollama: {} })) },
    files: { content: vi.fn(async (p) => ({ path: p, language: 'javascript', content: 'x\n' })) },
    guard: { logIdForAnswer: vi.fn(async (answerId) => logIds[answerId] ?? null) },
  };
  window.insight = b;
  return b;
}

const stored = (over) => ({
  id: 1, commitSha: 'a'.repeat(40), question: 'Q?', answerMd: 'A.', provider: 'embedded', model: 'm',
  createdAt: 1, guardLogId: null, citations: [], ...over,
});

let pinia;
let wrapper;

async function mountAsk() {
  wrapper = mount(AskView, {
    global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } },
  });
  await flushPromises();
  return wrapper;
}

const links = () => wrapper.findAll('[data-test="ask-what-was-sent"]');

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
});

describe('Ask → What was sent link (GUARD-008)', () => {
  it('shows the link on stored remote answers only', async () => {
    makeBridge({
      history: [
        stored({ id: 2, provider: 'openrouter', model: 'openai/gpt-5', guardLogId: 41 }),
        stored({ id: 1, provider: 'embedded', guardLogId: null }),
      ],
    });
    await mountAsk();
    expect(wrapper.findAll('[data-test="ask-answer"]')).toHaveLength(2);
    expect(links()).toHaveLength(1);
    const answers = wrapper.findAll('[data-test="ask-answer"]');
    expect(answers[0].find('[data-test="ask-what-was-sent"]').exists()).toBe(false);
    expect(answers[1].find('[data-test="ask-what-was-sent"]').exists()).toBe(true);
  });

  it('opens Settings on the answer’s guard_log entry', async () => {
    makeBridge({ history: [stored({ id: 2, provider: 'anthropic', guardLogId: 41 })] });
    await mountAsk();
    await links()[0].trigger('click');
    const S = useInsightStore().state;
    expect(S.screen).toBe('settings');
    expect(S.guardLogSel).toBe(41);
  });

  it('looks up the log entry for a fresh remote answer; a fresh local answer gets no link', async () => {
    const b = makeBridge({ logIds: { 9: 55 } });
    await mountAsk();
    await wrapper.find('[data-test="ask-input"]').setValue('Where?');
    await wrapper.find('[data-test="ask-send"]').trigger('click');
    await flushPromises();
    b.emit({ requestId: 'r1', type: 'done', result: { answerId: 9, answer: 'Here.', citations: [], provider: 'openrouter', model: 'x' } });
    await flushPromises();
    expect(b.guard.logIdForAnswer).toHaveBeenCalledWith(9);
    expect(links()).toHaveLength(1);

    b.ask.start.mockResolvedValueOnce({ ok: true, requestId: 'r2' });
    await wrapper.find('[data-test="ask-input"]').setValue('And local?');
    await wrapper.find('[data-test="ask-send"]').trigger('click');
    await flushPromises();
    b.emit({ requestId: 'r2', type: 'done', result: { answerId: 10, answer: 'Local.', citations: [], provider: 'embedded', model: 'm' } });
    await flushPromises();
    expect(wrapper.findAll('[data-test="ask-answer"]')).toHaveLength(2);
    expect(links()).toHaveLength(1);
  });
});
