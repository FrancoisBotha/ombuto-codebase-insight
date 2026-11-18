// Ownership view-model (OWNHI-005, epic 4 FR-026, FR-028): blame-age colour
// buckets from design tokens, the Files blame strip line lookup and tooltip,
// the Hotspots inspector's Authors / Top owner / Bus factor cells and Top
// Authors bars, and their "History unavailable" / "—" states.
import { describe, it, expect } from 'vitest';
import {
  BLAME_AGE_BUCKETS,
  BLAME_NONE,
  blameAgeColor,
  blameLineFn,
  blameStripNote,
  ownershipCells,
  topAuthorBars,
} from '../../../src/renderer/lib/ownershipModel.js';

const DAY = 86_400;
const HEAD_AT = Date.UTC(2026, 10, 1) / 1000;
const SHA1 = '1'.repeat(40);
const SHA2 = '2'.repeat(40);

const STRIP = {
  commitSha: 'a'.repeat(40), path: 'src/app.js', historyAvailable: true, blamed: true, lines: 6,
  headCommittedAt: HEAD_AT, oldestAt: HEAD_AT - 800 * DAY, newestAt: HEAD_AT - 2 * DAY,
  ranges: [
    { startLine: 1, endLine: 2, lineCount: 2, sha: SHA1, authoredAt: HEAD_AT - 800 * DAY, authorName: 'Ann Author' },
    { startLine: 3, endLine: 3, lineCount: 1, sha: SHA2, authoredAt: HEAD_AT - 2 * DAY, authorName: 'Bo Builder' },
    { startLine: 4, endLine: 5, lineCount: 2, sha: SHA2, authoredAt: HEAD_AT - 30 * DAY, authorName: 'Bo Builder' },
    { startLine: 6, endLine: 6, lineCount: 1, sha: SHA1, authoredAt: HEAD_AT - 200 * DAY, authorName: 'Ann Author' },
  ],
};

const OWN = {
  commitSha: 'a'.repeat(40), path: 'src/app.js', historyAvailable: true, blamed: true, lines: 100,
  authorCount: 3, busFactor: 1, topOwner: { name: 'Ann Author', email: 'ann@x.test', share: 0.93 },
  authors: [
    { name: 'Ann Author', email: 'ann@x.test', linesOwned: 93, share: 0.93, commitCount: 12 },
    { name: 'Bo Builder', email: 'bo@x.test', linesOwned: 5, share: 0.05, commitCount: 3 },
    { name: 'Cy Coder', email: 'cy@x.test', linesOwned: 2, share: 0.02, commitCount: 1 },
  ],
};

const cell = (cells, k) => cells.find((c) => c.k === k);

describe('blameAgeColor', () => {
  it('buckets age from new to old using design tokens only', () => {
    expect(BLAME_AGE_BUCKETS.map((b) => b.color)).toEqual([
      'var(--om-mint)', 'var(--om-mint-deep)', 'var(--om-gray-500)', 'var(--om-gray-700)',
    ]);
    for (const b of BLAME_AGE_BUCKETS) expect(b.color).toMatch(/^var\(--om-[a-z0-9-]+\)$/);
    expect(blameAgeColor(0)).toBe('var(--om-mint)');
    expect(blameAgeColor(6.9)).toBe('var(--om-mint)');
    expect(blameAgeColor(7)).toBe('var(--om-mint-deep)');
    expect(blameAgeColor(59)).toBe('var(--om-mint-deep)');
    expect(blameAgeColor(60)).toBe('var(--om-gray-500)');
    expect(blameAgeColor(364)).toBe('var(--om-gray-500)');
    expect(blameAgeColor(365)).toBe('var(--om-gray-700)');
    expect(blameAgeColor(5000)).toBe('var(--om-gray-700)');
  });

  it('treats a commit newer than HEAD as new, and unknown ages as no blame', () => {
    expect(blameAgeColor(-3)).toBe('var(--om-mint)');
    expect(blameAgeColor(null)).toBe(BLAME_NONE);
    expect(blameAgeColor(undefined)).toBe(BLAME_NONE);
    expect(blameAgeColor(Number.NaN)).toBe(BLAME_NONE);
    expect(BLAME_NONE).toMatch(/^var\(--om-/);
  });
});

describe('blameLineFn', () => {
  it('maps each line to its range colour and a tooltip with date and author', () => {
    const fn = blameLineFn(STRIP);
    expect(typeof fn).toBe('function');
    expect(fn(1).bg).toBe('var(--om-gray-700)');
    expect(fn(2).bg).toBe('var(--om-gray-700)');
    expect(fn(3).bg).toBe('var(--om-mint)');
    expect(fn(4).bg).toBe('var(--om-mint-deep)');
    expect(fn(6).bg).toBe('var(--om-gray-500)');
    const d1 = new Date((HEAD_AT - 800 * DAY) * 1000).toISOString().slice(0, 10);
    expect(fn(1).tip).toContain(d1);
    expect(fn(1).tip).toContain('Ann Author');
    expect(fn(3).tip).toContain('Bo Builder');
    expect(fn(3).tip).toContain(SHA2.slice(0, 7));
  });

  it('returns null for lines outside every blamed range', () => {
    const fn = blameLineFn(STRIP);
    expect(fn(0)).toBeNull();
    expect(fn(7)).toBeNull();
  });

  it('is null when the file was not blamed or history is unavailable', () => {
    expect(blameLineFn(null)).toBeNull();
    expect(blameLineFn({ ...STRIP, blamed: false, ranges: [] })).toBeNull();
    expect(blameLineFn({ ...STRIP, historyAvailable: false, blamed: false, ranges: [] })).toBeNull();
  });
});

describe('blameStripNote', () => {
  it('says history unavailable, not blamed (—), or nothing when blamed', () => {
    expect(blameStripNote(STRIP)).toBe('');
    expect(blameStripNote({ ...STRIP, historyAvailable: false, blamed: false, ranges: [] })).toBe('history unavailable');
    expect(blameStripNote({ ...STRIP, blamed: false, ranges: [] })).toBe('—');
    expect(blameStripNote(null)).toBe('—');
  });
});

describe('ownershipCells', () => {
  it('fills Authors, Top owner and Bus factor from the file ownership', () => {
    const cells = ownershipCells(OWN);
    expect(cells.map((c) => c.k)).toEqual(['Authors', 'Top owner', 'Bus factor']);
    expect(cell(cells, 'Authors').v).toBe('3');
    expect(cell(cells, 'Top owner').v).toBe('93%');
    expect(cell(cells, 'Top owner').u).toBe('Ann Author');
    expect(cell(cells, 'Bus factor').v).toBe('1');
    expect(cell(cells, 'Bus factor').u).toBe('at risk');
    expect(cell(ownershipCells({ ...OWN, busFactor: 2 }), 'Bus factor').u).toBe('people');
  });

  it('shows History unavailable, never zeros, when history is off', () => {
    for (const cells of [ownershipCells(OWN, { historyOff: true }), ownershipCells({ ...OWN, historyAvailable: false, blamed: false, authorCount: null, busFactor: null, topOwner: null, authors: [] })]) {
      for (const c of cells) {
        expect(c.v).toBe('History unavailable');
        expect(c.v).not.toMatch(/^0/);
      }
    }
  });

  it('shows — when the file was not blamed or ownership is not loaded', () => {
    const notBlamed = { ...OWN, blamed: false, authorCount: null, busFactor: null, topOwner: null, authors: [] };
    for (const cells of [ownershipCells(notBlamed), ownershipCells(null)]) {
      for (const c of cells) expect(c.v).toBe('—');
    }
  });
});

describe('topAuthorBars', () => {
  it('gives one bar per author, largest first, with share as width and label', () => {
    const bars = topAuthorBars(OWN);
    expect(bars.map((b) => b.name)).toEqual(['Ann Author', 'Bo Builder', 'Cy Coder']);
    expect(bars[0].pct).toBe('93%');
    expect(bars[0].w).toBe('93%');
    expect(bars[1].pct).toBe('5%');
    expect(bars[0].tip).toContain('93 lines');
    expect(bars[0].tip).toContain('12 commits');
  });

  it('is empty without blame or history', () => {
    expect(topAuthorBars(null)).toEqual([]);
    expect(topAuthorBars({ ...OWN, blamed: false, authors: [] })).toEqual([]);
    expect(topAuthorBars(OWN, { historyOff: true })).toEqual([]);
  });
});
