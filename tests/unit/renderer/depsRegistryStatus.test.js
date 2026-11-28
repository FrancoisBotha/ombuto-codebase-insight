// @vitest-environment happy-dom
// DEPCK-005 (epic 47 FR-232, FR-233): the Dependencies screen and the Overview
// dependency tooltip show the registry status. A registry-unchecked package
// reads "Registry not checked" in the Latest column with no outdated, licence
// or deprecated pill; the subtitle states both check counts; a "Registry not
// checked" pill lists those packages; a one-line notice explains the gap; the
// default sort puts direct dependencies first within each severity group.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import DepsView from '../../../src/renderer/views/DepsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import {
  depRow, depStatus, depSubtitle, depPills, depRegistryNotice, filterDeps, sortDeps, REGISTRY_NOT_CHECKED,
} from '../../../src/renderer/lib/depsModel.js';
import { subscoreRows } from '../../../src/renderer/lib/overviewModel.js';

const SHA = 'e'.repeat(40);

const pkg = (over) => ({
  ecosystem: 'npm', package: 'x', version: '1.0.0', latestVersion: '1.0.0', isDirect: true, isDev: false,
  checkStatus: 'checked', registryStatus: 'checked', isOutdated: false, majorBehind: 0, isDeprecated: false,
  license: 'MIT', licenseFlag: 'ok', advisoryCount: 0, maxSeverity: null, lockfiles: ['package-lock.json'], flags: [], ...over,
});

const unchecked = (over) => pkg({
  registryStatus: 'not_checked', latestVersion: null, isOutdated: null, majorBehind: null, isDeprecated: null,
  license: null, licenseFlag: null, flags: ['registry_not_checked'], ...over,
});

describe('depsModel registry status (DEPCK-005)', () => {
  it('shows "Registry not checked" in Latest and no outdated, licence or deprecated pill (AC1)', () => {
    expect(REGISTRY_NOT_CHECKED).toBe('Registry not checked');
    const r = depRow(unchecked({ package: 'react' }));
    expect(r.latest).toBe('Registry not checked');
    expect(r.licNote).toBe('');
    expect(['deprecated', 'major', 'minor', 'patch', 'current']).not.toContain(r.status.k);
    expect(r.status.l).not.toMatch(/behind|deprecated|up to date/i);
    // Stale registry values in the row are never shown as a pill.
    const stale = depRow(pkg({ registryStatus: 'not_checked', isDeprecated: true, majorBehind: 2, isOutdated: true, licenseFlag: 'copyleft' }));
    expect(stale.latest).toBe('Registry not checked');
    expect(['deprecated', 'major', 'minor', 'patch', 'current']).not.toContain(stale.status.k);
    expect(stale.licNote).toBe('');
    // A checked package is unchanged.
    expect(depStatus(pkg({ isOutdated: true, majorBehind: 1, latestVersion: '2.0.0' })).k).toBe('major');
    expect(depRow(pkg({ latestVersion: '1.2.0' })).latest).toBe('1.2.0');
  });

  it('states both counts in the subtitle and offers a "Registry not checked" pill (AC2)', () => {
    const summary = { counts: { total: 10, direct: 4, notChecked: 2, registryNotChecked: 3, registryNotCheckedDirect: 1 } };
    const sub = depSubtitle(summary, [pkg({})]);
    expect(sub).toContain('2 not checked for advisories');
    expect(sub).toContain('3 not checked against the registry');
    const zero = depSubtitle({ counts: { total: 1, direct: 1, notChecked: 0, registryNotChecked: 0 } }, []);
    expect(zero).toContain('0 not checked for advisories');
    expect(zero).toContain('0 not checked against the registry');

    const pill = depPills(summary, 'all').find((p) => p.l === 'Registry not checked');
    expect(pill).toMatchObject({ n: 3 });
    const rows = [depRow(unchecked({ package: 'a' })), depRow(pkg({ package: 'b' }))];
    expect(filterDeps(rows, pill.k, '').map((r) => r.name)).toEqual(['a']);
  });

  it('explains the gap in one line only when the registry count is above zero (AC3)', () => {
    expect(depRegistryNotice({ counts: { registryNotChecked: 0 } })).toBe('');
    expect(depRegistryNotice(null)).toBe('');
    const n = depRegistryNotice({ counts: { registryNotChecked: 5, registryNotCheckedDirect: 2 } });
    expect(n).toMatch(/5 packages/);
    expect(n).toMatch(/ran out of time or was unavailable/);
    expect(n).toMatch(/next analysis continues/i);
    expect(n).not.toContain('\n');
  });

  it('lists direct dependencies before transitive ones within each severity group by default (AC4)', () => {
    const rows = [
      pkg({ package: 'hi-trans', isDirect: false, advisoryCount: 5, maxSeverity: 'high', flags: ['vulnerable'] }),
      pkg({ package: 'hi-direct', isDirect: true, advisoryCount: 1, maxSeverity: 'high', flags: ['vulnerable'] }),
      pkg({ package: 'crit-trans', isDirect: false, advisoryCount: 1, maxSeverity: 'critical', flags: ['vulnerable'] }),
      pkg({ package: 'none-trans', isDirect: false }),
      pkg({ package: 'none-direct', isDirect: true }),
    ].map((r) => depRow(r));
    expect(sortDeps(rows, 'vulns', -1).map((r) => r.name)).toEqual(['crit-trans', 'hi-direct', 'hi-trans', 'none-direct', 'none-trans']);
  });
});

describe('Overview dependency tooltip (DEPCK-005 AC5)', () => {
  it('mentions the registry count when above zero', () => {
    const [deps, clean, other] = subscoreRows([
      { key: 'dependencies', label: 'Dependencies', status: 'analysed', score: 80, tone: 'green', detail: { not_checked: 0, registry_not_checked: 7, registry_not_checked_direct: 2 } },
      { key: 'dependencies', label: 'Dependencies', status: 'analysed', score: 90, tone: 'green', detail: { not_checked: 0, registry_not_checked: 0, registry_not_checked_direct: 0 } },
      { key: 'quality', label: 'Quality', status: 'analysed', score: 70, tone: 'yellow', detail: { registry_not_checked: 3 } },
    ]);
    expect(deps.note).toMatch(/7 packages not checked against the registry/);
    expect(deps.note).toMatch(/2 direct/);
    expect(clean.note).toBe('');
    expect(other.note).toBe('');
  });
});

describe('DepsView registry status (DEPCK-005)', () => {
  afterEach(() => {
    delete window.insight;
  });

  const ROWS = [
    pkg({ package: 'react', version: '18.2.0', latestVersion: '19.1.0', isOutdated: true, majorBehind: 1, flags: ['outdated', 'major_behind'] }),
    unchecked({ package: 'vite', version: '5.0.0' }),
    unchecked({ package: 'tiny-dep', version: '0.1.0', isDirect: false }),
  ];
  const SUMMARY = {
    commitSha: SHA, available: true,
    counts: { total: 3, direct: 2, dev: 0, vulnerable: 0, majorBehind: 1, outdated: 1, licenseIssues: 0, deprecated: 0, notChecked: 0, registryNotChecked: 2, registryNotCheckedDirect: 1, critical: 0, high: 0, moderate: 0, low: 0 },
  };

  function mountWith(summary = SUMMARY) {
    window.insight = {
      dependencies: {
        summary: vi.fn(async () => summary),
        list: vi.fn(async () => ({ commitSha: SHA, filter: 'all', search: '', total: ROWS.length, shown: ROWS.length, rows: ROWS })),
        advisories: vi.fn(async (t) => ({ commitSha: SHA, ...t, advisories: [] })),
        usedIn: vi.fn(async (t) => ({ commitSha: SHA, ...t, importsAvailable: false, files: [] })),
      },
    };
    const pinia = createPinia();
    useInsightStore(pinia);
    return mount(DepsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  }
  const row = (w, name) => w.find(`[data-test="dp-row"][data-package="${name}"]`);
  const names = (w) => w.findAll('[data-test="dp-row"]').map((r) => r.attributes('data-package'));

  it('renders the Latest text, subtitle, pill and notice', async () => {
    const wrapper = mountWith();
    await flushPromises();
    expect(row(wrapper, 'vite').find('[data-test="dp-latest"]').text()).toBe('Registry not checked');
    expect(row(wrapper, 'react').find('[data-test="dp-latest"]').text()).toBe('19.1.0');
    expect(row(wrapper, 'vite').find('[data-test="dp-status"]').text()).not.toMatch(/behind|deprecated|up to date/i);
    const sub = wrapper.find('[data-test="dp-sub"]').text();
    expect(sub).toContain('0 not checked for advisories');
    expect(sub).toContain('2 not checked against the registry');
    expect(wrapper.find('[data-test="dp-registry-notice"]').text()).toMatch(/ran out of time or was unavailable/);
    const pill = wrapper.find('[data-test="dp-pill"][data-filter="registry"]');
    expect(pill.text()).toContain('Registry not checked');
    await pill.trigger('click');
    expect(names(wrapper).sort()).toEqual(['tiny-dep', 'vite']);
    wrapper.unmount();
  });

  it('shows no notice when every package was registry-checked', async () => {
    const wrapper = mountWith({ ...SUMMARY, counts: { ...SUMMARY.counts, registryNotChecked: 0, registryNotCheckedDirect: 0 } });
    await flushPromises();
    expect(wrapper.find('[data-test="dp-registry-notice"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
