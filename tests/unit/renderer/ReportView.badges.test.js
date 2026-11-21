// @vitest-environment happy-dom
// SHARE-008 (epic 22 FR-155): the README Badges panel on Share Report. The
// badges show the open snapshot's values (report:badges) in the chosen style
// (Flat, Square, Large; remembered per repo), each badge has Copy SVG and Copy
// Markdown (report:copy) with copied feedback, "Save badges..." saves the
// picked badges (report:saveBadges), and the note says badges reflect the
// analysed commit and that nothing is written into the repo automatically.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ReportView from '../../../src/renderer/views/ReportView.vue';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useAppStore } from '../../../src/renderer/stores/appStore.js';
import { BADGE_NOTE, buildBadges, badgeMarkdown } from '../../../src/shared/report/badges.js';
import { fullModel } from '../../fixtures/report/reportModels.js';

const VALUES = { healthScore: 72, criticalHotspots: 3, cycles: 2, testedFiles: { sourceFiles: 100, tested: 68, share: 0.68 } };
const SHA = 'c0ffee1234567890';

let calls;
let folder;
let copyResult;
let saveResult;

function badgesFor(style) {
  return {
    available: true,
    reason: null,
    commitSha: SHA,
    shortSha: SHA.slice(0, 7),
    style,
    styles: ['flat', 'square', 'large'],
    folder,
    note: BADGE_NOTE,
    badges: buildBadges(VALUES, { style }).map((b) => ({ ...b, markdown: badgeMarkdown(b, folder ? `docs/badges/${b.fileName}` : b.fileName) })),
  };
}

function installBridge() {
  calls = { badges: [], copy: [], saveBadges: [] };
  window.insight = {
    report: {
      settings: () => Promise.resolve({ sections: ['summary', 'health'], includeNames: false }),
      setSettings: (patch) => Promise.resolve({ ok: true, settings: { sections: ['summary', 'health'], includeNames: false, ...patch } }),
      model: () => Promise.resolve(fullModel()),
      export: () => Promise.resolve({ ok: false, canceled: true }),
      badges: (options) => {
        calls.badges.push(options);
        return Promise.resolve(badgesFor(options?.style ?? 'flat'));
      },
      copy: (request) => { calls.copy.push(request); return Promise.resolve(copyResult(request)); },
      saveBadges: (request) => { calls.saveBadges.push(request); return Promise.resolve(saveResult(request)); },
      narrative: {
        get: () => Promise.resolve({ ok: true, state: 'not-generated', code: 'not-generated', reason: null, narrative: null, requestId: null }),
        generate: () => Promise.resolve({ ok: false, message: 'no' }),
        cancel: () => Promise.resolve(true),
        onEvent: () => () => {},
      },
    },
  };
}

let pinia;
async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
}
async function mountView() {
  const wrapper = mount(ReportView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await settle();
  return wrapper;
}
const card = (w, id) => w.get(`[data-test="rp-badge"][data-id="${id}"]`);
const styleButton = (w, style) => w.get(`[data-test="rp-badge-style"][data-style="${style}"]`);
const copyButton = (w, id, format) => card(w, id).get(`[data-test="rp-badge-copy"][data-format="${format}"]`);
const lastStyle = () => calls.badges.at(-1)?.style ?? 'flat';

beforeEach(() => {
  localStorage.clear();
  pinia = createPinia();
  setActivePinia(pinia);
  useRepoStore().repo = { name: 'jefffinance', path: '/r/jefffinance', repoId: 'r1', headSha: SHA };
  useAppStore().version = '0.9.1';
  folder = null;
  copyResult = (req) => ({ ok: true, format: req.format });
  saveResult = (req) => {
    folder = '/r/jefffinance/docs/badges';
    return { ok: true, folder, insideRepo: true, files: req.ids.map((id) => ({ id, path: `${folder}/${id}.svg`, markdown: '' })) };
  };
  installBridge();
});

afterEach(() => {
  delete window.insight;
});

describe('README Badges values (FR-155)', () => {
  it('shows the open snapshot\'s four badges with their values, SVG and Markdown', async () => {
    const w = await mountView();
    const cards = w.findAll('[data-test="rp-badge"]');
    expect(cards.map((c) => c.attributes('data-id'))).toEqual(['health', 'hotspots', 'cycles', 'tested-files']);
    expect(card(w, 'health').attributes('data-value')).toBe('72 / 100');
    expect(card(w, 'hotspots').attributes('data-value')).toBe('3 critical');
    expect(card(w, 'cycles').attributes('data-value')).toBe('2');
    expect(card(w, 'tested-files').attributes('data-value')).toBe('68%');
    const img = card(w, 'health').get('img[data-test="rp-badge-img"]');
    expect(img.attributes('alt')).toBe('health: 72 / 100');
    const expectedSvg = buildBadges(VALUES, { style: 'flat', ids: ['health'] })[0].svg;
    expect(img.attributes('src')).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(expectedSvg)}`);
    expect(card(w, 'health').get('[data-test="rp-badge-md"]').text()).toBe('![health: 72 / 100](health.svg)');
    expect(card(w, 'tested-files').text()).not.toMatch(/coverage/i);
    w.unmount();
  });

  it('shows the reason when the badges are unavailable', async () => {
    window.insight.report.badges = () => Promise.resolve({ available: false, reason: 'Analyse a repository first.', commitSha: null, shortSha: null, style: 'flat', styles: [], folder: null, note: '', badges: [] });
    const w = await mountView();
    expect(w.findAll('[data-test="rp-badge"]')).toHaveLength(0);
    expect(w.get('[data-test="rp-badges"]').text()).toContain('Analyse a repository first.');
    expect(w.get('[data-test="rp-badges-save"]').attributes('disabled')).toBeDefined();
    w.unmount();
  });
});

describe('README Badges style (Flat, Square, Large)', () => {
  it('defaults to Flat and re-renders the badges in the picked style', async () => {
    const w = await mountView();
    expect(lastStyle()).toBe('flat');
    expect(styleButton(w, 'flat').attributes('aria-pressed')).toBe('true');
    expect(styleButton(w, 'flat').text()).toBe('Flat');
    expect(styleButton(w, 'square').text()).toBe('Square');
    expect(styleButton(w, 'large').text()).toBe('Large');
    await styleButton(w, 'large').trigger('click');
    await settle();
    expect(lastStyle()).toBe('large');
    expect(styleButton(w, 'large').attributes('aria-pressed')).toBe('true');
    expect(styleButton(w, 'flat').attributes('aria-pressed')).toBe('false');
    for (const c of w.findAll('[data-test="rp-badge"]')) expect(c.attributes('data-style')).toBe('large');
    const largeSvg = buildBadges(VALUES, { style: 'large', ids: ['cycles'] })[0].svg;
    expect(card(w, 'cycles').get('img').attributes('src')).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(largeSvg)}`);
    w.unmount();
  });

  it('remembers the style per repo', async () => {
    const w = await mountView();
    await styleButton(w, 'square').trigger('click');
    await settle();
    w.unmount();

    calls.badges = [];
    const again = await mountView();
    expect(lastStyle()).toBe('square');
    expect(styleButton(again, 'square').attributes('aria-pressed')).toBe('true');
    again.unmount();

    useRepoStore().repo = { name: 'other', path: '/r/other', repoId: 'r2', headSha: 'abcdef1234' };
    calls.badges = [];
    const other = await mountView();
    expect(lastStyle()).toBe('flat');
    other.unmount();
  });
});

describe('README Badges copy', () => {
  it('Copy SVG and Copy Markdown call report:copy for that badge and style and show copied feedback', async () => {
    const w = await mountView();
    await styleButton(w, 'square').trigger('click');
    await settle();
    await copyButton(w, 'health', 'svg').trigger('click');
    await settle();
    expect(calls.copy.at(-1)).toEqual({ id: 'health', format: 'svg', style: 'square' });
    expect(copyButton(w, 'health', 'svg').text()).toContain('Copied');
    expect(copyButton(w, 'health', 'markdown').text()).not.toContain('Copied');

    await copyButton(w, 'cycles', 'markdown').trigger('click');
    await settle();
    expect(calls.copy.at(-1)).toEqual({ id: 'cycles', format: 'markdown', style: 'square' });
    expect(copyButton(w, 'cycles', 'markdown').text()).toContain('Copied');
    expect(copyButton(w, 'health', 'svg').text()).not.toContain('Copied');
    w.unmount();
  });

  it('toasts the message when copying fails and shows no copied feedback', async () => {
    copyResult = () => ({ ok: false, message: 'Analyse a repository first.' });
    const w = await mountView();
    const insight = useInsightStore();
    await copyButton(w, 'hotspots', 'svg').trigger('click');
    await settle();
    expect(copyButton(w, 'hotspots', 'svg').text()).not.toContain('Copied');
    expect(insight.state.toast).toContain('Analyse a repository first.');
    w.unmount();
  });
});

describe('README Badges save', () => {
  it('"Save badges..." saves the picked badges in the current style and toasts the folder', async () => {
    const w = await mountView();
    const insight = useInsightStore();
    const save = w.get('[data-test="rp-badges-save"]');
    expect(save.text()).toContain('Save badges…');
    await card(w, 'cycles').get('input[data-test="rp-badge-pick"]').setValue(false);
    await styleButton(w, 'large').trigger('click');
    await settle();
    await save.trigger('click');
    await settle();
    expect(calls.saveBadges).toEqual([{ ids: ['health', 'hotspots', 'tested-files'], style: 'large' }]);
    expect(insight.state.toast).toContain('/r/jefffinance/docs/badges');
    // The snippets now point at the saved files.
    expect(card(w, 'health').get('[data-test="rp-badge-md"]').text()).toBe('![health: 72 / 100](docs/badges/health.svg)');
    w.unmount();
  });

  it('is disabled when no badge is picked', async () => {
    const w = await mountView();
    for (const id of ['health', 'hotspots', 'cycles', 'tested-files']) await card(w, id).get('input[data-test="rp-badge-pick"]').setValue(false);
    await settle();
    expect(w.get('[data-test="rp-badges-save"]').attributes('disabled')).toBeDefined();
    await w.get('[data-test="rp-badges-save"]').trigger('click');
    await settle();
    expect(calls.saveBadges).toEqual([]);
    w.unmount();
  });

  it('shows nothing when the folder dialog is cancelled, and toasts a failure', async () => {
    saveResult = () => ({ ok: false, canceled: true });
    const w = await mountView();
    const insight = useInsightStore();
    await w.get('[data-test="rp-badges-save"]').trigger('click');
    await settle();
    expect(calls.saveBadges).toHaveLength(1);
    expect(insight.state.toast).toBeFalsy();

    saveResult = () => ({ ok: false, canceled: false, error: 'EACCES: permission denied' });
    await w.get('[data-test="rp-badges-save"]').trigger('click');
    await settle();
    expect(insight.state.toast).toContain('EACCES: permission denied');
    w.unmount();
  });
});

describe('README Badges note', () => {
  it('says badges reflect the analysed commit, must be saved again, and nothing is written into the repo automatically', async () => {
    const w = await mountView();
    const note = w.get('[data-test="rp-badges-note"]').text();
    expect(note).toContain('Badges reflect the analysed commit');
    expect(note).toContain('c0ffee1');
    expect(note).toContain('Save them again after a new analysis.');
    expect(note).toMatch(/Nothing is written into the repository automatically/);
    w.unmount();
  });
});
