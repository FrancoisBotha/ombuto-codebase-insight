// @vitest-environment happy-dom
// AUTHID-011 (epic 46 FR-229) on the screens: the Hotspots ownership inspector
// and the File view owners list show identities with their merged share and
// member names on hover, bots and agents badged under "Automation" after the
// human owners, "No human owner" for bus factor 0, and the machine-authored /
// agent-assisted shares.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia } from 'pinia';
import HotspotsView from '../../../src/renderer/views/HotspotsView.vue';
import FileView from '../../../src/renderer/views/FileView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';

const SHA = 'c0ffee'.padEnd(40, '0');
const HEAD_AT = 1_760_000_000;
const P = 'src/app.js';
const ORPHAN = 'src/gen.js';

const OWNERS = [
  { identityId: 1, name: 'Kyohei Fukuda', kind: 'human', linesOwned: 50, share: 0.625, commitCount: 12, members: [{ name: 'hand-dot', email: 'k@x.test' }, { name: 'Kyohei Fukuda', email: 'K@x.test' }] },
  { identityId: 7, name: 'Cursor Agent', kind: 'agent', linesOwned: 20, share: 0.2, commitCount: 4, members: [{ name: 'Cursor Agent', email: 'cursoragent@cursor.com' }] },
  { identityId: 3, name: 'Bo Builder', kind: 'human', linesOwned: 30, share: 0.375, commitCount: 1, members: [{ name: 'Bo Builder', email: 'bo@x.test' }] },
  { identityId: 9, name: 'dependabot[bot]', kind: 'bot', linesOwned: 10, share: 0.1, commitCount: 2, members: [{ name: 'dependabot[bot]', email: 'bot@x.test' }] },
];

function ownership(p) {
  const base = { commitSha: SHA, path: p, historyAvailable: true, blamed: true, lines: 110, authors: [] };
  if (p === ORPHAN) {
    return {
      ...base, authorCount: 0, busFactor: 0, topOwner: null, owners: OWNERS.filter((o) => o.kind !== 'human'),
      machineLines: 30, assistedLines: 0, blamedLines: 30, machineShare: 1,
    };
  }
  return {
    ...base, authorCount: 2, busFactor: 1,
    topOwner: { identityId: 1, name: 'Kyohei Fukuda', email: 'k@x.test', kind: 'human', share: 0.625 },
    owners: OWNERS, machineLines: 33, assistedLines: 11, blamedLines: 110, machineShare: 0.3,
  };
}

function hsFile(p, rank) {
  return {
    rank, path: p, modulePath: 'src', language: 'javascript', lines: 100, loc: 100, functionCount: 1, complexitySum: 10, complexityMax: 5,
    churnCommits: 3, churnLines: null, firstCommitAt: null, lastCommitAt: null, codeAgeDays: 4, fixCommits: 0,
    authorCount: 2, busFactor: 1, topOwnerName: 'Kyohei Fukuda', topOwnerShare: 0.625, isTest: false, isGenerated: false,
    reason: 'Changed in 3 commits, complexity 10, 1 owner',
    metrics: { churn_x_complexity: 30, churn: 3, complexity: 10, code_age: 4, ownership: 0.6, bug_fixes: 0 },
  };
}

function hotspotsBridge() {
  window.insight = {
    hotspots: {
      summary: vi.fn(async (o) => ({ commitSha: SHA, metric: o?.metric, historyAvailable: true, headCommittedAt: HEAD_AT, fixKeywords: ['fix'], files: [hsFile(P, 1), hsFile(ORPHAN, 2)] })),
      fileTimeline: vi.fn(async () => null),
      fileOwnership: vi.fn(async (p) => ownership(p)),
    },
    history: { status: async () => ({ commitSha: SHA, available: true, reason: null, message: null, stageStatus: 'done' }) },
  };
}

const fileEntry = (p) => ({ type: 'file', name: p.split('/').pop(), path: p, language: 'javascript', lines: 3, bytes: 30, isBinary: false, isGenerated: false });

function fileBridge() {
  window.insight = {
    files: {
      tree: async () => ({ commitSha: SHA, fileCount: 2, children: [fileEntry(P), fileEntry(ORPHAN)] }),
      content: async (p) => ({ ...fileEntry(p), content: 'a\nb\nc\n' }),
      search: async () => [],
      metrics: async (p) => ({ path: p, file: { loc: 3, lines: 3, functionCount: 0, complexitySum: 0, complexityMax: 0, complexityAvg: 0, modulePath: 'src', isTest: false }, functions: [] }),
      history: async () => null,
      blame: async () => null,
    },
    hotspots: { fileOwnership: vi.fn(async (p) => ownership(p)) },
  };
}

function mountWith(View, state) {
  const pinia = createPinia();
  useInsightStore(pinia).setState(state);
  return mount(View, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true, CodeView: true } } });
}

afterEach(() => {
  delete window.insight;
});

describe('Hotspots ownership inspector', () => {
  it('lists human identities, then bots and agents badged under Automation, with member names on hover', async () => {
    hotspotsBridge();
    const w = mountWith(HotspotsView, { metric: 'own', sel: P });
    await flushPromises();
    const panel = w.find('[data-test="hs-authors"]');
    const rows = panel.findAll('[data-test="hs-author"]');
    expect(rows.map((r) => r.attributes('data-kind'))).toEqual(['human', 'human', 'agent', 'bot']);
    expect(rows[0].text()).toContain('Kyohei Fukuda');
    expect(rows[0].text()).toContain('63%');
    expect(rows[0].attributes('title')).toContain('hand-dot');
    expect(rows[2].find('[data-test="hs-author-badge"]').text()).toBe('AI agent');
    expect(rows[3].find('[data-test="hs-author-badge"]').text()).toBe('Bot');
    expect(rows[0].find('[data-test="hs-author-badge"]').exists()).toBe(false);
    expect(panel.find('[data-test="hs-automation"]').text()).toContain('Automation');
    const machine = w.findAll('[data-test="hs-machine"]').map((m) => m.text());
    expect(machine).toEqual(['Machine-authored: 30%', 'Agent-assisted: 10%']);
    w.unmount();
  });

  it('reads "No human owner" for a file with bus factor 0', async () => {
    hotspotsBridge();
    const w = mountWith(HotspotsView, { metric: 'own', sel: ORPHAN });
    await flushPromises();
    expect(w.find('[data-test="hs-cell"][data-key="Bus factor"]').text()).toContain('No human owner');
    expect(w.find('[data-test="hs-no-human-owner"]').text()).toBe('No human owner');
    expect(w.findAll('[data-test="hs-machine"]').map((m) => m.text())).toEqual(['Machine-authored: 100%']);
    w.unmount();
  });
});

describe('File view owners list', () => {
  it('shows identities with merged share, badges and Automation after humans, and the machine share', async () => {
    fileBridge();
    const w = mountWith(FileView, { fsel: P, ftab: 'metrics' });
    await flushPromises();
    expect(window.insight.hotspots.fileOwnership).toHaveBeenCalledWith(P, expect.anything());
    const list = w.find('[data-test="fl-owners"]');
    expect(list.exists()).toBe(true);
    const rows = list.findAll('[data-test="fl-owner"]');
    expect(rows.map((r) => r.attributes('data-kind'))).toEqual(['human', 'human', 'agent', 'bot']);
    expect(rows[0].text()).toContain('Kyohei Fukuda');
    expect(rows[0].text()).toContain('63%');
    expect(rows[0].attributes('title')).toContain('hand-dot');
    expect(rows[2].find('[data-test="fl-owner-badge"]').text()).toBe('AI agent');
    expect(rows[3].find('[data-test="fl-owner-badge"]').text()).toBe('Bot');
    expect(list.find('[data-test="fl-automation"]').text()).toContain('Automation');
    expect(w.findAll('[data-test="fl-machine"]').map((m) => m.text())).toEqual(['Machine-authored: 30%', 'Agent-assisted: 10%']);
    w.unmount();
  });

  it('reads "No human owner" for a file with bus factor 0', async () => {
    fileBridge();
    const w = mountWith(FileView, { fsel: ORPHAN, ftab: 'metrics' });
    await flushPromises();
    expect(w.find('[data-test="fl-no-human-owner"]').text()).toBe('No human owner');
    expect(w.findAll('[data-test="fl-owner"]').map((r) => r.attributes('data-kind'))).toEqual(['agent', 'bot']);
    w.unmount();
  });
});
