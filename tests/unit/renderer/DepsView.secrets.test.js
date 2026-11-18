// @vitest-environment happy-dom
// SECRT-006 (epic 9 FR-058): the Secrets tab on the Dependencies screen. Rows
// from the SECRT-005 secrets:list query (rule, file:line, masked preview,
// first-seen commit), CRITICAL / WARNING tones, row click → Files at the line,
// and the empty state for "nothing found" vs "scan turned off in Settings".
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import DepsView from '../../../src/renderer/views/DepsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'd'.repeat(40);
const FIRST = 'b'.repeat(40);

const FINDINGS = [
  {
    id: 1, ruleId: 'aws-access-key-id', ruleLabel: 'AWS access key ID', severity: 'provider', tone: 'critical',
    path: 'config/app.env', line: 3, maskedPreview: 'AKIA************MPLE', entropy: 3.7,
    firstSeen: { sha: FIRST, shortSha: 'bbbbbbb', subject: 'Add deploy config', committedAt: 1_700_000_000 },
  },
  {
    id: 2, ruleId: 'generic-high-entropy', ruleLabel: 'Generic high-entropy secret', severity: 'entropy', tone: 'warning',
    path: 'src/db.js', line: 12, maskedPreview: 'pass****************9x', entropy: 4.4, firstSeen: null,
  },
];

const DEP_COUNTS = { total: 1, direct: 1, dev: 0, vulnerable: 0, majorBehind: 0, outdated: 0, licenseIssues: 0, deprecated: 0, notChecked: 0, critical: 0, high: 0, moderate: 0, low: 0 };

function bridge({ findings = FINDINGS, scan = true, lockfiles = true } = {}) {
  const counts = { critical: findings.filter((x) => x.tone === 'critical').length, warning: findings.filter((x) => x.tone === 'warning').length };
  window.insight = {
    dependencies: {
      summary: vi.fn(async () => ({ commitSha: SHA, available: lockfiles, counts: lockfiles ? DEP_COUNTS : { ...DEP_COUNTS, total: 0, direct: 0 } })),
      list: vi.fn(async () => ({ commitSha: SHA, filter: 'all', search: '', total: 0, shown: 0, rows: [] })),
      advisories: vi.fn(async () => ({ advisories: [] })),
      usedIn: vi.fn(async () => ({ importsAvailable: true, files: [] })),
    },
    secrets: {
      list: vi.fn(async () => ({ commitSha: SHA, total: findings.length, counts, findings })),
    },
    settings: {
      secretScan: vi.fn(async () => scan),
    },
  };
}

function mountView(state) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  if (state) store.setState(state);
  const wrapper = mount(DepsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

async function openSecrets(wrapper) {
  await flushPromises();
  await wrapper.find('[data-test="dp-tab"][data-tab="secrets"]').trigger('click');
  await flushPromises();
}

const rows = (w) => w.findAll('[data-test="sc-row"]');

describe('DepsView Secrets tab', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('has a Secrets tab listing rule, file:line, masked preview and first-seen commit from secrets:list (AC1)', async () => {
    bridge();
    const { wrapper } = mountView();
    const tab = () => wrapper.find('[data-test="dp-tab"][data-tab="secrets"]');
    await flushPromises();
    expect(tab().exists()).toBe(true);
    expect(tab().text()).toContain('Secrets');
    expect(tab().text()).toContain('2');
    await openSecrets(wrapper);
    expect(window.insight.secrets.list).toHaveBeenCalled();
    const r = rows(wrapper);
    expect(r).toHaveLength(2);
    const t = r[0].text();
    expect(t).toContain('AWS access key ID');
    expect(t).toContain('config/app.env:3');
    expect(t).toContain('AKIA************MPLE');
    expect(t).toContain('bbbbbbb');
    expect(t).toContain('Add deploy config');
    expect(r[1].text()).toContain('src/db.js:12');
    expect(r[1].text()).toContain('-');
    // the package table is not shown on the Secrets tab
    expect(wrapper.find('[data-test="dp-col"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('uses the CRITICAL tone for provider keys and WARNING for entropy-only hits (AC2)', async () => {
    bridge();
    const { wrapper } = mountView();
    await openSecrets(wrapper);
    const [p, e] = rows(wrapper).map((r) => r.find('[data-test="sc-sev"]'));
    expect(p.text()).toBe('CRITICAL');
    expect(p.classes()).toContain('om-tone-red');
    expect(e.text()).toBe('WARNING');
    expect(e.classes()).toContain('om-tone-yellow');
    wrapper.unmount();
  });

  it('opens Files at the path and line when a row is clicked (AC3)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await openSecrets(wrapper);
    const spy = vi.spyOn(store, 'openFileAt');
    await rows(wrapper)[1].trigger('click');
    expect(spy).toHaveBeenCalledWith('src/db.js', 12, 12);
    expect(store.state.screen).toBe('file');
    expect(store.state.fsel).toBe('src/db.js');
    expect(store.state.fhl).toMatchObject({ startLine: 12, endLine: 12 });
    wrapper.unmount();
  });

  it('filters by severity pill and search', async () => {
    bridge();
    const { wrapper } = mountView();
    await openSecrets(wrapper);
    await wrapper.find('[data-test="sc-pill"][data-filter="warning"]').trigger('click');
    expect(rows(wrapper).map((r) => r.attributes('data-path'))).toEqual(['src/db.js']);
    await wrapper.find('[data-test="sc-pill"][data-filter="all"]').trigger('click');
    await wrapper.find('[data-test="sc-search"]').setValue('app.env');
    expect(rows(wrapper).map((r) => r.attributes('data-path'))).toEqual(['config/app.env']);
    wrapper.unmount();
  });

  it('explains when nothing was found (AC4)', async () => {
    bridge({ findings: [] });
    const { wrapper } = mountView();
    await openSecrets(wrapper);
    const empty = wrapper.find('[data-test="sc-empty"]');
    expect(empty.exists()).toBe(true);
    expect(empty.attributes('data-kind')).toBe('none');
    expect(empty.text()).toMatch(/No secrets found/i);
    expect(rows(wrapper)).toHaveLength(0);
    wrapper.unmount();
  });

  it('explains when the scan is turned off in Settings, and links there (AC4)', async () => {
    bridge({ findings: [], scan: false });
    const { wrapper, store } = mountView();
    await openSecrets(wrapper);
    const empty = wrapper.find('[data-test="sc-empty"]');
    expect(empty.attributes('data-kind')).toBe('off');
    expect(empty.text()).toMatch(/turned off/i);
    expect(empty.text()).toMatch(/Settings/);
    await empty.find('[data-test="sc-settings"]').trigger('click');
    expect(store.state.screen).toBe('settings');
    wrapper.unmount();
  });

  it('shows the Secrets tab even when the repo has no supported lockfiles', async () => {
    bridge({ lockfiles: false });
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="dp-empty"]').exists()).toBe(true);
    await openSecrets(wrapper);
    expect(wrapper.find('[data-test="dp-empty"]').exists()).toBe(false);
    expect(rows(wrapper)).toHaveLength(2);
    wrapper.unmount();
  });

  it('follows the Dependencies table pattern with design tokens (AC5)', async () => {
    bridge();
    const { wrapper } = mountView({ depTab: 'secrets' });
    await flushPromises();
    expect(wrapper.findAll('[data-test="sc-col"]').map((c) => c.text())).toEqual(['Severity', 'Rule', 'Location', 'Masked Preview', 'First Seen']);
    const html = wrapper.find('[data-test="sc-table"]').html();
    expect(html).toContain('var(--om-border)');
    expect(html).toContain('var(--font-mono)');
    expect(html).not.toMatch(/#[0-9a-f]{6}\b/i);
    wrapper.unmount();
  });
});
