// @vitest-environment happy-dom
// EGRS-008 (epic 35 §3, §6): the Audit tab and the confirmation dialog. The
// latest audit's summary and claims with the verified / Unverified / rejected
// marks; Run audit opens the dialog (provider, local vs remote, rough size,
// local default, remote warning) and nothing starts until it is confirmed.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import EgressAuditTab from '../../../src/renderer/components/egress/EgressAuditTab.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const AUDIT = {
  id: 1, status: 'ok', createdAt: 1_790_000_000, provider: 'llm:ollama', model: 'qwen', summaryMd: 'Sentry sends at start-up.',
  counts: { verified: 1, unverified: 1, rejected: 1 },
  claims: [
    { type: 'resolve', destination: 'from UPDATE_URL', host: 'updates.example.com', cite: 'config/default.json:3', path: 'config/default.json', line: 3, statement: 'Set in config.', verdict: 'verified', reason: 'The literal is there.' },
    { type: 'missed', api: 'fetch', cite: 'src/a.js:2', path: 'src/a.js', line: 2, statement: 'A fetch.', verdict: 'unverified', reason: 'No static evidence.' },
    { type: 'judge', destination: 'dynamic', cite: 'src/nope.js:1', path: 'src/nope.js', line: 1, statement: 'Invented.', verdict: 'rejected', reason: 'No such file.' },
  ],
};
const PREFLIGHT = {
  ok: true,
  providers: [
    { id: 'llm', kind: 'llm', label: 'Local · Ollama', remote: false },
    { id: 'cli:claude', kind: 'agent', label: 'Claude Code', remote: true },
  ],
  defaultProvider: 'llm',
  size: { bytes: 8000, tokens: 2000, destinations: 3, sites: 5 },
};

function bridge(audit = AUDIT) {
  window.insight = {
    egress: {
      audit: {
        preflight: vi.fn(async () => PREFLIGHT),
        start: vi.fn(async () => ({ ok: true, runId: 1 })),
        cancel: vi.fn(async () => ({ ok: true })),
        status: vi.fn(async () => ({ ok: true, running: false, run: null })),
        latest: vi.fn(async () => ({ ok: true, audit })),
        onEvent: vi.fn(() => () => {}),
      },
    },
  };
}

function mountTab() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState({ screen: 'external' });
  return { wrapper: mount(EgressAuditTab, { global: { plugins: [pinia], directives: { hover: {} } } }), store };
}

afterEach(() => { delete window.insight; });

describe('Audit tab', () => {
  it('shows the latest audit summary and its claims with verified, Unverified and rejected marks', async () => {
    bridge();
    const { wrapper } = mountTab();
    await flushPromises();
    expect(wrapper.find('[data-test="eg-audit-summary"]').text()).toBe('Sentry sends at start-up.');
    expect(wrapper.find('[data-test="eg-audit-result"]').text()).toBe('1 verified · 1 unverified · 1 rejected');
    const claims = wrapper.findAll('[data-test="eg-claim"]');
    expect(claims.map((c) => c.attributes('data-verdict'))).toEqual(['verified', 'unverified', 'rejected']);
    const mark = (i) => claims[i].find('[data-test="eg-claim-mark"]');
    expect(mark(0).classes()).toContain('mdi-check-decagram');
    expect(mark(0).attributes('style')).toContain('var(--om-mint)');
    expect(mark(1).classes()).toContain('mdi-help-circle-outline');
    expect(mark(1).attributes('style')).toContain('var(--om-text-muted)');
    expect(claims[1].find('[data-test="eg-claim-unverified"]').text()).toBe('Unverified');
    expect(claims[2].find('[data-test="eg-claim-statement"]').attributes('style')).toContain('line-through');
    expect(claims[0].find('[data-test="eg-claim-statement"]').attributes('style') ?? '').not.toContain('line-through');
    // The unverified claims are a separate group.
    expect(wrapper.findAll('[data-test="eg-audit-group"]').map((g) => g.attributes('data-verdict'))).toEqual(['verified', 'unverified', 'rejected']);
  });

  it('opens a cited line in Files for a valid citation only', async () => {
    bridge();
    const { wrapper, store } = mountTab();
    const spy = vi.spyOn(store, 'openFileAt').mockImplementation(() => {});
    await flushPromises();
    const cites = wrapper.findAll('[data-test="eg-claim-cite"]');
    await cites[0].trigger('click');
    await cites[2].trigger('click');
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('config/default.json', 3, 3);
  });

  it('says when no audit has run', async () => {
    bridge(null);
    const { wrapper } = mountTab();
    await flushPromises();
    expect(wrapper.find('[data-test="eg-audit-empty"]').exists()).toBe(true);
  });
});

describe('the confirmation dialog', () => {
  it('opens on Run audit with the local default, local vs remote and the rough size; nothing starts before confirming', async () => {
    bridge();
    const { wrapper } = mountTab();
    await flushPromises();
    await wrapper.find('[data-test="eg-audit-run"]').trigger('click');
    await flushPromises();
    const dialog = wrapper.find('[data-test="eg-audit-dialog"]');
    expect(dialog.exists()).toBe(true);
    expect(window.insight.egress.audit.start).not.toHaveBeenCalled();
    expect(wrapper.find('[data-test="eg-audit-dialog-provider"]').text()).toBe('Local · Ollama · Local');
    expect(wrapper.find('[data-test="eg-audit-dialog-size"]').text()).toContain('2.0k tokens');
    expect(wrapper.find('[data-test="eg-audit-remote-warning"]').exists()).toBe(false);
    const providers = wrapper.findAll('[data-test="eg-audit-provider"]');
    expect(providers.map((p) => [p.attributes('data-id'), p.attributes('data-remote')])).toEqual([['llm', 'false'], ['cli:claude', 'true']]);
    await providers[1].find('input').trigger('change');
    expect(wrapper.find('[data-test="eg-audit-remote-warning"]').text()).toMatch(/code excerpts leave this machine/i);
    await wrapper.find('[data-test="eg-audit-confirm"]').trigger('click');
    await flushPromises();
    expect(window.insight.egress.audit.start).toHaveBeenCalledWith({ provider: 'cli:claude' });
    expect(wrapper.find('[data-test="eg-audit-dialog"]').exists()).toBe(false);
  });

  it('cancels without starting', async () => {
    bridge();
    const { wrapper } = mountTab();
    await flushPromises();
    await wrapper.find('[data-test="eg-audit-run"]').trigger('click');
    await flushPromises();
    await wrapper.find('[data-test="eg-audit-dialog-cancel"]').trigger('click');
    expect(wrapper.find('[data-test="eg-audit-dialog"]').exists()).toBe(false);
    expect(window.insight.egress.audit.start).not.toHaveBeenCalled();
  });
});
