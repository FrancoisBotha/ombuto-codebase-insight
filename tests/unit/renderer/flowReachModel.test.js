// FLOW-005 (epic 27 FR-170, NFR-055): the pure view model behind the Hotspots
// Flow reach column, its breakdown tooltip and "Chokepoints only" filter, the
// file view's Flows panel and the Repository Settings Entry points list.
import { describe, it, expect } from 'vitest';
import {
  FLOW_PANEL_GROUPS,
  flowReachCell,
  flowReachTip,
  rankHotspotRows,
  flowPanelView,
  routeFlowScope,
  userEntryStatus,
} from '../../../src/renderer/lib/flowReachModel.js';

const row = (over = {}) => ({
  path: 'src/services/ledger.js', reachProd: 31, reachProdWeak: 34, reachTest: 4, totalProd: 38,
  chokepointCount: 0, byKind: { http_route: 29, main: 2 }, approximate: false, ...over,
});

describe('flowReachCell / flowReachTip (Hotspots column)', () => {
  it('shows reach_prod / total with a bar width proportional to the share', () => {
    const c = flowReachCell(row(), { hasTest: true });
    expect(c.text).toBe('31 / 38');
    expect(c.value).toBe(31);
    expect(c.bar).toBe(`${((31 / 38) * 100).toFixed(1)}%`);
    expect(c.chokepoint).toBe(false);
    expect(c.untested).toBe(false);
  });

  it('breaks the reach down by kind and reports the weak-edge count separately', () => {
    const tip = flowReachTip(row());
    expect(tip).toContain('Reached by 31 of 38 entry points (29 HTTP routes, 2 mains)');
    expect(tip).toContain('34 including name-only (weak) edges');
    expect(tip).toContain('4 tests');
  });

  it('uses singular kind labels and omits the weak line when it adds nothing', () => {
    const tip = flowReachTip(row({ reachProd: 1, reachProdWeak: 1, reachTest: 0, byKind: { cli_command: 1 } }));
    expect(tip).toContain('Reached by 1 of 38 entry points (1 CLI command)');
    expect(tip).not.toMatch(/weak/);
  });

  it('marks chokepoints with the epic 27 §6 tooltip and the approximate flag', () => {
    const c = flowReachCell(row({ chokepointCount: 9, approximate: true }), { hasTest: true });
    expect(c.chokepoint).toBe(true);
    expect(c.chokepointTip).toBe('Chokepoint for 9 entry points');
    expect(c.approximate).toBe(true);
    expect(flowReachTip(row({ chokepointCount: 1 }))).toContain('Chokepoint for 1 entry point');
  });

  it('marks a file untested only when has_test = 0 (hasTest false, not null)', () => {
    expect(flowReachCell(row(), { hasTest: false }).untested).toBe(true);
    expect(flowReachCell(row(), { hasTest: null }).untested).toBe(false);
    expect(flowReachCell(row(), {}).untested).toBe(false);
  });

  it('gives an unreached file 0 / M', () => {
    const c = flowReachCell(null, { totalProd: 38, hasTest: false });
    expect(c.text).toBe('0 / 38');
    expect(c.bar).toBe('0.0%');
    expect(c.untested).toBe(true);
    expect(flowReachTip(null, 38)).toContain('Reached by 0 of 38 entry points');
  });
});

describe('rankHotspotRows (sort and Chokepoints only)', () => {
  const files = [
    { path: 'a.js', rank: 1 }, { path: 'b.js', rank: 2 }, { path: 'c.js', rank: 3 }, { path: 'd.js', rank: 4 },
  ];
  const flow = new Map([
    ['b.js', row({ path: 'b.js', reachProd: 5, reachProdWeak: 5, chokepointCount: 2 })],
    ['c.js', row({ path: 'c.js', reachProd: 9, reachProdWeak: 9 })],
    ['d.js', row({ path: 'd.js', reachProd: 5, reachProdWeak: 7, chokepointCount: 1 })],
  ]);

  it('keeps the metric ranking by default', () => {
    expect(rankHotspotRows(files, flow, {}).map((f) => f.path)).toEqual(['a.js', 'b.js', 'c.js', 'd.js']);
  });

  it('sorts by flow reach, then weak reach, then the metric rank', () => {
    expect(rankHotspotRows(files, flow, { sort: 'flow' }).map((f) => f.path)).toEqual(['c.js', 'd.js', 'b.js', 'a.js']);
  });

  it('filters to chokepoints only', () => {
    expect(rankHotspotRows(files, flow, { chokepoints: true }).map((f) => f.path)).toEqual(['b.js', 'd.js']);
    expect(rankHotspotRows(files, flow, { chokepoints: true, sort: 'flow' }).map((f) => f.path)).toEqual(['d.js', 'b.js']);
  });
});

describe('flowPanelView (file view Flows panel)', () => {
  const e = (over) => ({
    entryId: over.entryId ?? over.label, kind: 'http_route', rule: 'express', label: 'GET /x', path: 'src/routes.js', line: 3,
    symbolId: 1, chokepoint: false, level: 'call', strong: true, dominatedFiles: 0, ...over,
  });
  const reach = {
    commitSha: 'c', path: 'src/services/ledger.js', reachProd: 4, reachProdWeak: 5, reachTest: 1, chokepointCount: 1,
    byKind: {}, approximate: true, totalProd: 38, totalTest: 12,
    groups: [
      { kind: 'http_route', entryPoints: [e({ label: 'GET /accounts', line: 10, chokepoint: true }), e({ label: 'POST /accounts', line: 22 })] },
      { kind: 'main', entryPoints: [e({ kind: 'main', label: 'main', path: 'src/main.js', line: 1, rule: 'package_json' })] },
      { kind: 'job', entryPoints: [e({ kind: 'job', label: 'nightly', path: 'src/jobs.js', line: 4 })] },
      { kind: 'message', entryPoints: [e({ kind: 'message', label: 'orders', path: 'src/consumers.js', line: 8, strong: false })] },
      { kind: 'public_api', entryPoints: [e({ kind: 'public_api', label: 'format', path: 'src/lib.js', line: 2, level: 'import' })] },
    ],
    tests: [e({ kind: 'test', label: 'ledger works', path: 'tests/ledger.test.js', line: 5 })],
  };

  it('defines the epic 27 §6 group order', () => {
    expect(FLOW_PANEL_GROUPS.map((g) => g.label)).toEqual([
      'HTTP routes', 'CLI commands', 'Mains', 'Jobs and messages', 'IPC and events', 'Public API', 'User',
    ]);
  });

  it('says "Reached by N of M entry points" and merges jobs and messages into one group', () => {
    const v = flowPanelView(reach);
    expect(v.has).toBe(true);
    expect(v.headline).toBe('Reached by 4 of 38 entry points');
    expect(v.groups.map((g) => g.label)).toEqual(['HTTP routes', 'Mains', 'Jobs and messages', 'Public API']);
    expect(v.groups[2].rows.map((r) => r.label)).toEqual(['nightly', 'orders']);
  });

  it('gives each row its label, path:line, chokepoint mark and a request flow scope for HTTP routes', () => {
    const v = flowPanelView(reach);
    const [get, post] = v.groups[0].rows;
    expect(get).toMatchObject({ label: 'GET /accounts', loc: 'src/routes.js:10', path: 'src/routes.js', line: 10, chokepoint: true });
    expect(get.flowScope).toEqual({ kind: 'route', path: 'src/routes.js', method: 'GET', route: '/accounts' });
    expect(post.chokepoint).toBe(false);
    expect(v.groups[1].rows[0].flowScope).toBeNull();
    expect(v.groups[2].rows[1].weak).toBe(true);
    expect(v.groups[3].rows[0].importLevel).toBe(true);
  });

  it('lists tests separately, collapsed by default, and flags approximate reach', () => {
    const v = flowPanelView(reach);
    expect(v.tests).toMatchObject({ label: 'Tests', count: 1, collapsed: true });
    expect(v.tests.rows[0].loc).toBe('tests/ledger.test.js:5');
    expect(v.approximate).toBe(true);
    expect(v.approximateTip).toMatch(/import/i);
    expect(v.weakNote).toContain('5 including name-only');
  });

  it('has nothing to show without an answer', () => {
    expect(flowPanelView(null).has).toBe(false);
  });

  // QFP-009 (epic 51 FR-256): the repository's totals, production and test apart.
  it('states the production and test entry point totals separately', () => {
    expect(flowPanelView(reach).totalsNote).toBe('In this repository: 38 entry points, 12 test entries');
  });

  it('states the totals for a repository with tests only', () => {
    const v = flowPanelView({ ...reach, reachProd: 0, reachProdWeak: 0, totalProd: 0, totalTest: 228, groups: [] });
    expect(v.headline).toBe('Reached by 0 of 0 entry points');
    expect(v.totalsNote).toBe('In this repository: 0 entry points, 228 test entries');
  });
});

describe('Hotspots Flow reach tooltip totals (QFP-009, FR-256)', () => {
  it('names the production and test entry point totals separately', () => {
    const c = flowReachCell(row(), { hasTest: true, totalTest: 228 });
    expect(c.tip).toContain('In this repository: 38 entry points, 228 test entries.');
    expect(flowReachTip(null, 153, 228)).toContain('In this repository: 153 entry points, 228 test entries.');
  });

  it('states the totals for a repository with tests only', () => {
    expect(flowReachTip(null, 0, 228)).toContain('In this repository: 0 entry points, 228 test entries.');
  });
});

describe('routeFlowScope', () => {
  it('parses METHOD /path labels and refuses anything else', () => {
    expect(routeFlowScope({ kind: 'http_route', label: 'delete /a/:id', path: 'r.js' })).toEqual({ kind: 'route', path: 'r.js', method: 'DELETE', route: '/a/:id' });
    expect(routeFlowScope({ kind: 'main', label: 'GET /x', path: 'r.js' })).toBeNull();
    expect(routeFlowScope({ kind: 'http_route', label: 'weird', path: 'r.js' })).toBeNull();
  });
});

describe('userEntryStatus (Repository Settings Entry points)', () => {
  it('flags unresolved entries and keeps resolved and pending ones quiet', () => {
    expect(userEntryStatus('resolved')).toMatchObject({ unresolved: false });
    expect(userEntryStatus('pending')).toMatchObject({ unresolved: false, label: 'Not applied yet' });
    for (const s of ['unknown_path', 'unknown_symbol', 'ambiguous_symbol', 'excluded']) {
      const st = userEntryStatus(s);
      expect(st.unresolved, s).toBe(true);
      expect(st.label.length, s).toBeGreaterThan(3);
    }
    expect(userEntryStatus('unknown_path').label).toBe('File not found');
  });
});
