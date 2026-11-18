// Pure view-model for the epic 6 module-structure UI (MODST-008): the Files
// Dependencies tab rows with CYCLE flags (FR-038) and the Hotspots "Changes
// Together With" rows with coupling score and NO IMPORT tag (FR-040).
import { describe, it, expect } from 'vitest';
import { fileDependencyView, cochangeRows } from '../../../src/renderer/lib/structureModel.js';

const SHA = 'a'.repeat(40);

describe('fileDependencyView', () => {
  it('maps imports and importers to rows with name, dir, import count and the CYCLE flag', () => {
    const v = fileDependencyView({
      commitSha: SHA, path: 'src/b/three.js', modulePath: 'src/b', inCycle: true, cycleId: 1,
      imports: [{ path: 'src/a/one.js', modulePath: 'src/a', importCount: 2, inCycle: true }],
      importers: [
        { path: 'src/c/four.js', modulePath: 'src/c', importCount: 1, inCycle: false },
        { path: 'main.js', modulePath: '.', importCount: 1, inCycle: false },
      ],
    });
    expect(v.analysed).toBe(true);
    expect(v.inCycle).toBe(true);
    expect(v.imports).toHaveLength(1);
    expect(v.imports[0]).toMatchObject({ key: 'src/a/one.js', path: 'src/a/one.js', name: 'one.js', dir: 'src/a', cycle: true });
    expect(v.imports[0].tip).toContain('src/a');
    expect(v.importers.map((r) => r.path)).toEqual(['src/c/four.js', 'main.js']);
    expect(v.importers[0].cycle).toBe(false);
    expect(v.importers[1]).toMatchObject({ name: 'main.js', dir: '' });
  });

  it('is not analysed without a module graph (null answer or modulePath null)', () => {
    expect(fileDependencyView(null)).toEqual({ analysed: false, inCycle: false, imports: [], importers: [] });
    expect(fileDependencyView({ commitSha: SHA, path: 'x.js', modulePath: null, inCycle: false, cycleId: null, imports: [], importers: [] }))
      .toEqual({ analysed: false, inCycle: false, imports: [], importers: [] });
  });

  it('is analysed with empty lists when the file has no imports or importers', () => {
    const v = fileDependencyView({ commitSha: SHA, path: 'x.js', modulePath: '.', inCycle: false, cycleId: null, imports: [], importers: [] });
    expect(v).toEqual({ analysed: true, inCycle: false, imports: [], importers: [] });
  });
});

describe('cochangeRows', () => {
  it('maps partners to rows with a two-decimal coupling score and the NO IMPORT flag', () => {
    const rows = cochangeRows({
      commitSha: SHA, path: 'src/a.js',
      partners: [
        { path: 'src/b/x.js', coCommits: 7, support: 0.07, confidence: 0.7123, hasImportEdge: false },
        { path: 'y.js', coCommits: 3, support: 0.03, confidence: 0.3, hasImportEdge: true },
      ],
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ key: 'src/b/x.js', path: 'src/b/x.js', name: 'x.js', dir: 'src/b', score: '0.71', hidden: true });
    expect(rows[0].tip).toMatch(/7 commits/);
    expect(rows[1]).toMatchObject({ name: 'y.js', dir: '', score: '0.30', hidden: false });
  });

  it('is empty without an answer or partners', () => {
    expect(cochangeRows(null)).toEqual([]);
    expect(cochangeRows({ commitSha: SHA, path: 'a', partners: [] })).toEqual([]);
  });
});
