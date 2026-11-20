// @vitest-environment happy-dom
// HELP-009 (epic 21 FR-146): the help panel's "Ask about this screen" tab. A
// chat input; answers stream (rendered with AskMarkdown) and can be cancelled;
// history is per screen for the session; answers show their source chips
// ("this screen's help", "glossary: <metric>", "screen data") and an eyebrow
// with provider and model like the title-bar badge; remote answers link to
// their "What was sent" entry; code questions hand off to Ask the Codebase
// ("Ask the Codebase instead", question prefilled); with no provider the tab
// explains that and links to Settings → LLM Provider while About still works;
// starter questions come from the screen's help file "Common questions".
// The preload bridge is stubbed (help.ask / help.cancel / help.onEvent and the
// privacy mode).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import HelpPanel from '../../../src/renderer/components/help/HelpPanel.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useHelpStore } from '../../../src/renderer/stores/helpStore.js';
import { screenHelp } from '../../../src/renderer/lib/helpPanelModel.js';

const EMBEDDED = { mode: 'local_embedded', label: 'Local · Embedded', remote: false, provider: 'embedded', model: 'Qwen2.5-Coder 3B', readiness: 'ready' };
const OPENROUTER = { mode: 'openrouter', label: 'OpenRouter', remote: true, provider: null, model: 'anthropic/claude-sonnet', readiness: 'ready' };
const NONE = { mode: 'local_embedded', label: 'Local · Embedded', remote: false, provider: 'embedded', model: null, readiness: 'not_configured' };

let pinia;
let wrapper;
let b;
let seq;

function makeBridge({ privacy = EMBEDDED, askReply } = {}) {
  let listeners = [];
  seq = 0;
  b = {
    emit: (ev) => listeners.forEach((l) => l(ev)),
    providers: {
      privacyMode: vi.fn(async () => privacy),
      onPrivacyMode: vi.fn(() => () => {}),
    },
    help: {
      ask: vi.fn(async (req) => (askReply ? askReply(req) : { ok: true, requestId: `h${++seq}`, screen: req.screen })),
      cancel: vi.fn(async () => true),
      onEvent: vi.fn((cb) => {
        listeners.push(cb);
        return () => (listeners = listeners.filter((l) => l !== cb));
      }),
    },
  };
  window.insight = b;
  return b;
}

async function mountChat(screen = 'hotspots') {
  const store = useInsightStore();
  store.go(screen);
  const help = useHelpStore();
  help.setTab('ask');
  wrapper = mount(HelpPanel, { attachTo: document.body, global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises();
  return wrapper;
}

async function ask(question) {
  await wrapper.find('[data-help-chat-input]').setValue(question);
  await wrapper.find('[data-help-chat-form]').trigger('submit');
  await flushPromises();
}

const done = (requestId, screen, over = {}) => ({
  requestId,
  screen,
  type: 'done',
  result: {
    status: 'done',
    answer: 'It has the **highest churn** and complexity.',
    sources: ['help', 'glossary:churn', 'screen data'],
    sourceLabels: ["this screen's help", 'glossary: Churn', 'screen data'],
    answered: true,
    unverified: false,
    provider: 'embedded',
    model: 'qwen2.5-coder-3b-instruct-q4_k_m',
    guarded: false,
    guardLogId: null,
    attempts: 1,
    ...over,
  },
});

describe('Help chat — Ask about this screen (HELP-009)', () => {
  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
  });
  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    delete window.insight;
    vi.restoreAllMocks();
  });

  it('streams an answer into AskMarkdown, sending the screen and a plain descriptor', async () => {
    makeBridge();
    await mountChat('hotspots');
    await ask('why is the top file first?');
    expect(b.help.ask).toHaveBeenCalledTimes(1);
    const req = b.help.ask.mock.calls[0][0];
    expect(req.screen).toBe('hotspots');
    expect(req.question).toBe('why is the top file first?');
    expect(req.descriptor && typeof req.descriptor).toBe('object');
    expect(wrapper.find('[data-help-chat-question]').text()).toContain('why is the top file first?');

    b.emit({ requestId: 'h1', screen: 'hotspots', type: 'node', node: 'loadHelp', step: 'reading_help', attempt: 1 });
    await nextTick();
    expect(wrapper.find('[data-help-chat-step]').exists()).toBe(true);
    b.emit({ requestId: 'h1', screen: 'hotspots', type: 'token', token: 'It has the ', attempt: 1 });
    b.emit({ requestId: 'h1', screen: 'hotspots', type: 'token', token: '**highest churn**', attempt: 1 });
    await nextTick();
    const answer = wrapper.find('[data-help-chat-answer]');
    expect(answer.attributes('data-status')).toBe('streaming');
    expect(answer.find('.ask-md').exists()).toBe(true);
    expect(answer.find('.ask-md').text()).toContain('It has the highest churn');
    // Tokens for another request are ignored.
    b.emit({ requestId: 'other', screen: 'hotspots', type: 'token', token: 'NOPE', attempt: 1 });
    await nextTick();
    expect(answer.text()).not.toContain('NOPE');

    b.emit(done('h1', 'hotspots'));
    await nextTick();
    expect(answer.attributes('data-status')).toBe('done');
    expect(answer.find('.ask-md').text()).toContain('It has the highest churn and complexity.');
    expect(wrapper.find('[data-help-chat-cancel]').exists()).toBe(false);
  });

  it('a retry restarts the streamed text', async () => {
    makeBridge();
    await mountChat('hotspots');
    await ask('what is churn?');
    b.emit({ requestId: 'h1', screen: 'hotspots', type: 'token', token: 'uncited', attempt: 1 });
    b.emit({ requestId: 'h1', screen: 'hotspots', type: 'retry', attempt: 2, reason: 'no marker' });
    b.emit({ requestId: 'h1', screen: 'hotspots', type: 'token', token: 'cited', attempt: 2 });
    await nextTick();
    expect(wrapper.find('[data-help-chat-answer] .ask-md').text()).toBe('cited');
  });

  it('Cancel stops the running answer', async () => {
    makeBridge();
    await mountChat('hotspots');
    await ask('why is the top file first?');
    const cancel = wrapper.find('[data-help-chat-cancel]');
    expect(cancel.exists()).toBe(true);
    expect(wrapper.find('[data-help-chat-send]').exists()).toBe(false);
    await cancel.trigger('click');
    await flushPromises();
    expect(b.help.cancel).toHaveBeenCalledWith('h1');
    b.emit({ requestId: 'h1', screen: 'hotspots', type: 'cancelled' });
    await nextTick();
    expect(wrapper.find('[data-help-chat-answer]').attributes('data-status')).toBe('cancelled');
    expect(wrapper.find('[data-help-chat-stopped]').exists()).toBe(true);
    expect(wrapper.find('[data-help-chat-cancel]').exists()).toBe(false);
  });

  it('shows source chips for the answer: this screen\'s help, glossary: <metric>, screen data', async () => {
    makeBridge();
    await mountChat('hotspots');
    await ask('why is the top file first?');
    b.emit(done('h1', 'hotspots'));
    await nextTick();
    const chips = wrapper.findAll('[data-help-chat-source]');
    expect(chips.map((c) => c.text())).toEqual(["this screen's help", 'glossary: Churn', 'screen data']);
    expect(chips.map((c) => c.attributes('data-source'))).toEqual(['help', 'glossary:churn', 'screen data']);
    // A glossary chip opens About at that metric.
    await chips[1].trigger('click');
    const help = useHelpStore();
    expect(help.tab).toBe('about');
    expect(help.focus?.id).toBe('churn');
  });

  it('the eyebrow shows provider and model like the title-bar badge; local answers have no What was sent link', async () => {
    makeBridge({ privacy: EMBEDDED });
    await mountChat('hotspots');
    await ask('why is the top file first?');
    b.emit(done('h1', 'hotspots'));
    await nextTick();
    expect(wrapper.find('[data-help-chat-eyebrow]').text()).toContain('Local · Embedded · Qwen2.5-Coder 3B');
    expect(wrapper.find('[data-help-chat-sent]').exists()).toBe(false);
  });

  it('a remote answer links to its What was sent entry', async () => {
    makeBridge({ privacy: OPENROUTER });
    await mountChat('hotspots');
    await ask('why is the top file first?');
    b.emit(done('h1', 'hotspots', { provider: 'openrouter', model: 'anthropic/claude-sonnet', guarded: true, guardLogId: 42 }));
    await nextTick();
    expect(wrapper.find('[data-help-chat-eyebrow]').text()).toContain('OpenRouter · anthropic/claude-sonnet');
    const sent = wrapper.find('[data-help-chat-sent]');
    expect(sent.exists()).toBe(true);
    await sent.trigger('click');
    const store = useInsightStore();
    expect(store.scr).toBe('settings');
    expect(store.state.guardLogSel).toBe(42);
  });

  it('hands a code question to Ask the Codebase with the question prefilled', async () => {
    const q = 'where is computeChurn() defined?';
    makeBridge({
      askReply: () => ({ ok: true, handoff: { target: 'ask', question: q, message: 'This looks like a question about the code itself.' } }),
    });
    await mountChat('hotspots');
    await ask(q);
    const handoff = wrapper.find('[data-help-chat-handoff]');
    expect(handoff.exists()).toBe(true);
    expect(handoff.text()).toContain('This looks like a question about the code itself.');
    const btn = wrapper.find('[data-help-chat-handoff-ask]');
    expect(btn.text()).toContain('Ask the Codebase instead');
    await btn.trigger('click');
    const store = useInsightStore();
    expect(store.scr).toBe('ask');
    expect(store.state.askPrefill?.question).toBe(q);
    expect(store.state.askPrefill?.path ?? null).toBe(null);
  });

  it('with no provider configured explains that and links to Settings → LLM Provider; About is unaffected', async () => {
    makeBridge({ privacy: NONE });
    await mountChat('hotspots');
    const none = wrapper.find('[data-help-chat-no-provider]');
    expect(none.exists()).toBe(true);
    expect(none.text()).toContain('LLM Provider');
    expect(wrapper.find('[data-help-chat-input]').exists()).toBe(false);
    await wrapper.find('[data-help-chat-settings]').trigger('click');
    const store = useInsightStore();
    expect(store.scr).toBe('settings');

    store.go('hotspots');
    await wrapper.find('[data-help-tab="about"]').trigger('click');
    expect(wrapper.find('[data-help-about]').exists()).toBe(true);
    expect(wrapper.find('[data-help-title]').text()).toBe('Hotspots');
  });

  it('a no-provider reply from main switches the tab to the no-provider state', async () => {
    makeBridge({ privacy: { ...EMBEDDED, readiness: 'unknown' }, askReply: () => ({ ok: false, code: 'no-provider', message: 'No AI provider is set up.' }) });
    await mountChat('hotspots');
    await ask('what is churn?');
    expect(wrapper.find('[data-help-chat-no-provider]').exists()).toBe(true);
  });

  it('offers the help file\'s Common questions as starters', async () => {
    makeBridge();
    await mountChat('hotspots');
    const expected = screenHelp('hotspots').questions.map((q) => q.question);
    expect(expected.length).toBeGreaterThan(0);
    const starters = wrapper.findAll('[data-help-chat-starter]');
    expect(starters.map((s) => s.text())).toEqual(expected);
    await starters[0].trigger('click');
    await flushPromises();
    expect(b.help.ask).toHaveBeenCalledWith(expect.objectContaining({ screen: 'hotspots', question: expected[0] }));
  });

  it('keeps history per screen for the session', async () => {
    makeBridge();
    await mountChat('hotspots');
    await ask('why is the top file first?');
    b.emit(done('h1', 'hotspots'));
    await nextTick();
    expect(wrapper.findAll('[data-help-chat-turn]')).toHaveLength(1);

    const store = useInsightStore();
    store.go('overview');
    await nextTick();
    expect(wrapper.findAll('[data-help-chat-turn]')).toHaveLength(0);
    expect(wrapper.findAll('[data-help-chat-starter]').length).toBeGreaterThan(0);

    store.go('hotspots');
    await nextTick();
    const turns = wrapper.findAll('[data-help-chat-turn]');
    expect(turns).toHaveLength(1);
    expect(turns[0].text()).toContain('why is the top file first?');
  });

  it('shows an error from main', async () => {
    makeBridge({ askReply: () => ({ ok: false, code: 'busy', message: 'A help question is already being answered.' }) });
    await mountChat('hotspots');
    await ask('what is churn?');
    expect(wrapper.find('[data-help-chat-error]').text()).toContain('already being answered');
  });
});
