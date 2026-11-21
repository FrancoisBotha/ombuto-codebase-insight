// @vitest-environment happy-dom
// CQPERF-003 (epic 24 FR-158): Code Quality keeps its last results in a
// renderer store keyed by repo id + head SHA + finishing run id. Same key →
// drawn at once, no quality:* calls. New key for the same repo → kept figures
// plus "Updating…" until replaced. Another repo → never the old figures.
// Late answers for a stale key are discarded.
import { describe, it, expect, vi, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import QualityView from '../../../src/renderer/views/QualityView.vue';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { useQualityStore, qualityKey } from '../../../src/renderer/stores/qualityStore.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SHA = 'q'.repeat(40);
const REPO_A = { repoId: 'ra', name: 'alpha', path: '/a', headSha: SHA };
const REPO_B = { repoId: 'rb', name: 'beta', path: '/b', headSha: 'b'.repeat(40) };

function stats(dupShare, deadCount) {
  return {
    commitSha: SHA, available: true,
    duplication: { clusters: 1, instances: 2, duplicatedLines: dupShare * 1000, totalLines: 1000, share: dupShare },
    deadCode: { count: deadCount, unreferencedExports: deadCount, unimportedFiles: 0, unusedPrivates: 0, possibleDynamicUse: 0 },
    smells: { count: 0, bySeverity: { info: 0, warning: 0, error: 0 } },
    docsTodos: { count: 0, todos: 0, undocumentedExports: 0, filesWithUndocumentedExports: 0 },
    tests: { count: 0, untestedFiles: 0, testedFiles: 1, sourceFiles: 1, testFiles: 1, testToSourceRatio: 1 },
    counts: { duplication: 1, deadCode: deadCount, smells: 0, docsTodos: 0, tests: 0 },
  };
}
function dup(file) {
  return {
    commitSha: SHA, available: true, total: 1,
    clusters: [{ clusterId: 1, lineCount: 20, instanceCount: 2, tokenCount: 120, similarity: 100, kind: 'exact', instances: [
      { path: `src/${file}.js`, startLine: 1, endLine: 20, lines: 20, tokenCount: 120, similarity: 100 },
      { path: `src/${file}-copy.js`, startLine: 1, endLine: 20, lines: 20, tokenCount: 120, similarity: 100 },
    ] }],
  };
}
const EMPTY = {
  deadCode: { commitSha: SHA, available: true, total: 0, findings: [] },
  smells: { commitSha: SHA, available: true, total: 0, findings: [], rules: [], languages: [] },
  docsTodos: { commitSha: SHA, available: true, todos: [], tags: [], undocumented: [] },
  untested: { commitSha: SHA, available: true, untestedFiles: 0, sourceFiles: 1, testFiles: 1, files: [] },
};
const QUALITY_FNS = ['stats', 'duplication', 'deadCode', 'smells', 'docsTodos', 'untested'];

/** The bridge: `answers()` gives the current set; with `hold`, every call waits for release. */
function makeBridge(answers) {
  const held = [];
  let hold = false;
  const quality = {};
  for (const name of QUALITY_FNS) {
    quality[name] = vi.fn(() => {
      const value = answers()[name];
      if (!hold) return Promise.resolve(value);
      return new Promise((resolve) => held.push({ name, release: () => resolve(value) }));
    });
  }
  window.insight = { quality };
  return {
    quality,
    held,
    hold(on = true) { hold = on; },
    calls: () => QUALITY_FNS.reduce((n, f) => n + quality[f].mock.calls.length, 0),
    reset: () => QUALITY_FNS.forEach((f) => quality[f].mockClear()),
    async release(name) {
      const i = held.findIndex((h) => h.name === name);
      const [h] = held.splice(i, 1);
      h.release();
      await flushPromises();
    },
    async releaseAll() {
      while (held.length) await this.release(held[0].name);
    },
  };
}

const V1 = { stats: stats(0.04, 2), duplication: dup('first'), ...EMPTY };
const V2 = { stats: stats(0.09, 7), duplication: dup('second'), ...EMPTY };

function setup({ repo = REPO_A, runId = 1 } = {}) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const rs = useRepoStore();
  rs.repo = repo;
  rs.run = { ...rs.run, runId, status: 'done' };
  return { pinia, rs, qs: useQualityStore() };
}
const mountView = (pinia) =>
  mount(QualityView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
const stripText = (w) => w.find('[data-test="q-stats"]').text();
const loadingShown = (w) => w.find('[data-test="q-loading"]').exists() || w.find('[data-test="q-tab-loading"]').exists();

describe('QualityView kept results (CQPERF-003)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('keys the store on repo id + head SHA + the finishing run id', () => {
    const { rs } = setup();
    expect(qualityKey(rs)).toBe(`ra|${SHA}|1`);
    rs.run = { ...rs.run, runId: 2, status: 'done' };
    expect(qualityKey(rs)).toBe(`ra|${SHA}|2`);
    // A run in progress is not a finished run: the numbers may be changing.
    rs.run = { ...rs.run, runId: 3, status: 'running' };
    expect(qualityKey(rs)).not.toBe(`ra|${SHA}|2`);
    rs.repo = { ...REPO_A, headSha: 'c'.repeat(40) };
    rs.run = { ...rs.run, runId: 3, status: 'done' };
    expect(qualityKey(rs)).toBe(`ra|${'c'.repeat(40)}|3`);
  });

  it('same-key revisit draws the kept results at once with no loading state and no quality:* calls', async () => {
    const b = makeBridge(() => V1);
    const { pinia } = setup();
    let w = mountView(pinia);
    await flushPromises();
    expect(b.quality.stats).toHaveBeenCalledTimes(1);
    expect(b.quality.duplication).toHaveBeenCalledTimes(1);
    w.unmount();

    b.reset();
    w = mountView(pinia);
    // Drawn on the first render, before any promise settles.
    expect(loadingShown(w)).toBe(false);
    expect(stripText(w)).toContain('4.0%');
    expect(w.findAll('[data-test="q-clone"]')).toHaveLength(1);
    expect(w.find('[data-test="q-updating"]').exists()).toBe(false);
    await flushPromises();
    expect(b.calls()).toBe(0);
    // Every tab is kept too.
    w.findAll('[data-test="q-tab"]')[1].trigger('click');
    await flushPromises();
    expect(loadingShown(w)).toBe(false);
    expect(b.calls()).toBe(0);
    w.unmount();
  });

  it('a key change for the same repo keeps the figures (not dimmed) with "Updating…", then replaces them', async () => {
    let answers = V1;
    const b = makeBridge(() => answers);
    const { pinia, rs } = setup();
    const w = mountView(pinia);
    await flushPromises();
    expect(stripText(w)).toContain('4.0%');

    answers = V2;
    b.hold();
    rs.run = { ...rs.run, runId: 2, status: 'done' };
    await flushPromises();
    const note = w.find('[data-test="q-updating"]');
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain('Updating…');
    expect(loadingShown(w)).toBe(false);
    expect(stripText(w)).toContain('4.0%');
    expect(w.find('[data-test="q-clone-loc"]').attributes('title')).toBe('src/first.js');
    // Not dimmed.
    expect(w.html()).not.toMatch(/opacity|grayscale/);

    await b.release('stats');
    expect(stripText(w)).toContain('9.0%');
    expect(w.find('[data-test="q-updating"]').exists()).toBe(true);
    await b.releaseAll();
    expect(w.find('[data-test="q-clone-loc"]').attributes('title')).toBe('src/second.js');
    expect(w.find('[data-test="q-updating"]').exists()).toBe(false);
    w.unmount();
  });

  it('a re-analysis finishing while the screen is open refreshes in place without the placeholder', async () => {
    let answers = V1;
    makeBridge(() => answers);
    const { pinia, rs } = setup();
    const w = mountView(pinia);
    await flushPromises();
    answers = V2;
    rs.run = { ...rs.run, runId: 5, status: 'running' };
    await nextTick();
    expect(w.find('[data-test="q-loading"]').exists()).toBe(false);
    rs.run = { ...rs.run, runId: 5, status: 'done' };
    await nextTick();
    expect(w.find('[data-test="q-loading"]').exists()).toBe(false);
    await flushPromises();
    expect(stripText(w)).toContain('9.0%');
    expect(w.find('[data-test="q-updating"]').exists()).toBe(false);
    w.unmount();
  });

  it('a different repo never shows the previous repo figures, only the skeleton', async () => {
    const b = makeBridge(() => V1);
    const { pinia, rs } = setup();
    const w = mountView(pinia);
    await flushPromises();
    expect(stripText(w)).toContain('4.0%');
    b.hold();
    rs.repo = REPO_B;
    await nextTick();
    expect(w.find('[data-test="q-loading"]').exists()).toBe(true);
    expect(w.find('[data-test="q-stats"]').exists()).toBe(false);
    expect(w.find('[data-test="q-updating"]').exists()).toBe(false);
    expect(w.text()).not.toContain('4.0%');
    w.unmount();
  });

  it('the repo store clears the kept results on repo switch and on repo close', async () => {
    makeBridge(() => V1);
    const { pinia, rs, qs } = setup();
    const w = mountView(pinia);
    await flushPromises();
    w.unmount();
    expect(qs.stats).not.toBe(null);
    await rs.setOpened({ ok: true, status: 'ready', repo: REPO_B, run: { runId: 9, status: 'done' } });
    expect(qs.stats).toBe(null);
    expect(Object.values(qs.tabs).every((t) => t === null)).toBe(true);

    // Close: removing the open repo from recents.
    const w2 = mountView(pinia);
    await flushPromises();
    w2.unmount();
    expect(qs.stats).not.toBe(null);
    window.insight.recents = { remove: vi.fn(async () => ({ ok: true, recents: [] })) };
    await rs.remove('rb');
    expect(qs.stats).toBe(null);

    // Reopening Code Quality for another repo after a switch shows the skeleton.
    rs.repo = REPO_A;
    window.insight.quality.stats = vi.fn(() => new Promise(() => {}));
    const w3 = mountView(pinia);
    expect(w3.find('[data-test="q-loading"]').exists()).toBe(true);
    w3.unmount();
  });

  it('discards late answers for a stale key (repo switched mid-fetch)', async () => {
    const b = makeBridge(() => V1);
    const { pinia, rs, qs } = setup();
    b.hold();
    const w = mountView(pinia);
    await flushPromises();
    expect(b.held.map((h) => h.name)).toEqual(['stats']);
    const staleStats = b.held[0];
    b.held.length = 0;
    rs.repo = REPO_B;
    await flushPromises();
    // The old repo's answer arrives late.
    staleStats.release();
    await flushPromises();
    expect(qs.stats).toBe(null);
    expect(w.find('[data-test="q-stats"]').exists()).toBe(false);
    expect(w.text()).not.toContain('4.0%');
    // A late tab answer is discarded too.
    expect(qs.putTab(`ra|${SHA}|1`, 'dup', { status: 'loaded', data: V1.duplication })).toBe(false);
    expect(qs.tabs.dup).toBe(null);
    w.unmount();
  });

  it('styles "Updating…" right-aligned with mdi-loading mdi-spin in teal and muted .7rem text', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/renderer/views/QualityView.vue'), 'utf8');
    const tag = src.match(/<[^>]*data-test="q-updating"[^>]*>[\s\S]*?Updating…/)?.[0] ?? '';
    expect(tag).toMatch(/margin-left:auto/);
    expect(tag).toMatch(/font-size:\.7rem/);
    expect(tag).toMatch(/color:var\(--om-text-muted\)/);
    expect(tag).toMatch(/class="mdi mdi-loading mdi-spin"[^>]*color:var\(--om-teal\)/);
  });
});
