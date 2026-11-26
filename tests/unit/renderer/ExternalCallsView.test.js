// @vitest-environment happy-dom
// EGRS-005 (epic 35 FR-197, §6): the External Service Calls screen. Stat
// strip, the lower-bound note with its "Why?" help link, the destinations
// table (flagged, the rest, a collapsed Expected section), the capability /
// when it runs / flagged filters, the row treatments, the detail panel, the
// Packages, Declared and Audit tabs, and the location keys. Data comes from the
// EGRS-004 egress:* bridge.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import ExternalCallsView from '../../../src/renderer/views/ExternalCallsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useHelpStore } from '../../../src/renderer/stores/helpStore.js';
import { LOCATION_KEYS } from '../../../src/renderer/stores/navHistory.js';

const dest = (over) => ({
  destinationKey: 'api.example.com', host: 'api.example.com', serviceLabel: null, capabilities: ['http'],
  siteCount: 1, runsWhen: ['user'], hasIdentityReads: false, isLocal: false, installedUnseen: false,
  package: null, confidence: 'confirmed', envNames: [], expected: false, flagged: false, reasons: [], ...over,
});

const DESTS = [
  dest({ destinationKey: 'api.github.com', host: 'api.github.com', serviceLabel: 'GitHub', siteCount: 4, expected: true }),
  dest({ destinationKey: 'o1.ingest.sentry.io', host: 'o1.ingest.sentry.io', serviceLabel: 'Sentry', capabilities: ['telemetry'], runsWhen: ['startup'], hasIdentityReads: true, flagged: true, reasons: ['start-up', 'telemetry', 'identity reads'], package: '@sentry/node' }),
  dest({ destinationKey: 'from UPDATE_URL', host: null, capabilities: ['update'], runsWhen: ['startup'], envNames: ['UPDATE_URL'], confidence: 'likely', flagged: true, reasons: ['start-up', 'update'] }),
  dest({ destinationKey: 'dynamic', host: null, capabilities: ['http'], runsWhen: ['background'], confidence: 'possible', siteCount: 3, flagged: true, reasons: ['background'] }),
  dest({ destinationKey: 'localhost', host: 'localhost', isLocal: true, runsWhen: ['unknown'] }),
  dest({ destinationKey: 'registry.npmjs.org', host: 'registry.npmjs.org', capabilities: ['http'], runsWhen: ['user'], siteCount: 2 }),
];

const CONTENT = Array.from({ length: 12 }, (_, i) => `const line${i + 1} = ${i + 1};`).join('\n');

const DETAIL = {
  ...DESTS[1],
  sites: [{
    path: 'src/sentry.js', line: 4, symbolId: null, capability: 'telemetry', package: '@sentry/node', api: 'Sentry.init',
    confidence: 'confirmed', runsWhen: 'startup', entryIds: ['main'], identityReads: ['os.hostname'],
    snippetRange: { startLine: 1, endLine: 12 },
    evidence: { source: 'literal', destinationKey: 'o1.ingest.sentry.io', envName: null, callPath: 'src/sentry.js', callLine: 4, literalCandidates: [{ path: 'src/sentry.js', line: 4, kind: 'url', value: 'https://o1.ingest.sentry.io', host: 'o1.ingest.sentry.io' }] },
  }],
  entryPoints: [{ entryId: 'main', kind: 'electron-main', label: 'Electron main', path: 'src/main.js', line: 1, symbolId: null }],
  identityReads: ['os.hostname'],
};

const STATS = { destinations: 6, callSites: 12, phoneHomeFlags: 3, telemetrySdks: 1, dynamicCount: 1, lastAudit: null };

const PACKAGES = [
  { ecosystem: 'npm', package: 'posthog-node', version: '3', isDirect: false, state: 'installed-but-unseen', siteCount: 0, serviceLabel: 'PostHog', capabilities: ['telemetry'], initPhonesHome: true },
  { ecosystem: 'npm', package: 'axios', version: '1', isDirect: true, state: 'used', siteCount: 3, serviceLabel: null, capabilities: ['http'], initPhonesHome: false },
];
const DECLARED = [
  { source: 'infra', name: 'postgres', path: 'compose.yml', line: 5, detail: { image: 'postgres:16' } },
  { source: 'csp', name: 'https://api.example.com', path: 'index.html', line: 7, detail: {} },
  { source: 'env_name', name: 'API_URL', path: 'src/a.js', line: 3, detail: {} },
];

function bridge() {
  window.insight = {
    egress: {
      stats: vi.fn(async () => STATS),
      destinations: vi.fn(async () => DESTS),
      destination: vi.fn(async (key) => (key === DETAIL.destinationKey ? DETAIL : null)),
      packages: vi.fn(async () => PACKAGES),
      declared: vi.fn(async () => DECLARED),
    },
    files: { content: vi.fn(async (p) => ({ path: p, language: 'javascript', content: CONTENT, isBinary: false })) },
  };
}

function mountView(state) {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  store.setState({ screen: 'external', ...(state || {}) });
  const wrapper = mount(ExternalCallsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store, help: useHelpStore(pinia) };
}

const rowKeys = (w, section) => w.findAll(`[data-test="eg-section"][data-section="${section}"] [data-test="eg-row"]`).map((r) => r.attributes('data-key'));
const row = (w, key) => w.find(`[data-test="eg-row"][data-key="${key}"]`);
const select = async (w, name, value) => {
  await w.find(`[data-test="eg-filter"][data-filter="${name}"]`).setValue(value);
  await flushPromises();
};

afterEach(() => { delete window.insight; });

describe('External Service Calls: stat strip and lower-bound note', () => {
  it('shows destinations, call sites, phone-home flags, telemetry SDKs, dynamic and the last audit', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const stats = wrapper.findAll('[data-test="eg-stat"]');
    expect(stats.map((s) => s.attributes('data-k'))).toEqual(['destinations', 'callSites', 'phoneHomeFlags', 'telemetrySdks', 'dynamic', 'lastAudit']);
    expect(stats.map((s) => s.find('[data-test="eg-stat-v"]').text())).toEqual(['6', '12', '3', '1', '1', 'never']);
  });

  it('puts one muted lower-bound line under the strip with a Why? link that opens the help', async () => {
    bridge();
    const { wrapper, help } = mountView();
    await flushPromises();
    const note = wrapper.get('[data-test="eg-lower-bound"]');
    expect(note.text()).toMatch(/lower bound/i);
    expect(note.attributes('style')).toContain('var(--om-text-muted)');
    expect(wrapper.get('[data-test="eg-strip"]').element.compareDocumentPosition(note.element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(help.open).toBe(false);
    await note.get('[data-test="eg-why"]').trigger('click');
    expect(help.open).toBe(true);
    expect(help.tab).toBe('about');
    // EGRS-009: it opens the help's lower-bound question, not just the panel.
    expect(help.focus).toMatchObject({ section: 'Common questions', question: 'Why is this a lower bound?' });
  });
});

describe('External Service Calls: destinations table', () => {
  it('lists flagged rows first, then the rest, then a collapsed Expected section', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const sections = wrapper.findAll('[data-test="eg-section"]').map((s) => s.attributes('data-section'));
    expect(sections).toEqual(['flagged', 'rest', 'expected']);
    expect(rowKeys(wrapper, 'flagged')).toEqual(['dynamic', 'from UPDATE_URL', 'o1.ingest.sentry.io']);
    expect(rowKeys(wrapper, 'rest')).toEqual(['registry.npmjs.org', 'localhost']);
    expect(rowKeys(wrapper, 'expected')).toEqual([]);
    const toggle = wrapper.get('[data-test="eg-expected-toggle"]');
    expect(toggle.text()).toContain('Expected (1)');
    await toggle.trigger('click');
    expect(rowKeys(wrapper, 'expected')).toEqual(['api.github.com']);
  });

  it('has the destination, capabilities, sites, when it runs, confidence and flags columns', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.findAll('[data-test="eg-col"]').map((c) => c.attributes('data-col'))).toEqual(['destination', 'capabilities', 'sites', 'when', 'confidence', 'flags']);
    const sentry = row(wrapper, 'o1.ingest.sentry.io');
    expect(sentry.get('[data-test="eg-name"]').text()).toBe('o1.ingest.sentry.io');
    expect(sentry.get('[data-test="eg-service"]').text()).toBe('Sentry');
    expect(sentry.findAll('[data-test="eg-cap"]').map((c) => c.text())).toEqual(['telemetry']);
    expect(sentry.get('[data-test="eg-sites"]').text()).toBe('1');
    expect(sentry.get('[data-test="eg-conf"]').text()).toBe('confirmed');
  });

  it('marks flagged rows with the warning icon and reason chips, and badges when each runs', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    const sentry = row(wrapper, 'o1.ingest.sentry.io');
    const icon = sentry.get('[data-test="eg-flag-icon"]');
    expect(icon.classes()).toContain('mdi-alert-outline');
    expect(icon.attributes('style')).toContain('var(--om-warning)');
    expect(sentry.findAll('[data-test="eg-reason"]').map((c) => c.text())).toEqual(['start-up', 'telemetry', 'identity reads']);
    expect(row(wrapper, 'registry.npmjs.org').find('[data-test="eg-flag-icon"]').exists()).toBe(false);
    const tone = (key) => row(wrapper, key).get('[data-test="eg-when"]').classes().find((c) => c.startsWith('om-tone-'));
    expect(tone('o1.ingest.sentry.io')).toBe('om-tone-orange');
    expect(tone('dynamic')).toBe('om-tone-yellow');
    expect(tone('registry.npmjs.org')).toBe('om-tone-blue');
    expect(tone('localhost')).toBe('om-tone-neutral');
  });

  it('mutes possible rows and shows local, dynamic and from-X destination names', async () => {
    bridge();
    const { wrapper } = mountView();
    await flushPromises();
    expect(row(wrapper, 'dynamic').attributes('data-muted')).toBe('true');
    expect(row(wrapper, 'o1.ingest.sentry.io').attributes('data-muted')).toBe('false');
    expect(row(wrapper, 'localhost').find('[data-test="eg-local"]').text()).toBe('local');
    expect(row(wrapper, 'registry.npmjs.org').find('[data-test="eg-local"]').exists()).toBe(false);
    const dyn = row(wrapper, 'dynamic').get('[data-test="eg-name"]');
    expect(dyn.text()).toBe('dynamic');
    expect(dyn.attributes('style')).toContain('italic');
    const env = row(wrapper, 'from UPDATE_URL').get('[data-test="eg-name"]');
    expect(env.text()).toBe('from UPDATE_URL');
    expect(env.get('code').attributes('style')).toContain('var(--font-mono)');
  });

  it('filters by capability, when it runs and flagged', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await select(wrapper, 'capability', 'update');
    expect(wrapper.findAll('[data-test="eg-row"]').map((r) => r.attributes('data-key'))).toEqual(['from UPDATE_URL']);
    expect(store.state.egF).toMatchObject({ capability: 'update' });
    await select(wrapper, 'capability', '');
    await select(wrapper, 'runsWhen', 'background');
    expect(wrapper.findAll('[data-test="eg-row"]').map((r) => r.attributes('data-key'))).toEqual(['dynamic']);
    await select(wrapper, 'runsWhen', '');
    await select(wrapper, 'flagged', 'unflagged');
    expect(rowKeys(wrapper, 'flagged')).toEqual([]);
    expect(rowKeys(wrapper, 'rest')).toEqual(['registry.npmjs.org', 'localhost']);
    await select(wrapper, 'flagged', 'flagged');
    expect(wrapper.find('[data-test="eg-section"][data-section="rest"]').exists()).toBe(false);
    expect(rowKeys(wrapper, 'flagged')).toHaveLength(3);
  });
});

describe('External Service Calls: detail panel', () => {
  it('shows call sites with snippets and Open in Files, evidence, entry points, identity reads and reasons', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    await row(wrapper, 'o1.ingest.sentry.io').trigger('click');
    await flushPromises();
    expect(store.state.egSel).toBe('o1.ingest.sentry.io');
    expect(window.insight.egress.destination).toHaveBeenCalledWith('o1.ingest.sentry.io');
    const d = wrapper.get('[data-test="eg-detail"]');
    const site = d.get('[data-test="eg-site"]');
    expect(site.text()).toContain('src/sentry.js:4');
    expect(site.text()).toContain('Sentry.init');
    expect(site.findAll('[data-test="eg-code-line"]').find((l) => l.attributes('data-hit') === 'true').attributes('data-n')).toBe('4');
    expect(d.get('[data-test="eg-evidence"]').text()).toBe('literal at src/sentry.js:4');
    expect(d.get('[data-test="eg-entry"]').text()).toContain('Electron main');
    expect(d.get('[data-test="eg-identity"]').text()).toBe('reads os.hostname()');
    expect(d.findAll('[data-test="eg-detail-reason"]').map((c) => c.text())).toEqual(['start-up', 'telemetry', 'identity reads']);
    const mark = d.get('[data-test="eg-mark-expected"]');
    const explain = d.get('[data-test="eg-explain"]');
    expect(mark.attributes('disabled')).toBeUndefined(); // enabled by EGRS-006
    // Explain is live since EGRS-007 (tests/unit/renderer/egressExplain.test.js).
    expect(explain.attributes('disabled')).toBeUndefined();
    await site.get('[data-test="eg-site-open"]').trigger('click');
    expect(store.scr).toBe('file');
    expect(store.state.fsel).toBe('src/sentry.js');
    expect(store.state.fhl).toMatchObject({ startLine: 4, endLine: 4 });
  });

  it('restores the selected destination from location state', async () => {
    bridge();
    const { wrapper } = mountView({ egSel: 'o1.ingest.sentry.io' });
    await flushPromises();
    expect(wrapper.find('[data-test="eg-detail"]').exists()).toBe(true);
  });
});

describe('External Service Calls: tabs', () => {
  it('lists network-capable packages with used / installed-but-unseen', async () => {
    bridge();
    const { wrapper, store } = mountView();
    await flushPromises();
    expect(wrapper.findAll('[data-test="eg-tab"]').map((t) => t.attributes('data-tab'))).toEqual(['destinations', 'packages', 'declared', 'audit']);
    await wrapper.get('[data-test="eg-tab"][data-tab="packages"]').trigger('click');
    await flushPromises();
    expect(store.state.egTab).toBe('packages');
    const pk = wrapper.findAll('[data-test="eg-pkg-row"]');
    expect(pk.map((r) => r.attributes('data-pkg'))).toEqual(['axios', 'posthog-node']);
    expect(pk[0].get('[data-test="eg-pkg-state"]').text()).toBe('used');
    expect(pk[1].get('[data-test="eg-pkg-state"]').text()).toBe('installed, unseen');
  });

  it('lists declared services, CSP entries and endpoint-like env names', async () => {
    bridge();
    const { wrapper } = mountView({ egTab: 'declared' });
    await flushPromises();
    const groups = wrapper.findAll('[data-test="eg-declared-group"]');
    expect(groups.map((g) => g.attributes('data-source'))).toEqual(['infra', 'csp', 'env_name']);
    expect(groups[0].text()).toContain('postgres');
    expect(groups[1].text()).toContain('https://api.example.com');
    expect(groups[2].text()).toContain('API_URL');
  });

  it('has an Audit tab placeholder', async () => {
    bridge();
    const { wrapper } = mountView({ egTab: 'audit' });
    await flushPromises();
    expect(wrapper.find('[data-test="eg-audit"]').exists()).toBe(true);
  });

  it('records the selected destination and tab in the navigation-history location key', () => {
    expect(LOCATION_KEYS.external).toEqual(expect.arrayContaining(['egSel', 'egTab']));
  });
});

describe('External Service Calls: unavailable', () => {
  it('says so without a bridge', async () => {
    const { wrapper } = mountView();
    await flushPromises();
    expect(wrapper.find('[data-test="eg-unavailable"]').exists()).toBe(true);
  });
});
