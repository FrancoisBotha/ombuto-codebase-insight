// @vitest-environment happy-dom
// SCORE-007 (epic 50 FR-247): the Overview summary strip's code size. The
// Lines cell shows lines of code (source + test files) with the source and
// test figures in its tooltip; the language bar covers code languages only
// (no json, yaml, markdown...), with shares over those languages.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import OverviewView from '../../../src/renderer/views/OverviewView.vue';
import { codeLanguageSegments, summaryCells } from '../../../src/renderer/lib/overviewModel.js';

const SHA = 'c0de512'.padEnd(40, '0');

const LANGUAGES = [
  { language: 'typescript', loc: 600, share: 0.6 },
  { language: 'json', loc: 250, share: 0.25 },
  { language: 'javascript', loc: 100, share: 0.1 },
  { language: 'markdown', loc: 50, share: 0.05 },
];

describe('summaryCells · Lines of code (SCORE-007)', () => {
  it('shows the lines of code with the source and test figures in the tooltip', () => {
    const lines = summaryCells({ files: 120, loc: 70_000, sourceLoc: 51_641, testLoc: 18_359 })[0];
    expect(lines.k).toBe('Lines');
    expect(lines.metric).toBe('lines_of_code');
    expect(lines.v).toBe((70_000).toLocaleString());
    expect(lines.tip).toContain('Source');
    expect(lines.tip).toContain((51_641).toLocaleString());
    expect(lines.tip).toContain('Test');
    expect(lines.tip).toContain((18_359).toLocaleString());
  });

  it('has no split tooltip when the summary has no source / test figures', () => {
    const lines = summaryCells({ files: 3, loc: 600 })[0];
    expect(lines.v).toBe('600');
    expect(lines.tip ?? '').toBe('');
  });
});

describe('codeLanguageSegments (SCORE-007)', () => {
  it('keeps code languages only, largest first, with shares over the kept languages', () => {
    const segs = codeLanguageSegments(LANGUAGES);
    expect(segs.map((s) => s.key)).toEqual(['typescript', 'javascript']);
    expect(segs.map((s) => s.pct)).toEqual(['85.7%', '14.3%']);
  });

  it('is empty for no languages or no code languages', () => {
    expect(codeLanguageSegments(null)).toEqual([]);
    expect(codeLanguageSegments([{ language: 'json', loc: 10, share: 1 }])).toEqual([]);
  });
});

describe('OverviewView summary strip (SCORE-007)', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('renders code languages only and the source / test split in the Lines tooltip', async () => {
    window.insight = {
      explanations: { get: vi.fn(async () => ({ ok: true, explanation: null })), generate: vi.fn() },
      overview: {
        summary: vi.fn(async () => ({
          commitSha: SHA, available: true, generatedAt: 1_760_000_100, healthScore: 70,
          tone: { tone: 'yellow', label: 'FAIR' }, weightsVersion: 'provisional-10', provisional: true,
          summary: {
            files: 12, loc: 1_000, sourceLoc: 700, testLoc: 300, languages: LANGUAGES,
            contributors: 1, activeContributors: 1, commits: 5, firstCommitAt: 1_700_000_000, headCommittedAt: 1_760_000_000, ageDays: 10,
          },
          subscores: [],
        })),
        risks: vi.fn(async () => ({ commitSha: SHA, risks: [] })),
        topHotspots: vi.fn(async () => ({ commitSha: SHA, total: 0, hotspots: [], treemap: [] })),
      },
      run: { status: vi.fn(async () => null), onEvent: vi.fn(() => () => {}) },
    };
    const pinia = createPinia();
    setActivePinia(pinia);
    const w = mount(OverviewView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
    await flushPromises();
    const langs = w.findAll('[data-test="ov-lang"]').map((l) => l.text());
    expect(langs.some((t) => /json/i.test(t))).toBe(false);
    expect(langs.some((t) => /markdown/i.test(t))).toBe(false);
    expect(langs.length).toBe(2);
    const lines = w.findAll('[data-test="ov-cell"]')[0];
    expect(lines.text()).toContain((1_000).toLocaleString());
    await lines.find('[tabindex="0"]').trigger('focus');
    await flushPromises();
    const note = lines.find('.om-metric-tip__note');
    expect(note.exists()).toBe(true);
    expect(note.text()).toContain('700');
    expect(note.text()).toContain('300');
    w.unmount();
  });
});
