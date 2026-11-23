// @vitest-environment happy-dom
// TOOLS-010: with Investigate on and a local provider (embedded or loopback
// Ollama), Ask shows a reliability notice and a Learn more link to the Ask
// help's Investigate section. Remote providers and the Local CLI do not.
// The local check uses the provider registry (the same classification as the
// provider badge), never the model name. An Investigate answer with no
// validated line citation shows a muted chip; one with a validated line
// citation does not. ask.md's Investigate section has a matching
// "Choosing a model" paragraph.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import AskView from '../../../src/renderer/views/AskView.vue';
import HelpPanel from '../../../src/renderer/components/help/HelpPanel.vue';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useAskStore } from '../../../src/renderer/stores/askStore.js';
import { usePrivacyStore } from '../../../src/renderer/stores/privacyStore.js';
import { useHelpStore } from '../../../src/renderer/stores/helpStore.js';
import {
  LOCAL_MODEL_NOTICE, NO_LINE_CITATIONS_CHIP, INVESTIGATE_HELP_SECTION,
  showLocalModelNotice, lacksValidatedLineCitation,
} from '../../../src/renderer/lib/investigateModel.js';

const NOTICE = 'Local models are unreliable at multi-step investigations: they may call the wrong tools or draw wrong conclusions, and may not cite lines. Check the Steps and citations. For complex questions use a stronger model: a hosted provider, or Claude Code with the Insight MCP server.';
const CHIP = 'No line citations: verify against the Steps';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const askMd = fs.readFileSync(path.join(ROOT, 'src/shared/help/screens/ask.md'), 'utf8');

function investigateSection(md) {
  const start = md.indexOf('### Investigate with tools');
  if (start === -1) return '';
  const end = md.indexOf('\n## ', start);
  return md.slice(start, end === -1 ? undefined : end);
}

const M3B = { id: 'qwen2.5-coder-3b-instruct-q4_k_m', name: 'Qwen2.5-Coder 3B Instruct (Q4_K_M)', sizeBytes: 2104932800, default: true, state: 'ready', active: true };

function makeBridge({ support = { supported: true, reason: null }, history = [], settings } = {}) {
  let askListeners = [];
  let n = 0;
  const b = {
    emit: (ev) => askListeners.forEach((l) => l(ev)),
    ask: {
      start: vi.fn(async () => ({ ok: true, requestId: `r${++n}`, retrievalMode: 'lexical' })),
      again: vi.fn(),
      cancel: vi.fn(async () => true),
      history: vi.fn(async () => history),
      retrievalModes: vi.fn(async () => null),
      investigateSupport: vi.fn(async () => support),
      onEvent: vi.fn((cb) => { askListeners.push(cb); return () => { askListeners = askListeners.filter((l) => l !== cb); }; }),
    },
    models: {
      list: vi.fn(async () => ({ modelsDir: 'C:/m', totalMemBytes: 16 * 1024 ** 3, activeModelId: M3B.id, models: [{ ...M3B }] })),
      onDownloadEvent: vi.fn(() => () => {}),
    },
    providers: {
      settings: vi.fn(async () => settings ?? ({ activeProvider: 'ollama', badge: 'Local · Ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'claude-3-opus', remote: false }, cpuOnly: false })),
      privacyMode: vi.fn(async () => null),
      onPrivacyMode: vi.fn(() => () => {}),
    },
    files: { content: vi.fn(async (p) => ({ path: p, language: 'javascript', lines: 4, isBinary: false, content: 'line\n' })) },
  };
  window.insight = b;
  return b;
}

const CodeViewStub = { name: 'CodeView', props: ['code', 'start', 'variant', 'hlA', 'hlB', 'hlKey', 'language'], template: '<pre class="code-stub"></pre>' };

let pinia;
let wrapper;

async function mountAsk() {
  useRepoStore(pinia).repo = { repoId: 'repo-1', name: 'jefffinance', path: 'C:/code/jefffinance', headSha: 'a'.repeat(40) };
  wrapper = mount(AskView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } } });
  await flushPromises();
  return wrapper;
}

const q = (sel, root = wrapper) => root.find(`[data-test="${sel}"]`);

async function investigateOn() {
  const sw = q('ask-investigate');
  if (sw.attributes('aria-checked') !== 'true') {
    await sw.trigger('click');
    await nextTick();
  }
}

/** The badge source (privacy mode) plus settings. `model` is a decoy name. */
async function useProvider({ activeProvider, mode, model, remote = false, badge = '' }) {
  const ask = useAskStore();
  ask.settings = {
    activeProvider,
    badge,
    ollama: { endpoint: remote ? 'http://10.0.0.8:11434' : 'http://127.0.0.1:11434', model, remote },
  };
  usePrivacyStore().mode = mode
    ? { mode, provider: activeProvider, model, remote: mode !== 'local_embedded' && mode !== 'local_ollama', label: badge || mode }
    : null;
  await nextTick();
  await flushPromises();
}

const doneResult = (over = {}) => ({
  status: 'done', mode: 'investigate', answerId: 9, question: 'q', commitSha: 'a'.repeat(40),
  answer: over.answer ?? 'payments.js is a chokepoint [step:1].',
  citations: [],
  stepCitations: [{ ordinal: 1, seq: 1, raw: '[step:1]', paths: ['payments.js'], isValid: true, reason: null }],
  claims: [], unverified: false, bound: null, provider: 'ollama', model: 'claude-3-opus',
  steps: [{ seq: 1, tool: 'list_chokepoints', args: {}, status: 'ok', rows: 1, truncated: false, guardDecision: null, label: 'Step 1 · list_chokepoints · 1 row', result: { rows: [{ path: 'payments.js' }], total: 1, truncated: false } }],
  ...over,
});

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  globalThis.localStorage?.clear();
});
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  delete window.insight;
});

describe('local model notice (TOOLS-010)', () => {
  it('keeps one notice string, matching the help paragraph', () => {
    expect(LOCAL_MODEL_NOTICE).toBe(NOTICE);
    expect(NO_LINE_CITATIONS_CHIP).toBe(CHIP);
    expect(INVESTIGATE_HELP_SECTION).toBe('Investigate with tools');
    const part = investigateSection(askMd);
    expect(part).toMatch(/Choosing a model/);
    expect(part).toContain(LOCAL_MODEL_NOTICE);
  });

  it('decides local from the provider registry, not the model name', () => {
    const misleading = 'qwen2.5:7b';
    const hostedName = 'claude-3-opus';
    expect(showLocalModelNotice({ investigateOn: true, settings: { activeProvider: 'embedded', ollama: { model: hostedName } } })).toBe(true);
    expect(showLocalModelNotice({ investigateOn: true, settings: { activeProvider: 'ollama', badge: 'Local · Ollama', ollama: { model: hostedName, remote: false } } })).toBe(true);
    expect(showLocalModelNotice({ investigateOn: true, settings: { activeProvider: 'ollama', badge: 'Remote · Ollama', ollama: { model: misleading, remote: true } } })).toBe(false);
    expect(showLocalModelNotice({ investigateOn: true, settings: { activeProvider: 'openrouter', badge: 'OpenRouter', ollama: { model: misleading } } })).toBe(false);
    expect(showLocalModelNotice({ investigateOn: true, settings: { activeProvider: 'direct', ollama: { model: misleading } } })).toBe(false);
    for (const id of ['cli:claude', 'cli:codex', 'cli:gemini']) {
      expect(showLocalModelNotice({ investigateOn: true, settings: { activeProvider: id, badge: 'Local CLI · Claude Code', ollama: { model: misleading } } })).toBe(false);
    }
    expect(showLocalModelNotice({ investigateOn: false, settings: { activeProvider: 'embedded', ollama: { model: misleading } } })).toBe(false);
    // The live badge mode wins, and its model field is not the check.
    expect(showLocalModelNotice({
      investigateOn: true,
      privacyMode: { mode: 'local_cli', provider: 'cli:claude', model: misleading, remote: true },
      settings: { activeProvider: 'embedded', ollama: { model: hostedName } },
    })).toBe(false);
    expect(showLocalModelNotice({
      investigateOn: true,
      privacyMode: { mode: 'local_embedded', provider: 'embedded', model: hostedName, remote: false },
      settings: { activeProvider: 'openrouter', ollama: { model: misleading } },
    })).toBe(true);
    expect(showLocalModelNotice({
      investigateOn: true,
      privacyMode: { mode: 'remote_ollama', provider: 'ollama', model: misleading, remote: true },
    })).toBe(false);
    expect(showLocalModelNotice({
      investigateOn: true,
      privacyMode: { mode: 'local_ollama', provider: 'ollama', model: hostedName, remote: false },
    })).toBe(true);
  });

  it('flags an Investigate answer only when it has no validated line citation', () => {
    const line = { path: 'src/a.js', startLine: 3, endLine: 6, isValid: true };
    expect(lacksValidatedLineCitation({ mode: 'investigate', status: 'done', citations: [], stepCitations: [{ seq: 1, isValid: true }] })).toBe(true);
    expect(lacksValidatedLineCitation({ mode: 'investigate', status: 'done', citations: [{ ...line, isValid: false }], stepCitations: [{ seq: 1, isValid: true }] })).toBe(true);
    expect(lacksValidatedLineCitation({ mode: 'investigate', status: 'done', citations: [line, { ...line, isValid: false }] })).toBe(false);
    expect(lacksValidatedLineCitation({ mode: 'ask', status: 'done', citations: [] })).toBe(false);
    expect(lacksValidatedLineCitation({ mode: 'investigate', status: 'streaming', citations: [] })).toBe(false);
  });
});

describe('Ask: local-model reliability notice (TOOLS-010)', () => {
  it('shows the notice under the switch and above the question, with Learn more, only while Investigate is on', async () => {
    makeBridge();
    await mountAsk();
    expect(q('ask-local-notice').exists()).toBe(false);
    await investigateOn();
    const notice = q('ask-local-notice');
    expect(notice.exists()).toBe(true);
    expect(notice.attributes('role')).not.toBe('dialog');
    expect(notice.find('.mdi-information-outline').exists()).toBe(true);
    expect(notice.attributes('style') || '').toMatch(/--om-warning/);
    expect(notice.text()).toContain(NOTICE);
    const html = wrapper.html();
    expect(html.indexOf('data-test="ask-investigate"')).toBeLessThan(html.indexOf('data-test="ask-local-notice"'));
    expect(html.indexOf('data-test="ask-local-notice"')).toBeLessThan(html.indexOf('data-test="ask-input"'));
    const more = q('ask-local-notice-more');
    expect(more.text()).toContain('Learn more');
    expect(more.attributes('data-help-screen')).toBe('ask');
    expect(more.attributes('data-help-section')).toBe('Investigate with tools');

    await q('ask-investigate').trigger('click');
    await nextTick();
    expect(q('ask-local-notice').exists()).toBe(false);
    await q('ask-investigate').trigger('click');
    await nextTick();
    expect(q('ask-local-notice').exists()).toBe(true);
  });

  it('shows or hides the notice for each provider kind, ignoring the model name', async () => {
    makeBridge();
    await mountAsk();
    await investigateOn();
    const cases = [
      { activeProvider: 'embedded', mode: 'local_embedded', model: 'claude-3-opus', badge: 'Local · Embedded', show: true },
      { activeProvider: 'ollama', mode: 'local_ollama', model: 'gpt-4o', badge: 'Local · Ollama', show: true },
      { activeProvider: 'ollama', mode: 'remote_ollama', model: 'qwen2.5:7b', remote: true, badge: 'Remote · Ollama', show: false },
      { activeProvider: 'openrouter', mode: 'openrouter', model: 'qwen2.5:7b', badge: 'OpenRouter', show: false },
      { activeProvider: 'direct', mode: 'direct', model: 'llama3.1:8b', badge: 'Direct API', show: false },
      { activeProvider: 'cli:claude', mode: 'local_cli', model: 'qwen2.5-coder', badge: 'Local CLI · Claude Code', show: false },
      { activeProvider: 'cli:codex', mode: 'local_cli', model: 'Local · Embedded', badge: 'Local CLI · Codex', show: false },
      { activeProvider: 'cli:gemini', mode: 'local_cli', model: 'ollama', badge: 'Local CLI · Gemini CLI', show: false },
    ];
    for (const c of cases) {
      await useProvider(c);
      expect(q('ask-local-notice').exists(), c.mode).toBe(c.show);
    }
  });

  it('follows a provider change from settings alone when the badge mode has not arrived', async () => {
    makeBridge();
    await mountAsk();
    await investigateOn();
    expect(q('ask-local-notice').exists()).toBe(true);
    await useProvider({ activeProvider: 'openrouter', mode: null, model: 'qwen2.5:7b', badge: 'OpenRouter' });
    expect(q('ask-local-notice').exists()).toBe(false);
    await useProvider({ activeProvider: 'embedded', mode: null, model: 'claude-3-opus', badge: 'Local · Embedded' });
    expect(q('ask-local-notice').exists()).toBe(true);
    await useProvider({ activeProvider: 'cli:claude', mode: null, model: 'qwen2.5:7b', badge: 'Local CLI · Claude Code' });
    expect(q('ask-local-notice').exists()).toBe(false);
  });

  it('Learn more opens the Ask help on the Investigate section', async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    makeBridge();
    await mountAsk();
    await investigateOn();
    useInsightStore().go('ask');
    await q('ask-local-notice-more').trigger('click');
    const help = useHelpStore();
    expect(help.open).toBe(true);
    expect(help.tab).toBe('about');
    expect(help.sectionFocus?.id).toBe('Investigate with tools');

    const panel = mount(HelpPanel, { attachTo: document.body, global: { plugins: [pinia] } });
    await flushPromises();
    const heading = panel.findAll('[data-md="heading"]').find((h) => h.text().trim() === 'Investigate with tools');
    expect(heading).toBeTruthy();
    expect(scroll).toHaveBeenCalled();
    panel.unmount();
  });
});

describe('Ask: no line-citation chip (TOOLS-010)', () => {
  it('shows the chip under an Investigate answer with no validated line citation, and not when one is present', async () => {
    const b = makeBridge();
    await mountAsk();
    await investigateOn();

    await q('ask-input').setValue('no lines');
    await q('ask-send').trigger('click');
    await flushPromises();
    b.emit({ requestId: 'r1', type: 'done', result: doneResult({ answer: 'only steps [step:1].', citations: [{ path: 'src/a.js', startLine: 1, endLine: 2, isValid: false }] }) });
    await flushPromises();
    const chip = q('ask-no-line-citations');
    expect(chip.exists()).toBe(true);
    expect(chip.text()).toBe(CHIP);
    const answerHtml = q('ask-answer').html();
    expect(answerHtml.indexOf('only steps')).toBeLessThan(answerHtml.indexOf('data-test="ask-no-line-citations"'));

    await q('ask-input').setValue('with a line');
    await q('ask-send').trigger('click');
    await flushPromises();
    b.emit({
      requestId: 'r2', type: 'done',
      result: doneResult({
        answerId: 10,
        answer: 'see [src/a.js:3-6].',
        citations: [{ ordinal: 1, path: 'src/a.js', startLine: 3, endLine: 6, isValid: true }],
      }),
    });
    await flushPromises();
    const answers = wrapper.findAll('[data-test="ask-answer"]');
    expect(answers).toHaveLength(2);
    expect(answers[0].find('[data-test="ask-no-line-citations"]').exists()).toBe(true);
    expect(answers[1].find('[data-test="ask-no-line-citations"]').exists()).toBe(false);
    expect(answers[1].find('[data-test="ask-cite"]').exists()).toBe(true);
  });
});
