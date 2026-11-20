// @vitest-environment happy-dom
// Dependencies on real data (DEPHL-009, epic 8 FR-053): header counts, search,
// filter pills, column sorting, "Not checked", the Package Size "-", "Used In"
// links into Files ("-" without import data), the no-lockfiles empty state,
// no Prototype banner and the deleted mock.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import { nextTick } from 'vue';
import DepsView from '../../../src/renderer/views/DepsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import * as data from '../../../src/renderer/data/insightData.js';
import { labelIds, tipOf, expectScreenTips } from './screenMetricTips.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHA = 'd'.repeat(40);

const pkg = (over) => ({
  ecosystem: 'npm', package: 'x', version: '1.0.0', latestVersion: '1.0.0', isDirect: true, isDev: false,
  checkStatus: 'checked', isOutdated: false, majorBehind: 0, isDeprecated: false, license: 'MIT', licenseFlag: 'ok',
  advisoryCount: 0, maxSeverity: null, lockfiles: ['package-lock.json'], flags: [], ...over,
});

const ROWS = [
  pkg({ package: 'lodash', version: '4.17.20', latestVersion: '4.17.21', isOutdated: true, advisoryCount: 2, maxSeverity: 'critical', flags: ['vulnerable', 'outdated'] }),
  pkg({ package: 'express', version: '4.18.2', latestVersion: '5.1.0', isOutdated: true, majorBehind: 1, advisoryCount: 1, maxSeverity: 'high', flags: ['vulnerable', 'outdated', 'major_behind'] }),
  pkg({ package: 'gpl-thing', version: '2.0.0', license: 'GPL-3.0', licenseFlag: 'copyleft', isDirect: false, flags: ['license_issue'] }),
  pkg({ package: 'left-pad', version: '1.3.0', isDeprecated: true, flags: ['deprecated'] }),
  pkg({ package: 'zod', version: '3.22.4', latestVersion: '3.24.1', isOutdated: true, flags: ['outdated'] }),
  pkg({ package: 'offline-pkg', version: '0.1.0', checkStatus: 'not_checked', latestVersion: null, isOutdated: null, majorBehind: null, isDeprecated: null, license: null, licenseFlag: null, flags: ['not_checked'] }),
];

const SUMMARY = {
  commitSha: SHA, available: true,
  counts: { total: 6, direct: 5, dev: 0, vulnerable: 2, majorBehind: 1, outdated: 3, licenseIssues: 1, deprecated: 1, notChecked: 1, critical: 1, high: 1, moderate: 0, low: 0 },
};

const USAGE = {
  lodash: [{ path: 'src/a.js', imports: 2, line: 3, specifier: 'lodash' }, { path: 'src/b.js', imports: 1, line: 7, specifier: 'lodash/fp' }],
  express: [{ path: 'src/server.js', imports: 1, line: 1, specifier: 'express' }],
};

function bridge({ empty = false, imports = true } = {}) {
  window.insight = {
    dependencies: {
      summary: vi.fn(async () => (empty
        ? { commitSha: SHA, available: false, counts: { ...SUMMARY.counts, total: 0, direct: 0, vulnerable: 0, majorBehind: 0, outdated: 0, licenseIssues: 0, deprecated: 0, notChecked: 0, critical: 0, high: 0 } }
        : SUMMARY)),
      list: vi.fn(async () => ({ commitSha: SHA, filter: 'all', search: '', total: empty ? 0 : ROWS.length, shown: empty ? 0 : ROWS.length, rows: empty ? [] : ROWS })),
      advisories: vi.fn(async (t) => ({ commitSha: SHA, ...t, advisories: t.package === 'lodash'
        ? [{ id: 'GHSA-1', summary: 'Prototype pollution in zipObjectDeep', severity: 'critical', cvssScore: 9.8, publishedAt: null }]
        : [{ id: 'GHSA-2', summary: 'Open redirect', severity: 'high', cvssScore: 7.1, publishedAt: null }] })),
      usedIn: vi.fn(async (t) => ({ commitSha: SHA, ...t, importsAvailable: imports, files: imports ? (USAGE[t.package] ?? []) : [] })),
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

const names = (w) => w.findAll('[data-test="dp-row"]').map((r) => r.attributes('data-package'));
const row = (w, name) => w.find(`[data-test="dp-row"][data-package="${name}"]`);

describe('DepsView (real data)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('loads from the dependencies IPC queries (AC1)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(window.insight.dependencies.summary).toHaveBeenCalled();
    expect(window.insight.dependencies.list).toHaveBeenCalled();
    expect(window.insight.dependencies.usedIn).toHaveBeenCalled();
    expect(names(wrapper)).toHaveLength(6);
    expect(row(wrapper, 'lodash').text()).toContain('Prototype pollution in zipObjectDeep');
    wrapper.unmount();
  });

  it('shows the real header counts and filter pill counts (AC2)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const head = wrapper.find('[data-test="dp-head"]').text();
    expect(head).toMatch(/1\s*Critical/);
    expect(head).toMatch(/1\s*Warning/);
    expect(head).toMatch(/1\s*Major Behind/);
    expect(wrapper.find('[data-test="dp-sub"]').text()).toContain('package-lock.json');
    const pills = wrapper.findAll('[data-test="dp-pill"]');
    expect(pills.map((p) => p.attributes('data-filter'))).toEqual(['all', 'vuln', 'major', 'license', 'deprecated']);
    expect(pills.map((p) => p.find('[data-test="dp-pill-n"]').text())).toEqual(['6', '2', '1', '1', '1']);
    wrapper.unmount();
  });

  it('filters by pill and by search, and updates the shown count (AC2)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    const pill = (k) => wrapper.find(`[data-test="dp-pill"][data-filter="${k}"]`);
    await pill('vuln').trigger('click');
    expect(names(wrapper).sort()).toEqual(['express', 'lodash']);
    await pill('major').trigger('click');
    expect(names(wrapper)).toEqual(['express']);
    await pill('license').trigger('click');
    expect(names(wrapper)).toEqual(['gpl-thing']);
    await pill('deprecated').trigger('click');
    expect(names(wrapper)).toEqual(['left-pad']);
    await pill('all').trigger('click');
    await wrapper.find('[data-test="dp-search"]').setValue('LEFT');
    expect(store.state.depQ).toBe('LEFT');
    expect(names(wrapper)).toEqual(['left-pad']);
    expect(wrapper.find('[data-test="dp-shown"]').text()).toContain('1 shown');
    await wrapper.find('[data-test="dp-search"]').setValue('nothing-matches');
    expect(wrapper.find('[data-test="dp-nomatch"]').text()).toContain('No packages match this filter.');
    wrapper.unmount();
  });

  it('sorts by column and toggles the direction (AC2)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    // default: vulnerabilities, most severe first
    expect(names(wrapper).slice(0, 2)).toEqual(['lodash', 'express']);
    const col = (k) => wrapper.find(`[data-test="dp-col"][data-col="${k}"]`);
    await col('name').trigger('click');
    expect(names(wrapper)).toEqual(['express', 'gpl-thing', 'left-pad', 'lodash', 'offline-pkg', 'zod']);
    await col('name').trigger('click');
    expect(names(wrapper)).toEqual(['zod', 'offline-pkg', 'lodash', 'left-pad', 'gpl-thing', 'express']);
    await col('used').trigger('click');
    expect(names(wrapper)[0]).toBe('lodash');
    wrapper.unmount();
  });

  it('shows "Not checked" for not_checked packages and "-" for Package Size (AC3)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(row(wrapper, 'offline-pkg').find('[data-test="dp-status"]').text()).toBe('Not checked');
    expect(row(wrapper, 'lodash').find('[data-test="dp-status"]').text()).not.toBe('Not checked');
    for (const r of wrapper.findAll('[data-test="dp-row"]')) expect(r.find('[data-test="dp-size"]').text()).toBe('-');
    wrapper.unmount();
  });

  it('"Used In" opens the file view and shows "-" without import data (AC4)', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(row(wrapper, 'lodash').find('[data-test="dp-used"]').text()).toBe('2 files');
    const spy = vi.spyOn(store, 'openFileAt');
    await row(wrapper, 'lodash').find('[data-test="dp-used"]').trigger('click');
    const links = wrapper.findAll('[data-test="dp-used-file"]');
    expect(links.map((l) => l.text())).toEqual(['src/a.js', 'src/b.js']);
    await links[1].trigger('click');
    expect(spy).toHaveBeenCalledWith('src/b.js', 7, 7);
    expect(store.state.screen).toBe('file');
    wrapper.unmount();

    bridge({ imports: false });
    const again = mountView().wrapper;
    await flushPromises();
    for (const r of again.findAll('[data-test="dp-row"]')) expect(r.find('[data-test="dp-used"]').text()).toBe('-');
    again.unmount();
  });

  it('shows the empty state when the repo has no supported lockfiles (AC5)', async () => {
    bridge({ empty: true });
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="dp-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="dp-empty"]').text()).toMatch(/No supported lockfiles/i);
    expect(wrapper.findAll('[data-test="dp-row"]')).toHaveLength(0);
    wrapper.unmount();
  });

  it('renders without a bridge (no repository)', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="dp-unavailable"]').exists()).toBe(true);
    wrapper.unmount();
  });

  it('uses design tokens rather than the mock header numbers (AC7)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const html = wrapper.html();
    expect(html).toContain('var(--om-');
    expect(html).not.toContain('124 transitive');
    wrapper.unmount();
  });

  it('has no Prototype banner and the deps mock is deleted with no remaining imports (AC1, AC6)', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('.om-prototype-banner').exists()).toBe(false);
    wrapper.unmount();
    expect(fs.existsSync(path.join(ROOT, 'src/renderer/mock/screens/deps.js'))).toBe(false);
    expect(data.DEPS_VULN_RANK).toBeUndefined();
    expect(data.DEPS).toBeUndefined();
    const offenders = [];
    const walk = (dir) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (/\.(js|vue|cjs|mjs)$/.test(ent.name) && /mock\/screens\/deps/.test(fs.readFileSync(p, 'utf8'))) offenders.push(p);
      }
    };
    walk(path.join(ROOT, 'src'));
    expect(offenders).toEqual([]);
  });

  it('re-reads when the search is pre-set from Overview (depQ)', async () => {
    bridge();
    const { wrapper } = mountView({ depQ: 'zod' });
    await flushPromises();
    expect(names(wrapper)).toEqual(['zod']);
    await nextTick();
    wrapper.unmount();
  });
});

// HELP-005 (FR-148): the header counts, tab counts, filter pills and metric
// columns on Dependencies carry a MetricTip with their glossary id. The
// identity columns (package, versions) and the columns with no data in the
// schema (Size, Last Release) are not metrics and have none.
describe('DepsView metric tooltips (HELP-005)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('labels the header counts, tabs and filter pills', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="dp-count"]')).toEqual(['advisories', 'advisories', 'major_behind']);
    expect(tipOf(wrapper, 'major_behind').props('value')).toBe(1);
    expect(labelIds(wrapper, '[data-test="dp-tab"]')).toEqual(['package_count', 'secret_findings']);
    expect(labelIds(wrapper, '[data-test="dp-pill"]')).toEqual(['package_count', 'advisories', 'major_behind', 'license_flag', 'deprecated_packages']);
    wrapper.unmount();
  });

  it('labels the metric column headers of the package table', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="dp-col"]')).toEqual([null, null, null, 'major_behind', 'advisories', 'license_flag', null, null, 'used_in']);
    expectScreenTips(wrapper, 'deps', ['advisories', 'major_behind', 'package_count', 'secret_findings', 'license_flag', 'deprecated_packages', 'used_in']);
    // Sorting still works through the tooltip anchor.
    await wrapper.find('[data-test="dp-col"][data-col="used"]').trigger('click');
    wrapper.unmount();
  });

  it('labels the Severity column of the Secrets tab', async () => {
    bridge();
    window.insight.secrets = {
      list: async () => ({ commitSha: SHA, total: 1, counts: { critical: 1, warning: 0 }, findings: [
        { id: 1, ruleId: 'aws-access-key-id', ruleLabel: 'AWS access key ID', severity: 'provider', tone: 'critical', path: 'src/a.js', line: 3, maskedPreview: 'AKIA****', entropy: 3.7, firstSeen: null },
      ] }),
    };
    const { wrapper } = mountView({ depTab: 'secrets' });
    await flushPromises();
    expect(labelIds(wrapper, '[data-test="sc-col"]')).toEqual(['secret_findings', null, null, null, null]);
    expectScreenTips(wrapper, 'deps', ['advisories', 'major_behind', 'package_count', 'secret_findings']);
    wrapper.unmount();
  });
});
