// @vitest-environment happy-dom
// DEPFX-001 (epic 52 FR-257): the Dependencies screen states how many
// lockfiles under test folders were not counted when the number is non-zero,
// both with packages listed and when no lockfile was counted at all; zero
// shows nothing.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import DepsView from '../../../src/renderer/views/DepsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'f'.repeat(40);

const ROW = {
  ecosystem: 'npm', package: 'vue', version: '3.5.0', latestVersion: '3.5.0', isDirect: true, isDev: false,
  checkStatus: 'checked', registryStatus: 'checked', isOutdated: false, majorBehind: 0, isDeprecated: false,
  license: 'MIT', licenseFlag: 'ok', advisoryCount: 0, maxSeverity: null, lockfiles: ['package-lock.json'], flags: [],
};

const counts = (over) => ({
  total: 1, direct: 1, dev: 0, vulnerable: 0, majorBehind: 0, outdated: 0, licenseIssues: 0, deprecated: 0, notChecked: 0,
  registryNotChecked: 0, registryNotCheckedDirect: 0, critical: 0, high: 0, moderate: 0, low: 0, testLockfilesSkipped: 0, ...over,
});

describe('DepsView test lockfile notice (DEPFX-001)', () => {
  afterEach(() => {
    delete window.insight;
  });

  function mountWith(c, rows = [ROW]) {
    window.insight = {
      dependencies: {
        summary: vi.fn(async () => ({ commitSha: SHA, available: rows.length > 0, counts: c })),
        list: vi.fn(async () => ({ commitSha: SHA, filter: 'all', search: '', total: rows.length, shown: rows.length, rows })),
        advisories: vi.fn(async (t) => ({ commitSha: SHA, ...t, advisories: [] })),
        usedIn: vi.fn(async (t) => ({ commitSha: SHA, ...t, importsAvailable: false, files: [] })),
      },
    };
    const pinia = createPinia();
    useInsightStore(pinia);
    return mount(DepsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  }

  it('shows the count above the package table when non-zero', async () => {
    const wrapper = mountWith(counts({ testLockfilesSkipped: 3 }));
    await flushPromises();
    expect(wrapper.find('[data-test="dp-test-lockfiles"]').text()).toBe('3 lockfiles under test folders not counted');
    wrapper.unmount();
  });

  it('shows nothing when no lockfile was left out', async () => {
    const wrapper = mountWith(counts({ testLockfilesSkipped: 0 }));
    await flushPromises();
    expect(wrapper.find('[data-test="dp-test-lockfiles"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it('names the count on the empty screen when every lockfile was test data', async () => {
    const wrapper = mountWith(counts({ total: 0, direct: 0, testLockfilesSkipped: 1 }), []);
    await flushPromises();
    expect(wrapper.find('[data-test="dp-empty"]').exists()).toBe(true);
    expect(wrapper.find('[data-test="dp-test-lockfiles"]').text()).toBe('1 lockfile under test folders not counted.');
    wrapper.unmount();
  });
});
