// Pure view-model for the Code Quality screen (CQUAL-008, epic 7 FR-047).
import { describe, it, expect } from 'vitest';
import {
  TODO_AMBER_DAYS,
  QUALITY_TAB_KEYS,
  qualityStatCells,
  qualityTabs,
  cloneRows,
  deadCodeRows,
  smellRows,
  todoRows,
  undocumentedRows,
  untestedRows,
  testTiles,
} from '../../../src/renderer/lib/qualityModel.js';

const STATS = {
  commitSha: 'c', available: true,
  duplication: { clusters: 3, instances: 7, duplicatedLines: 120, totalLines: 4000, share: 0.03 },
  deadCode: { count: 5, unreferencedExports: 3, unimportedFiles: 1, unusedPrivates: 1, possibleDynamicUse: 1 },
  smells: { count: 9, bySeverity: { info: 2, warning: 6, error: 1 } },
  docsTodos: { count: 14, todos: 4, undocumentedExports: 10, filesWithUndocumentedExports: 3 },
  tests: { count: 6, untestedFiles: 6, testedFiles: 4, sourceFiles: 10, testFiles: 5, testToSourceRatio: 0.5 },
  counts: { duplication: 3, deadCode: 5, smells: 9, docsTodos: 14, tests: 6 },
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
    expect(by['Test : source files'].v).toBe('0.50');
    expect(by['Untested files'].v).toBe('6');
  });

  it('renders dashes in the stat strip without stats', () => {
    const cells = qualityStatCells(null);
    expect(cells).toHaveLength(6);
    for (const c of cells) expect(c.v).toBe('—');
  });

  it('gives all five tabs a count pill from stats.counts', () => {
    const tabs = qualityTabs(STATS, 'dead');
    expect(tabs.map((t) => t.k)).toEqual(QUALITY_TAB_KEYS);
    expect(tabs.map((t) => t.l)).toEqual(['Duplication', 'Dead Code', 'Type Safety', 'Docs & TODOs', 'Tests']);
    expect(tabs.map((t) => t.n)).toEqual(['3', '5', '9', '14', '6']);
    expect(tabs.find((t) => t.k === 'dead').active).toBe(true);
    expect(qualityTabs(null, 'dup').map((t) => t.n)).toEqual(['—', '—', '—', '—', '—']);
  });

  it('maps duplication clusters to rows with linkable instances', () => {
    const rows = cloneRows({
      clusters: [
        { clusterId: 1, lineCount: 20, instanceCount: 2, tokenCount: 150, similarity: 100, kind: 'exact', instances: [
          { path: 'src/a/x.js', startLine: 10, endLine: 29, lines: 20 },
          { path: 'src/b/y.js', startLine: 40, endLine: 59, lines: 20 },
        ] },
        { clusterId: 2, lineCount: 15, instanceCount: 2, tokenCount: 90, similarity: 84, kind: 'near', instances: [
          { path: 'z.js', startLine: 1, endLine: 15, lines: 15 },
          { path: 'w.js', startLine: 3, endLine: 17, lines: 15 },
        ] },
      ],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0].kind).toBe('Exact');
    expect(rows[1].kind).toBe('Near');
    expect(rows[0].sim).toBe('100%');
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

  it('maps undocumented-export files to rows with the first symbol lines', () => {
    const rows = undocumentedRows({ undocumented: [{ path: 'src/a.js', undocumentedExports: 2, startLine: 4, endLine: 8, symbols: [{ name: 'f' }, { name: 'g' }] }] });
    expect(rows[0]).toMatchObject({ path: 'src/a.js', startLine: 4, endLine: 8, n: 2 });
    expect(rows[0].symbols).toBe('f, g');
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
