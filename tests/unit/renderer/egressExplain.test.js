// @vitest-environment happy-dom
// EGRS-007 (epic 35 §3 "Explain a destination"): the Explain button in the
// External Service Calls detail panel. It asks main for an egress explanation
// (kind 'egress', target the destination key) and shows the four sections
// (service, why the code calls it, data sent, what triggers it), with a
// loading state while it runs and an inline error when it fails.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import ExternalCallsView from '../../../src/renderer/views/ExternalCallsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { egressExplainBlock } from '../../../src/renderer/lib/egressExplainModel.js';
import { EXPLAIN_STATUS } from '../../../src/renderer/lib/explainModel.js';

const KEY = 'o1.ingest.sentry.io';

const DEST = {
  destinationKey: KEY, host: KEY, serviceLabel: 'Sentry', capabilities: ['telemetry'], siteCount: 1, runsWhen: ['startup'],
  hasIdentityReads: true, isLocal: false, installedUnseen: false, package: '@sentry/node', confidence: 'confirmed', envNames: [],
  expected: false, flagged: true, reasons: ['start-up', 'telemetry'],
};
const DETAIL = {
  ...DEST,
  sites: [{
    path: 'src/sentry.js', line: 4, symbolId: null, capability: 'telemetry', package: '@sentry/node', api: 'Sentry.init',
    confidence: 'confirmed', runsWhen: 'startup', entryIds: ['main'], identityReads: ['os.hostname'],
    snippetRange: { startLine: 1, endLine: 8 },
    evidence: { source: 'literal', destinationKey: KEY, envName: null, callPath: 'src/sentry.js', callLine: 4, literalCandidates: [] },
  }],
  entryPoints: [],
  identityReads: ['os.hostname'],
};

// A fixture provider reply, as main stores it and returns it.
const FIXTURE_REPLY = [
  '### Service',
  'Sentry error tracking.',
  '',
  '### Why the code calls it',
  'To report crashes.',
  '',
  '### Data sent',
  '`release` and `serverName` (from os.hostname()).',
  '',
  '### What triggers it',
  'App start-up.',
].join('\n');

const explanation = (over = {}) => ({
  kind: 'egress', target: KEY, bodyMd: FIXTURE_REPLY, provider: 'ollama', model: 'qwen2.5-coder:7b', commitSha: 'a'.repeat(40),
  createdAt: 1_700_000_000, guardLogId: null, cached: false,
  sections: { service: 'Sentry error tracking.', purpose: 'To report crashes.', data: '`release` and `serverName` (from os.hostname()).', trigger: 'App start-up.' },
  ...over,
});

function bridge({ generate, get } = {}) {
  window.insight = {
    egress: {
      stats: vi.fn(async () => ({ destinations: 1, callSites: 1, phoneHomeFlags: 1, telemetrySdks: 1, dynamicCount: 0, lastAudit: null })),
      destinations: vi.fn(async () => [DEST]),
      destination: vi.fn(async (key) => (key === KEY ? DETAIL : null)),
      packages: vi.fn(async () => []),
      declared: vi.fn(async () => []),
    },
    files: { content: vi.fn(async (p) => ({ path: p, language: 'javascript', content: 'a\nb\nc\nSentry.init({})\n', isBinary: false })) },
    explanations: {
      get: get ?? vi.fn(async () => ({ ok: true, explanation: null })),
      generate: generate ?? vi.fn(async () => ({ ok: true, explanation: explanation() })),
    },
  };
}

function mountView() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState({ screen: 'external', egSel: KEY });
  return mount(ExternalCallsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
}

afterEach(() => { delete window.insight; });

describe('egress Explain: view model', () => {
  it('maps a done explanation to the four sections in order', () => {
    const b = egressExplainBlock({ status: EXPLAIN_STATUS.DONE, explanation: explanation() });
    expect(b.done).toBe(true);
    expect(b.sections.map((s) => s.key)).toEqual(['service', 'purpose', 'data', 'trigger']);
    expect(b.sections.map((s) => s.text)).toEqual(['Sentry error tracking.', 'To report crashes.', '`release` and `serverName` (from os.hostname()).', 'App start-up.']);
    expect(b.meta.line).toContain('Ollama');
  });

  it('parses the sections from bodyMd when main sent none', () => {
    const b = egressExplainBlock({ status: EXPLAIN_STATUS.DONE, explanation: explanation({ sections: undefined }) });
    expect(b.sections.find((s) => s.key === 'trigger').text).toBe('App start-up.');
  });

  it('gives an error message for a failure, not a hotspot one', () => {
    const b = egressExplainBlock({ status: EXPLAIN_STATUS.ERROR, explanation: null, error: { ok: false, code: 'something_else' } });
    expect(b.error).toMatch(/destination/i);
    expect(egressExplainBlock({ status: EXPLAIN_STATUS.ERROR, error: { code: 'guard_blocked' } }).error).toMatch(/outbound guard/i);
  });
});

describe('egress Explain: detail panel', () => {
  it('Explain asks for kind egress and the destination key, shows loading, then the four sections', async () => {
    let resolve;
    const generate = vi.fn(() => new Promise((r) => { resolve = r; }));
    bridge({ generate });
    const wrapper = mountView();
    await flushPromises();
    const btn = wrapper.get('[data-test="eg-explain"]');
    expect(btn.attributes('disabled')).toBeUndefined();
    await btn.trigger('click');
    await flushPromises();
    expect(generate).toHaveBeenCalledWith({ kind: 'egress', target: KEY, regenerate: false });
    expect(wrapper.find('[data-test="eg-explain-loading"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="eg-explain-section"]').exists()).toBe(false);
    resolve({ ok: true, explanation: explanation() });
    await flushPromises();
    expect(wrapper.find('[data-test="eg-explain-loading"]').exists()).toBe(false);
    const sections = wrapper.findAll('[data-test="eg-explain-section"]');
    expect(sections.map((s) => s.attributes('data-k'))).toEqual(['service', 'purpose', 'data', 'trigger']);
    expect(sections[0].text()).toContain('Service');
    expect(sections[0].text()).toContain('Sentry error tracking.');
    expect(sections[1].text()).toContain('To report crashes.');
    expect(sections[2].text()).toContain('serverName');
    expect(sections[3].text()).toContain('App start-up.');
    expect(wrapper.get('[data-test="eg-explain-meta"]').text()).toContain('qwen2.5-coder:7b');
  });

  it('shows a cached explanation when the destination opens, without generating', async () => {
    const generate = vi.fn();
    bridge({ generate, get: vi.fn(async () => ({ ok: true, explanation: explanation({ cached: true }) })) });
    const wrapper = mountView();
    await flushPromises();
    expect(window.insight.explanations.get).toHaveBeenCalledWith({ kind: 'egress', target: KEY });
    expect(wrapper.findAll('[data-test="eg-explain-section"]')).toHaveLength(4);
    expect(generate).not.toHaveBeenCalled();
  });

  it('shows an inline error when the request fails', async () => {
    bridge({ generate: vi.fn(async () => ({ ok: false, code: 'guard_blocked', message: 'Blocked.' })) });
    const wrapper = mountView();
    await flushPromises();
    await wrapper.get('[data-test="eg-explain"]').trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-test="eg-explain-error"]').text()).toMatch(/outbound guard/i);
    expect(wrapper.find('[data-test="eg-explain-section"]').exists()).toBe(false);
  });
});
