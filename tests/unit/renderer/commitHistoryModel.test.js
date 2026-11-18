// Commit History view-model (OWNHI-006, epic 4 FR-027): stat strip, heatmap,
// insight cards, git graph geometry, list rows and the commit inspector.
import { describe, it, expect } from 'vitest';
import {
  DASH, statStrip, heatmapWeeks, insightCards, graphGeometry, listRows, inspectorModel, formatAgo,
} from '../../../src/renderer/lib/commitHistoryModel.js';
import { layoutGitGraph } from '../../../src/shared/history/gitGraph.js';

const STATS = {
  commitSha: 'h', historyAvailable: true, headCommittedAt: 1_760_000_000, windowDays: 90,
  commits: 120, commitsPrior: 100, activeAuthors: 4, totalAuthors: 9,
  mergedPrs: { count: 12, merges: 10, prSubjects: 2, estimate: true },
  reverts: 3, avgSize: { commits: 110, added: 84.4, deleted: 40.6, lines: 125 },
  offHours: { commits: 6, share: 0.05 },
};

describe('statStrip', () => {
  it('has the six cells in order with real values', () => {
    const cells = statStrip(STATS);
    expect(cells.map((c) => c.label)).toEqual(['Commits · 90d', 'Active Authors', 'Merged PRs · est.', 'Reverts', 'Avg Size', 'Off-Hours']);
    const v = Object.fromEntries(cells.map((c) => [c.key, c]));
    expect(v.commits.value).toBe('120');
    expect(v.commits.sub).toBe('▲ 20% vs prior 90d');
    expect(v.authors.value).toBe('4');
    expect(v.authors.sub).toBe('of 9 total');
    expect(v.prs.value).toBe('~12');
    expect(v.prs.sub).toMatch(/estimate/i);
    expect(v.reverts.value).toBe('3');
    expect(v.reverts.warn).toBe(true);
    expect(v.size.value).toBe('+84 / −41');
    expect(v.offHours.value).toBe('5%');
    expect(v.offHours.sub).toContain('22:00');
  });

  it('shows a dash in every cell without history', () => {
    const cells = statStrip({ historyAvailable: false, commits: null, commitsPrior: null, activeAuthors: null, totalAuthors: null, mergedPrs: null, reverts: null, avgSize: null, offHours: null });
    expect(cells).toHaveLength(6);
    expect(cells.every((c) => c.value === DASH)).toBe(true);
    expect(statStrip(null).every((c) => c.value === DASH)).toBe(true);
  });
});

describe('heatmapWeeks', () => {
  it('maps 26 weeks of counts to levels 0..4 with tooltips, future days blank', () => {
    const weeks = Array.from({ length: 26 }, (_, w) => ({
      weekStart: `w${w}`,
      days: Array.from({ length: 7 }, (_, d) => ({ date: `2026-01-${String(d + 1).padStart(2, '0')}`, commits: w === 25 && d > 3 ? null : (w + d) % 5 })),
    }));
    const out = heatmapWeeks({ historyAvailable: true, max: 4, total: 1, weeks });
    expect(out).toHaveLength(26);
    expect(out[0].days).toHaveLength(7);
    expect(out[0].days[0].level).toBe(0);
    expect(out[0].days[4].level).toBe(4);
    expect(out[0].days[1].level).toBe(1);
    expect(out[0].days[1].tip).toBe('2026-01-02 · 1 commit');
    expect(out[25].days[6].future).toBe(true);
    expect(heatmapWeeks(null)).toEqual([]);
  });
});

describe('insightCards', () => {
  it('builds reverts, a disabled long-lived-branch card and review concentration', () => {
    const cards = insightCards({
      historyAvailable: true, windowDays: 90,
      reverts: { count: 6, windowDays: 90, topFile: { path: 'src/auth/session.ts', reverts: 4 }, commits: [] },
      reviewConcentration: { merges: 10, windowDays: 90, topShare: 0.7, top: [{ name: 'Ada', merges: 7, share: 0.7 }], committers: [] },
    });
    expect(cards.map((c) => c.key)).toEqual(['reverts', 'branch', 'review']);
    expect(cards[0].title).toBe('6 reverts in 90 days');
    expect(cards[0].detail).toBe('4 touch src/auth/session.ts');
    expect(cards[1].disabled).toBe(true);
    expect(cards[1].detail).toBe(DASH);
    expect(cards[2].title).toBe('Reviews concentrate');
    expect(cards[2].detail).toContain('70%');
    expect(cards[2].detail).toContain('Ada');
  });

  it('shows dashes without history', () => {
    const cards = insightCards({ historyAvailable: false, reverts: null, reviewConcentration: null });
    expect(cards.map((c) => c.detail)).toEqual([DASH, DASH, DASH]);
  });
});

// HEAD m merges side branch b into a; both fork from base.
const MERGE_PAGE = [
  { sha: 'm', parentShas: ['a', 'b'] },
  { sha: 'b', parentShas: ['base'] },
  { sha: 'a', parentShas: ['base'] },
  { sha: 'base', parentShas: [] },
];

describe('graphGeometry', () => {
  it('draws a second lane and bezier curves for a merge', () => {
    const g = graphGeometry(layoutGitGraph(MERGE_PAGE), 'm');
    expect(g.height).toBe(4 * 34);
    expect(g.circles.filter((c) => !c.ring)).toHaveLength(4);
    expect(new Set(g.circles.map((c) => c.cx)).size).toBe(2);
    expect(g.curves.length).toBeGreaterThanOrEqual(2);
    const merge = g.circles.find((c) => c.sha === 'm' && !c.ring);
    expect(merge.merge).toBe(true);
    expect(g.circles.some((c) => c.ring && c.sha === 'm')).toBe(true);
  });

  it('is a single lane with no curves in first-parent mode', () => {
    const g = graphGeometry(layoutGitGraph([{ sha: 'm', parentShas: ['a', 'b'] }, { sha: 'a', parentShas: ['base'] }, { sha: 'base', parentShas: [] }], { firstParent: true }), null);
    expect(g.curves).toHaveLength(0);
    expect(new Set(g.circles.map((c) => c.cx)).size).toBe(1);
  });
});

describe('listRows / formatAgo', () => {
  it('formats rows with short sha, +/- and revert flag, and no ref pills', () => {
    const rows = listRows([{ sha: 'abcdef1234', parentShas: ['x'], subject: 'Revert "x"', authorName: 'Ada', authoredAt: 100, committedAt: 100, linesAdded: 3, linesDeleted: 4, filesChanged: 1, isMerge: false, isRevert: true }], 'abcdef1234', 100 + 7200);
    expect(rows[0]).toMatchObject({ sha: 'abcdef1234', short: 'abcdef1', added: '+3', deleted: '−4', isRevert: true, selected: true, when: '2 hours ago', author: 'Ada' });
    expect(rows[0].refs).toBeUndefined();
  });

  it('formats relative times', () => {
    expect(formatAgo(0, 30)).toBe('just now');
    expect(formatAgo(0, 86_400 * 3)).toBe('3 days ago');
    expect(formatAgo(0, 86_400)).toBe('1 day ago');
  });
});

describe('inspectorModel', () => {
  const DETAIL = {
    sha: 'abcdef1234567', subject: 'Revert "thing"', body: 'This reverts commit 1234567890.', message: 'Revert "thing"\n\nThis reverts commit 1234567890.',
    authorName: 'Ada', authorEmail: 'a@x', authoredAt: 1000, committedAt: 1000, linesAdded: 400, linesDeleted: 200,
    isMerge: false, isRevert: true,
    notes: [
      { kind: 'revert', revertedSha: '1234567890' },
      { kind: 'large_change', lines: 600, threshold: 500 },
      { kind: 'hotspot_touched', paths: ['src/hot.js'] },
    ],
    files: [
      { path: 'src/hot.js', oldPath: null, changeType: 'M', linesAdded: 30, linesDeleted: 10, isHotspot: true },
      { path: 'gone.txt', oldPath: null, changeType: 'D', linesAdded: 0, linesDeleted: 5, isHotspot: false },
      { path: 'img.png', oldPath: null, changeType: 'A', linesAdded: null, linesDeleted: null, isHotspot: false },
    ],
  };

  it('has hash, message, author, +/-, notes and files with split bars and hotspot dots', () => {
    const c = inspectorModel(DETAIL, 2000);
    expect(c.sha).toBe('abcdef1234567');
    expect(c.short).toBe('abcdef1');
    expect(c.subject).toBe('Revert "thing"');
    expect(c.body).toBe('This reverts commit 1234567890.');
    expect(c.author).toBe('Ada');
    expect(c.added).toBe('+400');
    expect(c.deleted).toBe('−200');
    expect(c.branch).toBe(DASH);
    expect(c.notes.map((n) => n.kind)).toEqual(['revert', 'large_change', 'hotspot_touched']);
    expect(c.notes[0].text).toContain('1234567');
    expect(c.notes[1].text).toContain('600');
    expect(c.notes[2].text).toContain('hot.js');
    expect(c.nf).toBe('3 files');
    const [hot, gone, bin] = c.files;
    expect(hot).toMatchObject({ name: 'hot.js', dir: 'src', hot: true, aw: '75%', dw: '25%', openable: true });
    expect(gone.openable).toBe(false);
    expect(gone.hot).toBe(false);
    expect(bin.binary).toBe(true);
  });

  it('words the "hotspot touched without tests" note as a warning (CQUAL-007)', () => {
    const c = inspectorModel({ ...DETAIL, notes: [{ kind: 'hotspot_untested', paths: ['src/hot.js'] }] }, 2000);
    expect(c.notes).toHaveLength(1);
    expect(c.notes[0].text).toBe('Hotspot touched without tests · hot.js');
  });

  it('is null without a detail', () => {
    expect(inspectorModel(null)).toBeNull();
  });
});
