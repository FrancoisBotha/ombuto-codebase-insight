// @vitest-environment happy-dom
// TOOLS-008 (epic 36 FR-202, FR-203, §6): Ask's "Investigate with tools"
// switch beside the provider badge (off by default, remembered per repo, the
// §6 tooltip, disabled with the provider's reason when it can't call tools);
// the streamed "Step N · tool · rows" lines; and the answer's collapsible
// Steps list above Sources: tool, arguments, row count, an expandable result
// table, a guard chip (sent, redacted, withheld) for remote providers, and a
// link to the related screen. The preload bridge is stubbed.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import AskView from '../../../src/renderer/views/AskView.vue';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import {
  INVESTIGATE_TOOLTIP, investigateSwitch, stepView, stepScreen, resultTable, guardChip, stepCitationChip,
  rememberedInvestigate, rememberInvestigate,
} from '../../../src/renderer/lib/investigateModel.js';

const M3B = { id: 'qwen2.5-coder-3b-instruct-q4_k_m', name: 'Qwen2.5-Coder 3B Instruct (Q4_K_M)', sizeBytes: 2104932800, default: true, state: 'ready', active: true };
const FILE = Array.from({ length: 60 }, (_, i) => `line ${i + 1}`).join('\n') + '\n';
const TIP = "The model chooses which queries to run, up to 8 steps. Slower, and it uses more of the model's context.";

const ROWS = [
  { path: 'src/billing/payments.js', chokepointCount: 3, hasTest: false },
  { path: 'src/auth/session.js', chokepointCount: 1, hasTest: false },
];
const STEP_1 = { seq: 1, tool: 'list_chokepoints', args: { limit: 20 }, status: 'ok', rows: 2, truncated: false, guardDecision: null, guardLogId: null, durationMs: 4, label: 'Step 1 · list_chokepoints · 2 rows' };
const STEP_2 = { seq: 2, tool: 'run_sql', args: { sql: 'SELECT path FROM metric_file' }, status: 'ok', rows: 1, truncated: false, guardDecision: null, guardLogId: null, durationMs: 9, label: 'Step 2 · run_sql · 1 row' };

function makeBridge({ support = { supported: true, reason: null }, history = [] } = {}) {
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
      settings: vi.fn(async () => ({ activeProvider: 'ollama', badge: 'Local · Ollama', ollama: { endpoint: 'http://127.0.0.1:11434', model: 'qwen3:8b' }, cpuOnly: false })),
    },
    files: { content: vi.fn(async (p) => ({ path: p, language: 'javascript', lines: 60, isBinary: false, content: FILE })) },
  };
  window.insight = b;
  return b;
}

const CodeViewStub = { name: 'CodeView', props: ['code', 'start', 'variant', 'hlA', 'hlB', 'hlKey', 'language'], template: '<pre class="code-stub"></pre>' };

let pinia;
let wrapper;

async function mountAsk(repoId = 'repo-1') {
  useRepoStore(pinia).repo = { repoId, name: 'jefffinance', path: 'C:/code/jefffinance', headSha: 'a'.repeat(40) };
  wrapper = mount(AskView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: CodeViewStub } } });
  await flushPromises();
  return wrapper;
}

const q = (sel, root = wrapper) => root.find(`[data-test="${sel}"]`);
const qa = (sel, root = wrapper) => root.findAll(`[data-test="${sel}"]`);

async function askQuestion(text) {
  await q('ask-input').setValue(text);
  await q('ask-send').trigger('click');
  await flushPromises();
}

const doneResult = (over = {}) => ({
  status: 'done', mode: 'investigate', answerId: 42, question: 'which files are chokepoints with no tests that changed this month?', commitSha: 'a'.repeat(40),
  answer: 'payments.js is a chokepoint with no tests [step:1] [src/billing/payments.js:3-6].',
  citations: [{ ordinal: 1, path: 'src/billing/payments.js', blobSha: 'b', startLine: 3, endLine: 6, isValid: true }],
  stepCitations: [{ ordinal: 1, seq: 1, raw: '[step:1]', paths: ['payments.js'], isValid: true, reason: null }],
  claims: [], unverified: false, bound: null, provider: 'ollama', model: 'qwen3:8b',
  steps: [{ ...STEP_1, result: { rows: ROWS, total: 2, truncated: false } }, { ...STEP_2, result: { rows: [{ path: 'src/billing/payments.js' }], total: 1, truncated: false } }],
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

describe('investigateModel helpers (TOOLS-008)', () => {
  it('has the epic 36 §6 tooltip', () => {
    expect(INVESTIGATE_TOOLTIP).toBe(TIP);
  });

  it('builds the switch: off by default, disabled with the reason when tools are unsupported', () => {
    expect(investigateSwitch({ supported: true, reason: null }, false)).toEqual({ on: false, disabled: false, tip: TIP });
    expect(investigateSwitch({ supported: true, reason: null }, true)).toMatchObject({ on: true, disabled: false });
    const off = investigateSwitch({ supported: false, reason: 'Use the Insight MCP server with this CLI instead' }, true);
    expect(off).toMatchObject({ on: false, disabled: true });
    expect(off.tip).toContain('Use the Insight MCP server with this CLI instead');
    expect(investigateSwitch(null, false).disabled).toBe(true);
  });

  it('remembers the switch per repo', () => {
    expect(rememberedInvestigate('a')).toBe(false);
    rememberInvestigate('a', true);
    expect(rememberedInvestigate('a')).toBe(true);
    expect(rememberedInvestigate('b')).toBe(false);
    rememberInvestigate('a', false);
    expect(rememberedInvestigate('a')).toBe(false);
  });

  it('gives a guard chip for remote steps only', () => {
    expect(guardChip(null)).toBeNull();
    expect(guardChip('sent')).toMatchObject({ decision: 'sent', label: 'Sent' });
    expect(guardChip('redacted')).toMatchObject({ decision: 'redacted', label: 'Redacted' });
    expect(guardChip('withheld')).toMatchObject({ decision: 'withheld', label: 'Withheld' });
  });

  it('builds a result table from the rows as returned', () => {
    const t = resultTable({ rows: ROWS, total: 2, truncated: false });
    expect(t.columns).toEqual(['path', 'chokepointCount', 'hasTest']);
    expect(t.rows).toEqual([['src/billing/payments.js', '3', 'false'], ['src/auth/session.js', '1', 'false']]);
    expect(resultTable({ rows: [{ a: { b: 1 } }] }).rows[0][0]).toBe('{"b":1}');
    expect(resultTable({ error: { code: 'scope_off', message: 'off' } })).toMatchObject({ error: 'off' });
    expect(resultTable(null)).toBeNull();
  });

  it('opens the related screen where there is one', () => {
    expect(stepScreen({ tool: 'get_file_insights', args: { path: 'src/a.js' } })).toMatchObject({ id: 'file', extra: { fsel: 'src/a.js' } });
    expect(stepScreen({ tool: 'read_file', args: { path: 'src/a.js', start_line: 3 } })).toMatchObject({ id: 'file', extra: { fsel: 'src/a.js' } });
    expect(stepScreen({ tool: 'list_hotspots', args: {} })).toMatchObject({ id: 'hotspots' });
    expect(stepScreen({ tool: 'list_chokepoints', args: {} })).toMatchObject({ id: 'hotspots' });
    expect(stepScreen({ tool: 'get_overview', args: {} })).toMatchObject({ id: 'overview' });
    expect(stepScreen({ tool: 'list_dependencies', args: {} })).toMatchObject({ id: 'deps' });
    expect(stepScreen({ tool: 'run_sql', args: { sql: 'SELECT 1' } })).toBeNull();
    expect(stepScreen({ tool: 'get_history', args: {} })).toBeNull();
  });

  it('builds a step view: label, tool, arguments, rows', () => {
    const v = stepView({ ...STEP_1, guardDecision: 'redacted', result: { rows: ROWS } });
    expect(v).toMatchObject({ seq: 1, label: 'Step 1 · list_chokepoints · 2 rows', tool: 'list_chokepoints', argsText: '{"limit":20}', rowsText: '2 rows' });
    expect(v.guard.label).toBe('Redacted');
    expect(v.table.columns).toContain('path');
    expect(stepView({ seq: 3, tool: 'x', args: {}, status: 'rejected', rows: null }).label).toBe('Step 3 · x · rejected');
  });

  it('labels step citations', () => {
    expect(stepCitationChip({ seq: 2, isValid: true })).toMatchObject({ label: 'step 2', valid: true, seq: 2 });
    expect(stepCitationChip({ seq: 9, isValid: false, reason: 'there is no step 9' })).toMatchObject({ valid: false, tip: 'there is no step 9' });
  });
});

describe('Ask: the Investigate with tools switch (TOOLS-008, FR-202, FR-203)', () => {
  it('sits beside the provider badge, off by default, with the §6 tooltip', async () => {
    makeBridge();
    await mountAsk();
    const sw = q('ask-investigate');
    expect(sw.exists()).toBe(true);
    expect(sw.text()).toContain('Investigate with tools');
    expect(sw.attributes('aria-checked')).toBe('false');
    expect(sw.attributes('title')).toBe(TIP);
    expect(sw.attributes('disabled')).toBeUndefined();
    // Beside the pill: its next sibling is the provider badge.
    expect(sw.element.nextElementSibling?.getAttribute('data-test')).toBe('ask-model-pill');
  });

  it("is disabled with the provider's reason when it doesn't support tools, and Ask is sent without it", async () => {
    const b = makeBridge({ support: { supported: false, reason: 'Use the Insight MCP server with this CLI instead' } });
    rememberInvestigate('repo-1', true);
    await mountAsk();
    const sw = q('ask-investigate');
    expect(sw.attributes('disabled')).toBeDefined();
    expect(sw.attributes('aria-checked')).toBe('false');
    expect(sw.attributes('title')).toContain('Use the Insight MCP server with this CLI instead');
    await askQuestion('q');
    expect(b.ask.start.mock.calls[0][0].investigate).toBeUndefined();
  });

  it('sends investigate: true when on, and remembers the choice per repo', async () => {
    const b = makeBridge();
    await mountAsk('repo-1');
    await q('ask-investigate').trigger('click');
    expect(q('ask-investigate').attributes('aria-checked')).toBe('true');
    await askQuestion('which files are chokepoints with no tests that changed this month?');
    expect(b.ask.start.mock.calls[0][0]).toMatchObject({ question: 'which files are chokepoints with no tests that changed this month?', investigate: true });
    wrapper.unmount();

    pinia = createPinia();
    setActivePinia(pinia);
    makeBridge();
    await mountAsk('repo-1');
    expect(q('ask-investigate').attributes('aria-checked')).toBe('true');
    wrapper.unmount();

    pinia = createPinia();
    setActivePinia(pinia);
    makeBridge();
    await mountAsk('repo-2');
    expect(q('ask-investigate').attributes('aria-checked')).toBe('false');
  });
});

describe('Ask: Investigate steps (TOOLS-008, FR-202, §6)', () => {
  it('streams the steps as "Step N · tool · rows" while running', async () => {
    const b = makeBridge();
    await mountAsk();
    await q('ask-investigate').trigger('click');
    await askQuestion('q');
    b.emit({ requestId: 'r1', type: 'node', node: 'generate', step: 'generating', turn: 1 });
    b.emit({ requestId: 'r1', type: 'node', node: 'runTools', step: 'calling_tools', turn: 1 });
    b.emit({ requestId: 'r1', type: 'step', step: STEP_1 });
    b.emit({ requestId: 'r1', type: 'step', step: { ...STEP_2, seq: 2, tool: 'list_chokepoints', rows: 14, label: 'Step 2 · list_chokepoints · 14 rows' } });
    await flushPromises();
    const lines = qa('ask-step').map((s) => s.text());
    expect(lines).toContain('Step 1 · list_chokepoints · 2 rows');
    expect(lines).toContain('Step 2 · list_chokepoints · 14 rows');
  });

  it('shows a collapsible Steps list above Sources with tool, arguments, rows and an expandable result table', async () => {
    const b = makeBridge();
    await mountAsk();
    await q('ask-investigate').trigger('click');
    await askQuestion('q');
    b.emit({ requestId: 'r1', type: 'done', result: doneResult() });
    await flushPromises();
    const list = q('ask-steps');
    expect(list.exists()).toBe(true);
    expect(list.element.tagName).toBe('DETAILS');
    expect(list.find('summary').text()).toMatch(/2 steps/);
    // Above Sources (the citation chips).
    const html = q('ask-answer').html();
    expect(html.indexOf('data-test="ask-steps"')).toBeLessThan(html.indexOf('data-test="ask-cite"'));
    const rows = qa('ask-tool-step', list);
    expect(rows).toHaveLength(2);
    expect(q('ask-tool-step-tool', rows[0]).text()).toBe('list_chokepoints');
    expect(q('ask-tool-step-args', rows[0]).text()).toBe('{"limit":20}');
    expect(q('ask-tool-step-rows', rows[0]).text()).toBe('2 rows');
    const result = q('ask-tool-step-result', rows[0]);
    expect(result.element.tagName).toBe('DETAILS');
    expect(result.findAll('th').map((th) => th.text())).toEqual(['path', 'chokepointCount', 'hasTest']);
    expect(result.findAll('tbody tr')).toHaveLength(2);
    expect(result.find('tbody tr td').text()).toBe('src/billing/payments.js');
    // Local provider: no guard chips.
    expect(qa('ask-guard-chip')).toHaveLength(0);
    // Validated step citation chip.
    expect(q('ask-step-cite').text()).toContain('step 1');
    expect(q('ask-step-cite').attributes('data-valid')).toBe('true');
  });

  it('shows a guard chip (sent, redacted, withheld) on each step for a remote provider', async () => {
    const b = makeBridge();
    await mountAsk();
    await q('ask-investigate').trigger('click');
    await askQuestion('q');
    const steps = [
      { ...STEP_1, guardDecision: 'sent', guardLogId: 5, result: { rows: ROWS } },
      { ...STEP_2, guardDecision: 'redacted', guardLogId: 6, result: { rows: [] } },
      { ...STEP_2, seq: 3, status: 'withheld', guardDecision: 'withheld', guardLogId: 7, label: 'Step 3 · run_sql · withheld', result: { rows: [] } },
    ];
    b.emit({ requestId: 'r1', type: 'done', result: doneResult({ provider: 'openrouter', model: 'x', steps }) });
    await flushPromises();
    const chips = qa('ask-guard-chip');
    expect(chips.map((c) => c.attributes('data-decision'))).toEqual(['sent', 'redacted', 'withheld']);
    expect(chips.map((c) => c.text())).toEqual(['Sent', 'Redacted', 'Withheld']);
  });

  it('opens the related screen from a step where there is one', async () => {
    const b = makeBridge();
    await mountAsk();
    const go = vi.spyOn(useInsightStore(pinia), 'go').mockImplementation(() => {});
    await q('ask-investigate').trigger('click');
    await askQuestion('q');
    const steps = [
      { ...STEP_1, result: { rows: ROWS } },
      { seq: 2, tool: 'get_file_insights', args: { path: 'src/billing/payments.js' }, status: 'ok', rows: 1, truncated: false, guardDecision: null, label: 'Step 2 · get_file_insights · 1 row', result: { rows: [{ path: 'src/billing/payments.js' }] } },
      { ...STEP_2, seq: 3, label: 'Step 3 · run_sql · 1 row', result: { rows: [] } },
    ];
    b.emit({ requestId: 'r1', type: 'done', result: doneResult({ steps }) });
    await flushPromises();
    const rows = qa('ask-tool-step');
    await q('ask-tool-step-open', rows[0]).trigger('click');
    expect(go).toHaveBeenLastCalledWith('hotspots', expect.any(Object));
    await q('ask-tool-step-open', rows[1]).trigger('click');
    expect(go).toHaveBeenLastCalledWith('file', expect.objectContaining({ fsel: 'src/billing/payments.js' }));
    expect(q('ask-tool-step-open', rows[2]).exists()).toBe(false);
  });

  it('reloads a stored investigate answer with its Steps list', async () => {
    makeBridge({
      history: [{ id: 42, question: 'q', answerMd: 'A [step:1]', citations: [], provider: 'ollama', model: 'qwen3:8b', retrievalMode: 'lexical', mode: 'investigate', steps: [{ ...STEP_1, result: { rows: ROWS } }] }],
    });
    await mountAsk();
    expect(q('ask-steps').exists()).toBe(true);
    expect(qa('ask-tool-step')).toHaveLength(1);
  });

  it('shows no Steps list on a plain Ask answer', async () => {
    const b = makeBridge();
    await mountAsk();
    await askQuestion('q');
    b.emit({ requestId: 'r1', type: 'done', result: { status: 'done', answerId: 3, answer: 'x', citations: [], provider: 'ollama', model: 'm', retrievalMode: 'lexical', snippets: [] } });
    await flushPromises();
    expect(q('ask-steps').exists()).toBe(false);
  });
});
