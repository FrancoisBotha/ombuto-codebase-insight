// @vitest-environment happy-dom
// EGRS-006 (epic 35 §3 "Expected services", note 6): Mark as expected on a
// destination, un-marking, and the Repository Settings "Expected external
// services" card. The allowlist lives in main (EGRS-004); flags are computed at
// query time, so the fake bridge recomputes `expected` / `flagged` from its
// saved entries on every egress:destinations call, as main does.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ExternalCallsView from '../../../src/renderer/views/ExternalCallsView.vue';
import RepoSettingsView from '../../../src/renderer/views/RepoSettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { parseExpectedInput, expectedEntryFor, matchingEntries } from '../../../src/renderer/lib/egressModel.js';

const ALPHA = { path: 'C:\\dev\\alpha', repoId: 'ra', name: 'alpha', headSha: 'aaaaaaa1111', branch: 'main' };

const BASE = [
  { destinationKey: 'o1.ingest.sentry.io', host: 'o1.ingest.sentry.io', serviceLabel: 'Sentry', capabilities: ['telemetry'], siteCount: 2, runsWhen: ['startup'], envNames: [], confidence: 'confirmed', reasons: ['start-up', 'telemetry'] },
  { destinationKey: 'from UPDATE_URL', host: null, capabilities: ['update'], siteCount: 1, runsWhen: ['startup'], envNames: ['UPDATE_URL'], confidence: 'likely', reasons: ['start-up', 'update'] },
  { destinationKey: 's3.amazonaws.com', host: 's3.amazonaws.com', capabilities: ['http'], siteCount: 1, runsWhen: ['background'], envNames: [], confidence: 'confirmed', reasons: ['background'] },
];

function isExpected(d, entries) {
  const h = d.host?.toLowerCase();
  return entries.some((e) => e.kind === 'env' ? d.envNames.includes(e.value)
    : h && (e.value.startsWith('*.') ? h.endsWith(e.value.slice(1)) : h === e.value));
}

function makeBridge(initial = []) {
  const state = { entries: initial.map((e) => ({ ...e })) };
  const view = () => BASE.map((d) => {
    const expected = isExpected(d, state.entries);
    return { ...d, isLocal: false, installedUnseen: false, hasIdentityReads: false, package: null, expected, flagged: !expected, reasons: expected ? [] : d.reasons };
  });
  window.insight = {
    state,
    egress: {
      stats: vi.fn(async () => ({ destinations: 3, callSites: 4, phoneHomeFlags: view().filter((d) => d.flagged).length, telemetrySdks: 0, dynamicCount: 0, lastAudit: null })),
      destinations: vi.fn(async () => view()),
      destination: vi.fn(async (key) => {
        const d = view().find((x) => x.destinationKey === key);
        return d ? { ...d, sites: [], entryPoints: [], identityReads: [] } : null;
      }),
      packages: vi.fn(async () => []),
      declared: vi.fn(async () => []),
      allowlist: vi.fn(async () => state.entries.map((e) => ({ ...e }))),
      addExpected: vi.fn(async (entry) => {
        if (!state.entries.some((e) => e.kind === entry.kind && e.value === entry.value)) state.entries.push({ ...entry });
        return { ok: true, entries: state.entries.map((e) => ({ ...e })) };
      }),
      removeExpected: vi.fn(async (entry) => {
        state.entries = state.entries.filter((e) => !(e.kind === entry.kind && e.value === entry.value));
        return { ok: true, entries: state.entries.map((e) => ({ ...e })) };
      }),
    },
    files: { content: vi.fn(async () => null) },
    repo: { refresh: vi.fn(async () => ({ ok: true, repo: ALPHA })), info: vi.fn(async () => null) },
    overview: { summary: vi.fn(async () => null) },
    settings: {
      exclusions: vi.fn(async () => ({ patterns: [], applied: [], excludedFiles: 0, pending: false })),
      ownershipRisks: vi.fn(async () => 'auto'),
      entryPoints: vi.fn(async () => ({ entries: [], pending: false })),
      securitySuppressions: vi.fn(async () => ({ rules: [] })),
    },
  };
  return window.insight;
}

let pinia;
const wrappers = [];
const opts = () => ({ global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });

function mountCalls(state) {
  useRepoStore().repo = ALPHA;
  const store = useInsightStore();
  store.setState({ screen: 'external', ...(state || {}) });
  const w = mount(ExternalCallsView, opts());
  wrappers.push(w);
  return { w, store };
}
function mountSettings() {
  useRepoStore().repo = ALPHA;
  useInsightStore().openRepoSettings();
  const w = mount(RepoSettingsView, opts());
  wrappers.push(w);
  return w;
}

const keys = (w, section) => w.findAll(`[data-test="eg-section"][data-section="${section}"] [data-test="eg-row"]`).map((r) => r.attributes('data-key'));
const openExpected = async (w) => {
  const t = w.find('[data-test="eg-expected-toggle"]');
  if (t.exists() && t.attributes('aria-expanded') !== 'true') await t.trigger('click');
};
const entries = (w) => w.findAll('[data-expected-service]').map((r) => `${r.attributes('data-kind')}:${r.attributes('data-value')}`);
async function addInCard(w, text) {
  await w.get('[data-expected-service-input]').setValue(text);
  await w.get('[data-expected-service-add]').trigger('click');
  await flushPromises();
}

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
});
afterEach(() => {
  while (wrappers.length) wrappers.pop().unmount();
  delete window.insight;
});

describe('expected-services helpers (egressModel)', () => {
  it('parses host patterns and env var names, and rejects invalid patterns', () => {
    expect(parseExpectedInput(' *.AmazonAWS.com ')).toEqual({ ok: true, entry: { kind: 'host', value: '*.amazonaws.com' } });
    expect(parseExpectedInput('api.github.com')).toEqual({ ok: true, entry: { kind: 'host', value: 'api.github.com' } });
    expect(parseExpectedInput('localhost')).toEqual({ ok: true, entry: { kind: 'host', value: 'localhost' } });
    expect(parseExpectedInput('127.0.0.1')).toEqual({ ok: true, entry: { kind: 'host', value: '127.0.0.1' } });
    expect(parseExpectedInput('UPDATE_URL')).toEqual({ ok: true, entry: { kind: 'env', value: 'UPDATE_URL' } });
    for (const bad of ['', 'https://api.github.com/x', 'a..b', '*.', 'foo bar', '*.*.com', '-bad.com', 'api.github.com/x', '9VAR_']) {
      const r = parseExpectedInput(bad);
      expect(r.ok, bad).toBe(false);
      expect(r.message, bad).toBeTruthy();
    }
  });

  it('chooses the host, or the env var name for "from X" destinations, and none for dynamic', () => {
    expect(expectedEntryFor({ destinationKey: 'api.x.com', host: 'API.x.com', envNames: [] })).toEqual({ kind: 'host', value: 'api.x.com' });
    expect(expectedEntryFor({ destinationKey: 'from UPDATE_URL', host: null, envNames: ['UPDATE_URL'] })).toEqual({ kind: 'env', value: 'UPDATE_URL' });
    expect(expectedEntryFor({ destinationKey: 'dynamic', host: null, envNames: [] })).toBeNull();
  });

  it('finds the entries that make a destination expected, wildcards included', () => {
    const list = [{ kind: 'host', value: '*.amazonaws.com' }, { kind: 'host', value: 'other.com' }, { kind: 'env', value: 'UPDATE_URL' }];
    expect(matchingEntries({ host: 's3.amazonaws.com', envNames: [] }, list)).toEqual([list[0]]);
    expect(matchingEntries({ host: null, envNames: ['UPDATE_URL'] }, list)).toEqual([list[2]]);
    expect(matchingEntries({ host: 'amazonaws.com', envNames: [] }, list)).toEqual([]);
  });
});

describe('External Service Calls → Mark as expected (EGRS-006)', () => {
  it('marks a host as expected via IPC; the row moves to Expected and its flags clear without a re-run', async () => {
    const b = makeBridge();
    const { w } = mountCalls({ egSel: 'o1.ingest.sentry.io' });
    await flushPromises();
    expect(keys(w, 'flagged')).toContain('o1.ingest.sentry.io');
    const mark = w.get('[data-test="eg-mark-expected"]');
    expect(mark.attributes('disabled')).toBeUndefined();
    await mark.trigger('click');
    await flushPromises();
    expect(b.egress.addExpected).toHaveBeenCalledWith({ kind: 'host', value: 'o1.ingest.sentry.io' });
    expect(b.repo.refresh).not.toHaveBeenCalled();
    expect(keys(w, 'flagged')).not.toContain('o1.ingest.sentry.io');
    await openExpected(w);
    expect(keys(w, 'expected')).toContain('o1.ingest.sentry.io');
    const row = w.get('[data-test="eg-row"][data-key="o1.ingest.sentry.io"]');
    expect(row.findAll('[data-test="eg-reason"]')).toHaveLength(0);
    expect(row.find('[data-test="eg-flag-icon"]').exists()).toBe(false);
    expect(w.findAll('[data-test="eg-detail-reason"]')).toHaveLength(0);
    expect(w.get('[data-test="eg-stat"][data-k="phoneHomeFlags"]').text()).toContain('2');
  });

  it('marks a "from X" destination by its env var name', async () => {
    const b = makeBridge();
    const { w } = mountCalls({ egSel: 'from UPDATE_URL' });
    await flushPromises();
    await w.get('[data-test="eg-mark-expected"]').trigger('click');
    await flushPromises();
    expect(b.egress.addExpected).toHaveBeenCalledWith({ kind: 'env', value: 'UPDATE_URL' });
    await openExpected(w);
    expect(keys(w, 'expected')).toEqual(['from UPDATE_URL']);
  });

  it('un-marks an expected row: removes the matching entry and restores the flags', async () => {
    const b = makeBridge([{ kind: 'host', value: '*.amazonaws.com' }]);
    const { w } = mountCalls();
    await flushPromises();
    await openExpected(w);
    expect(keys(w, 'expected')).toEqual(['s3.amazonaws.com']);
    const unmark = w.get('[data-test="eg-row"][data-key="s3.amazonaws.com"] [data-test="eg-unmark"]');
    await unmark.trigger('click');
    await flushPromises();
    expect(b.egress.removeExpected).toHaveBeenCalledWith({ kind: 'host', value: '*.amazonaws.com' });
    expect(keys(w, 'flagged')).toContain('s3.amazonaws.com');
    expect(w.get('[data-test="eg-row"][data-key="s3.amazonaws.com"]').findAll('[data-test="eg-reason"]').map((x) => x.text())).toEqual(['background']);
  });

  it('un-marks from the detail panel of an expected destination', async () => {
    const b = makeBridge([{ kind: 'env', value: 'UPDATE_URL' }]);
    const { w } = mountCalls({ egSel: 'from UPDATE_URL' });
    await flushPromises();
    expect(w.find('[data-test="eg-mark-expected"]').exists()).toBe(false);
    await w.get('[data-test="eg-detail"] [data-test="eg-unmark"]').trigger('click');
    await flushPromises();
    expect(b.egress.removeExpected).toHaveBeenCalledWith({ kind: 'env', value: 'UPDATE_URL' });
    expect(w.findAll('[data-test="eg-detail-reason"]').map((x) => x.text())).toEqual(['start-up', 'update']);
    expect(w.find('[data-test="eg-mark-expected"]').exists()).toBe(true);
  });
});

describe('Repository Settings → Expected external services (EGRS-006)', () => {
  it('lists the entries', async () => {
    makeBridge([{ kind: 'host', value: 'api.github.com' }, { kind: 'env', value: 'UPDATE_URL' }]);
    const w = mountSettings();
    await flushPromises();
    const card = w.get('[data-repo-settings-section="expected-services"]');
    expect(card.text()).toContain('Expected external services');
    expect(entries(w)).toEqual(['host:api.github.com', 'env:UPDATE_URL']);
  });

  it('adds a host pattern and an env var name', async () => {
    const b = makeBridge();
    const w = mountSettings();
    await flushPromises();
    await addInCard(w, '*.amazonaws.com');
    await addInCard(w, 'UPDATE_URL');
    expect(b.egress.addExpected).toHaveBeenNthCalledWith(1, { kind: 'host', value: '*.amazonaws.com' });
    expect(b.egress.addExpected).toHaveBeenNthCalledWith(2, { kind: 'env', value: 'UPDATE_URL' });
    expect(entries(w)).toEqual(['host:*.amazonaws.com', 'env:UPDATE_URL']);
    expect(w.get('[data-expected-service-input]').element.value).toBe('');
  });

  it('removes an entry', async () => {
    const b = makeBridge([{ kind: 'host', value: 'api.github.com' }, { kind: 'env', value: 'UPDATE_URL' }]);
    const w = mountSettings();
    await flushPromises();
    await w.findAll('[data-expected-service-remove]')[0].trigger('click');
    await flushPromises();
    expect(b.egress.removeExpected).toHaveBeenCalledWith({ kind: 'host', value: 'api.github.com' });
    expect(entries(w)).toEqual(['env:UPDATE_URL']);
  });

  it('rejects an invalid pattern inline without saving', async () => {
    const b = makeBridge();
    const w = mountSettings();
    await flushPromises();
    await addInCard(w, 'https://api.github.com/v3');
    expect(b.egress.addExpected).not.toHaveBeenCalled();
    expect(w.get('[data-expected-service-error]').text()).toMatch(/host/i);
    expect(entries(w)).toEqual([]);
  });

  it('shows the main-side message when main rejects an entry', async () => {
    const b = makeBridge();
    b.egress.addExpected.mockResolvedValueOnce({ ok: false, message: 'No repository is open.' });
    const w = mountSettings();
    await flushPromises();
    await addInCard(w, 'api.github.com');
    expect(w.get('[data-expected-service-error]').text()).toContain('No repository is open.');
  });
});

describe('Card and screen stay in step (EGRS-006)', () => {
  it('a card change shows on the External Service Calls screen, and a mark shows in the card', async () => {
    const b = makeBridge();
    const { w: calls } = mountCalls({ egSel: 'o1.ingest.sentry.io' });
    const settings = mountSettings();
    await flushPromises();

    await addInCard(settings, '*.amazonaws.com');
    await flushPromises();
    expect(keys(calls, 'flagged')).not.toContain('s3.amazonaws.com');
    await openExpected(calls);
    expect(keys(calls, 'expected')).toContain('s3.amazonaws.com');

    await calls.get('[data-test="eg-mark-expected"]').trigger('click');
    await flushPromises();
    expect(entries(settings)).toEqual(['host:*.amazonaws.com', 'host:o1.ingest.sentry.io']);
    expect(b.egress.addExpected).toHaveBeenCalledTimes(2);
  });
});
