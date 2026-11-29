// Pure view-model for the Code Quality screen (CQUAL-008, epic 7 FR-047).
import { describe, it, expect } from 'vitest';
import {
  TODO_AMBER_DAYS,
  QUALITY_TAB_KEYS,
  qualityStatCells,
  qualityTabs,
  cloneRows,
  deadCodeRows,
  deadCodeGroups,
  deadCodeFileGroups,
  DEAD_CODE_FILE_GROUP_MIN,
  deadCodeCounts,
  deadReasonFilters,
  DEAD_REASON_FILTERS,
  DEAD_CODE_EXCLUSIONS,
  smellRows,
  todoRows,
  untestedRows,
  testTiles,
  inlineTestedRows,
  INLINE_TESTS_TAG,
  SMELL_SECTION_NOTE,
  ROW_CAP,
  visibleRows,
  remainingRows,
  showMoreLabel,
  showAllLabel,
  rowCap,
} from '../../../src/renderer/lib/qualityModel.js';

const STATS = {
  commitSha: 'c', available: true,
  duplication: { clusters: 3, instances: 7, duplicatedLines: 120, totalLines: 4000, share: 0.03 },
  deadCode: { count: 5, unreferencedExports: 3, unimportedFiles: 1, unusedPrivates: 1, possibleDynamicUse: 1 },
  smells: { count: 9, bySeverity: { info: 2, warning: 6, error: 1 } },
  docsTodos: { count: 4, todos: 4 },
  tests: { count: 6, untestedFiles: 6, testedFiles: 4, sourceFiles: 10, testFiles: 5, testToSourceRatio: 0.5 },
  counts: { duplication: 3, deadCode: 5, smells: 9, docsTodos: 4, tests: 6 },
};

describe('qualityModel', () => {
  it('builds the stat strip from the real counts', () => {
    const cells = qualityStatCells(STATS);
    const by = Object.fromEntries(cells.map((c) => [c.k, c]));
    expect(by['Duplicated lines'].v).toBe('3.0%');
    expect(by['Duplicated lines'].sub).toContain('3 clone groups');
    expect(by['Dead code'].v).toBe('5');
    expect(by['Type safety'].v).toBe('9');
    expect(by['TODO / FIXME / HACK'].v).toBe('4');
    // DUPACC-008: no undocumented-export subtitle on the TODO stat.
    expect(by['TODO / FIXME / HACK'].sub).toBe('');
    expect(cells.map((c) => `${c.k} ${c.sub}`).join(' ')).not.toMatch(/undocumented/i);
    expect(by['Test to source file ratio'].v).toBe('0.50');
    expect(by['Source files without a mapped test'].v).toBe('6');
  });

  it('renders dashes in the stat strip without stats', () => {
    const cells = qualityStatCells(null);
    expect(cells).toHaveLength(6);
    for (const c of cells) expect(c.v).toBe('—');
  });

  it('gives all five tabs a count pill from stats.counts', () => {
    const tabs = qualityTabs(STATS, 'dead');
    expect(tabs.map((t) => t.k)).toEqual(QUALITY_TAB_KEYS);
    expect(tabs.map((t) => t.l)).toEqual(['Duplication', 'Dead Code', 'Type Safety', 'TODOs', 'Tests']);
    expect(tabs.map((t) => t.n)).toEqual(['3', '5', '9', '4', '6']);
    expect(tabs.find((t) => t.k === 'dead').active).toBe(true);
    expect(qualityTabs(null, 'dup').map((t) => t.n)).toEqual(['—', '—', '—', '—', '—']);
  });

  it('maps duplication clusters to rows with linkable instances', () => {
    const rows = cloneRows({
      clusters: [
        { clusterId: 1, lineCount: 20, instanceCount: 2, sharedTokens: 150, kind: 'exact', instances: [
          { path: 'src/a/x.js', startLine: 10, endLine: 29, lines: 20 },
          { path: 'src/b/y.js', startLine: 40, endLine: 59, lines: 20 },
        ] },
        { clusterId: 2, lineCount: 15, instanceCount: 2, sharedTokens: 90, kind: 'structural', instances: [
          { path: 'z.js', startLine: 1, endLine: 15, lines: 15 },
          { path: 'w.js', startLine: 3, endLine: 17, lines: 15 },
        ] },
      ],
    });
    expect(rows).toHaveLength(2);
    // DUPACC-007: verified match kinds; no "Near" label and no Dice similarity.
    expect(rows[0].kind).toBe('Exact');
    expect(rows[1].kind).toBe('Structural');
    expect(rows[0].sharedTokens).toBe('150');
    expect(rows[0]).not.toHaveProperty('sim');
    expect(rows[0].instances[0]).toMatchObject({ path: 'src/a/x.js', startLine: 10, endLine: 29, name: 'x.js:10–29', dir: 'src/a' });
    expect(cloneRows(null)).toEqual([]);
  });

  it('labels every dead-code finding "likely" and carries the possible-dynamic-use flag', () => {
    const rows = deadCodeRows({
      findings: [
        { id: 1, path: 'src/a.js', reason: 'unreferenced_export', symbolName: 'foo', startLine: 3, endLine: 9, possibleDynamicUse: true, likely: true },
        { id: 2, path: 'src/b.js', reason: 'unimported_file', symbolName: null, startLine: 1, endLine: 40, possibleDynamicUse: false, likely: true },
      ],
    });
    expect(rows.map((r) => r.likely)).toEqual(['likely', 'likely']);
    expect(rows[0].dynamic).toBe(true);
    expect(rows[1].dynamic).toBe(false);
    expect(rows[0].name).toBe('foo');
    expect(rows[1].name).toBe('b.js');
    expect(rows[0].reasonLabel).toBe('Unreferenced export');
    expect(rows[1].reasonLabel).toBe('Unimported file');
    expect(rows[0]).toMatchObject({ path: 'src/a.js', startLine: 3, endLine: 9 });
  });

  describe('dead-code groups, reason filter and counts (DEADC-013)', () => {
    const FINDINGS = [
      { id: 1, path: 'src/a.js', reason: 'unreferenced_export', symbolName: 'dyn', startLine: 3, endLine: 9, possibleDynamicUse: true },
      { id: 2, path: 'src/b.js', reason: 'unimported_file', symbolName: null, startLine: 1, endLine: 40, possibleDynamicUse: false },
      { id: 3, path: 'src/c.js', reason: 'test_only_use', symbolName: 'helper', startLine: 5, endLine: 8, possibleDynamicUse: false },
      { id: 4, path: 'src/d.js', reason: 'unused_private', symbolName: 'priv', startLine: 2, endLine: 4, possibleDynamicUse: false },
      { id: 5, path: 'src/e.js', reason: 'test_only_use', symbolName: 'both', startLine: 1, endLine: 2, possibleDynamicUse: true },
    ];
    const rows = () => deadCodeRows({ findings: FINDINGS });

    it('labels test_only_use "Used only by tests" and marks confident rows', () => {
      const r = rows();
      expect(r.find((x) => x.key === 3).reasonLabel).toBe('Used only by tests');
      expect(r.find((x) => x.key === 3).testOnly).toBe(true);
      expect(r.find((x) => x.key === 2).confident).toBe(true);
      expect(r.find((x) => x.key === 1).confident).toBe(false);
      expect(r.find((x) => x.key === 5).confident).toBe(false);
    });

    it('lists confident findings first and puts test-only findings in their own group', () => {
      const g = deadCodeGroups(rows(), 'all');
      expect(g.main.map((x) => x.key)).toEqual([2, 4, 1]);
      expect(g.testOnly.map((x) => x.key)).toEqual([3, 5]);
      // A possible-dynamic-use row keeps its flag in either group.
      expect(g.main.find((x) => x.key === 1).dynamic).toBe(true);
      expect(g.testOnly.find((x) => x.key === 5).dynamic).toBe(true);
    });

    it('filters by reason', () => {
      expect(deadCodeGroups(rows(), 'unreferenced_export')).toMatchObject({ testOnly: [] });
      expect(deadCodeGroups(rows(), 'unreferenced_export').main.map((x) => x.key)).toEqual([1]);
      expect(deadCodeGroups(rows(), 'unimported_file').main.map((x) => x.key)).toEqual([2]);
      expect(deadCodeGroups(rows(), 'unused_private').main.map((x) => x.key)).toEqual([4]);
      const t = deadCodeGroups(rows(), 'test_only_use');
      expect(t.main).toEqual([]);
      expect(t.testOnly.map((x) => x.key)).toEqual([3, 5]);
      // An unknown filter value is "All".
      expect(deadCodeGroups(rows(), 'nope').main).toHaveLength(3);
    });

    it('offers the five reason filters with their counts', () => {
      expect(DEAD_REASON_FILTERS.map(([k]) => k)).toEqual(['all', 'unreferenced_export', 'unimported_file', 'unused_private', 'test_only_use']);
      const f = deadReasonFilters(rows(), 'unused_private');
      expect(f.map((x) => x.l)).toEqual(['All', 'Unreferenced export', 'Unimported file', 'Unused private', 'Used only by tests']);
      expect(f.map((x) => x.n)).toEqual(['5', '1', '1', '1', '2']);
      expect(f.find((x) => x.active).k).toBe('unused_private');
    });

    describe('grouped by file (QFP-002, epic 51 FR-250)', () => {
      const exp = (id, path, extra = {}) => ({ id, path, reason: 'unreferenced_export', symbolName: `C${id}`, startLine: id, endLine: id, possibleDynamicUse: false, ...extra });
      const many = (n, path, from = 100) => Array.from({ length: n }, (_, i) => exp(from + i, path));

      it('sets the group threshold to 5', () => {
        expect(DEAD_CODE_FILE_GROUP_MIN).toBe(5);
      });

      it('collapses 5 or more findings with the same file and reason into one group row', () => {
        const r = deadCodeRows({ findings: [exp(1, 'src/a.js'), ...many(31, 'packages/schemas/src/text/lineBreak.ts')] });
        const e = deadCodeFileGroups(r);
        expect(e).toHaveLength(2);
        expect(e[0]).toMatchObject({ key: 1 });
        expect(e[0].group).toBeFalsy();
        const g = e[1];
        expect(g.group).toBe(true);
        expect(g.label).toBe('31 unreferenced exports in lineBreak.ts');
        expect(g).toMatchObject({ path: 'packages/schemas/src/text/lineBreak.ts', reason: 'unreferenced_export', count: 31 });
        expect(g.rows.map((x) => x.key)).toEqual(many(31, '').map((f) => f.id));
        // Each member keeps what is needed to open Files at its line.
        expect(g.rows[0]).toMatchObject({ path: 'packages/schemas/src/text/lineBreak.ts', startLine: 100, endLine: 100 });
        expect(typeof g.key).toBe('string');
      });

      it('groups exactly 5 but leaves 4 in a file as individual rows', () => {
        const r = deadCodeRows({ findings: [...many(5, 'src/five.js', 10), ...many(4, 'src/four.js', 20)] });
        const e = deadCodeFileGroups(r);
        expect(e.filter((x) => x.group).map((x) => x.label)).toEqual(['5 unreferenced exports in five.js']);
        expect(e.filter((x) => !x.group).map((x) => x.key)).toEqual([20, 21, 22, 23]);
      });

      it('groups by file and reason, not by file alone, and keeps the first member’s place', () => {
        const priv = (id) => exp(id, 'src/m.js', { reason: 'unused_private' });
        const r = deadCodeRows({ findings: [exp(1, 'src/x.js'), ...many(3, 'src/m.js'), priv(50), priv(51), priv(52), priv(53), priv(54), exp(2, 'src/y.js')] });
        const e = deadCodeFileGroups(r);
        expect(e.map((x) => (x.group ? x.label : x.key))).toEqual([1, 100, 101, 102, '5 unused privates in m.js', 2]);
      });

      it('names test-only groups and keeps the dynamic flag', () => {
        const r = deadCodeRows({ findings: Array.from({ length: 6 }, (_, i) => exp(i + 1, 'src/t.js', { reason: 'test_only_use', possibleDynamicUse: i === 0 })) });
        const [g] = deadCodeFileGroups(r);
        expect(g.label).toBe('6 exports used only by tests in t.js');
        expect(g.dynamic).toBe(true);
      });

      it('does not change the counts: filters and counts still count findings', () => {
        const r = deadCodeRows({ findings: many(31, 'src/lineBreak.ts') });
        expect(deadReasonFilters(r).find((f) => f.k === 'unreferenced_export').n).toBe('31');
        expect(deadCodeCounts(r).total).toBe(31);
        expect(deadCodeFileGroups(r)).toHaveLength(1);
        expect(deadCodeFileGroups(null)).toEqual([]);
      });
    });

    it('counts confident, possible dynamic use and test-only findings', () => {
      expect(deadCodeCounts(rows())).toEqual({ confident: 2, dynamic: 2, testOnly: 2, total: 5 });
      expect(deadCodeCounts([])).toEqual({ confident: 0, dynamic: 0, testOnly: 0, total: 0 });
    });

    it('shows the uncertain counts the stat strip leaves out of the dead-code score', () => {
      const cell = qualityStatCells({ ...STATS, deadCode: { ...STATS.deadCode, testOnlyUse: 2 } }).find((c) => c.k === 'Dead code');
      expect(cell.v).toBe('5');
      expect(cell.sub).toContain('not counted: 1 dynamic · 2 test-only');
    });

    it('says what the dead-code analysis leaves out', () => {
      expect(DEAD_CODE_EXCLUSIONS).toBe('tests, fixtures, generated files, .d.ts files and package entries are not analysed');
    });
  });

  it('maps smells to rows with their line', () => {
    const rows = smellRows({ findings: [{ id: 1, path: 'src/a.ts', line: 7, startLine: 7, endLine: 7, language: 'typescript', ruleId: 'ts/any', severity: 'warning', message: 'explicit any' }] });
    expect(rows[0]).toMatchObject({ path: 'src/a.ts', startLine: 7, endLine: 7, rule: 'ts/any', loc: 'src/a.ts:7' });
  });

  it('highlights TODO rows aged 2 years or more in amber and orders them oldest first', () => {
    expect(TODO_AMBER_DAYS).toBe(730);
    const rows = todoRows({
      todos: [
        { path: 'a.js', line: 1, startLine: 1, endLine: 1, tag: 'TODO', text: 'young', authorName: 'x', ageDays: 729 },
        { path: 'b.js', line: 2, startLine: 2, endLine: 2, tag: 'FIXME', text: 'old', authorName: 'y', ageDays: 730 },
        { path: 'c.js', line: 3, startLine: 3, endLine: 3, tag: 'HACK', text: 'unknown', authorName: null, ageDays: null },
      ],
    });
    expect(rows.map((r) => r.text)).toEqual(['old', 'young', 'unknown']);
    expect(rows[0].aged).toBe(true);
    expect(rows[0].afg).toBe('var(--om-warning)');
    expect(rows[1].aged).toBe(false);
    expect(rows[1].afg).not.toBe('var(--om-warning)');
    expect(rows[2].aged).toBe(false);
    expect(rows[2].age).toBe('—');
  });

  it('has no undocumented-export rows (DUPACC-008)', async () => {
    const model = await import('../../../src/renderer/lib/qualityModel.js');
    expect(model).not.toHaveProperty('undocumentedRows');
  });

  it('sorts untested files by churn, most changed first, unknown churn last', () => {
    const rows = untestedRows({
      files: [
        { path: 'low.js', churnCommits: 2, churnLines: 10, startLine: 1, endLine: 5 },
        { path: 'none.js', churnCommits: null, churnLines: null, startLine: 1, endLine: 5 },
        { path: 'high.js', churnCommits: 30, churnLines: 400, startLine: 1, endLine: 90 },
        { path: 'mid.js', churnCommits: 2, churnLines: 50, startLine: 1, endLine: 5 },
      ],
    });
    expect(rows.map((r) => r.path)).toEqual(['high.js', 'mid.js', 'low.js', 'none.js']);
    expect(rows[0].churn).toBe('30 changes');
    expect(rows[0]).toMatchObject({ startLine: 1, endLine: 90 });
  });

  it('builds the Tests tiles', () => {
    const tiles = testTiles(STATS);
    expect(tiles.map((t) => t.v)).toEqual(['0.50', '5', '10', '6']);
    expect(testTiles(null).every((t) => t.v === '—')).toBe(true);
  });
});

// TSAFE-006 (epic 40 §4.6): the Type Safety note and inline-tested files.
describe('qualityModel · Type Safety note and inline tests (TSAFE-006)', () => {
  const INLINE = { ...STATS, tests: { ...STATS.tests, inlineTestedFiles: 3 } };

  it('the Type Safety note says test code is not checked and each rule counts once per file', () => {
    expect(SMELL_SECTION_NOTE).toMatch(/Test files and Rust #\[cfg\(test\)\] modules are not checked/);
    expect(SMELL_SECTION_NOTE).toMatch(/Smells are not scored: the quality score counts anti-patterns instead, each rule once per file/);
  });

  it('the Test : source stat sub-label mentions files tested by inline tests', () => {
    const cell = qualityStatCells(INLINE).find((c) => c.k === 'Test to source file ratio');
    expect(cell.sub).toBe('5 / 10 · 3 with inline tests');
    // None: the sub-label stays as before.
    expect(qualityStatCells(STATS).find((c) => c.k === 'Test to source file ratio').sub).toBe('5 / 10');
  });

  it('the Test : source tile mentions inline tests', () => {
    expect(testTiles(INLINE)[0].sub).toBe('file counts, not line coverage · 3 with inline tests');
    expect(testTiles(STATS)[0].sub).toBe('file counts, not line coverage');
  });

  it('marks inline-tested files with an "inline tests" tag, by path', () => {
    const rows = inlineTestedRows({
      inlineTested: [
        { path: 'src/z.rs', startLine: 40, endLine: 60, modules: 1 },
        { path: 'src/a.rs', startLine: 3, endLine: 9, modules: 2 },
      ],
    });
    expect(INLINE_TESTS_TAG).toBe('inline tests');
    expect(rows.map((r) => r.path)).toEqual(['src/a.rs', 'src/z.rs']);
    expect(rows[0]).toMatchObject({ key: 'src/a.rs', startLine: 3, endLine: 9, tag: 'inline tests', tone: 'green', modules: '2 test modules' });
    expect(rows[1].modules).toBe('1 test module');
    expect(inlineTestedRows(null)).toEqual([]);
  });
});

// CQPERF-004 (epic 24): each list draws at most ROW_CAP rows at first, with
// "Show 100 more" and "Show all N" beneath it.
describe('qualityModel row caps (CQPERF-004)', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ key: i }));

  it('caps lists at 100 rows', () => {
    expect(ROW_CAP).toBe(100);
  });

  it('visibleRows slices to the shown count', () => {
    expect(visibleRows(rows(250), 100)).toHaveLength(100);
    expect(visibleRows(rows(250), 200).map((r) => r.key).slice(-1)).toEqual([199]);
    expect(visibleRows(rows(40), 100)).toHaveLength(40);
    expect(visibleRows(rows(250), Infinity)).toHaveLength(250);
    expect(visibleRows(null, 100)).toEqual([]);
  });

  it('remainingRows counts the rows not yet drawn, never below zero', () => {
    expect(remainingRows(rows(250), 100)).toBe(150);
    expect(remainingRows(rows(250), 300)).toBe(0);
    expect(remainingRows(rows(100), 100)).toBe(0);
    expect(remainingRows(rows(250), Infinity)).toBe(0);
    expect(remainingRows(undefined, 100)).toBe(0);
  });

  it('showMoreLabel names the next step, at most 100', () => {
    expect(showMoreLabel(150)).toBe('Show 100 more');
    expect(showMoreLabel(100)).toBe('Show 100 more');
    expect(showMoreLabel(37)).toBe('Show 37 more');
  });

  it('showAllLabel uses the query total when it exceeds the returned rows, with thousands separators', () => {
    expect(showAllLabel(1527, 500)).toBe(`Show all ${(1527).toLocaleString()}`);
    expect(showAllLabel(1527, 500)).toBe('Show all 1,527');
    expect(showAllLabel(250, 250)).toBe('Show all 250');
    expect(showAllLabel(null, 2500)).toBe('Show all 2,500');
    expect(showAllLabel(10, 250)).toBe('Show all 250');
  });

  it('rowCap bundles the visible slice, the remaining count and both labels', () => {
    const c = rowCap(rows(1200), 100, 1527);
    expect(c.visible).toHaveLength(100);
    expect(c.remaining).toBe(1100);
    expect(c.more).toBe(true);
    expect(c.moreLabel).toBe('Show 100 more');
    expect(c.allLabel).toBe('Show all 1,527');
    const small = rowCap(rows(100), 100);
    expect(small.visible).toHaveLength(100);
    expect(small.more).toBe(false);
    expect(rowCap(rows(150), 200).more).toBe(false);
  });
});
