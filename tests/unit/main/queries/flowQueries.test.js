// Read-only flow reach queries (FLOW-004, epic 27 FR-168 / FR-169, NFR-055)
// over metric_entry_point, metric_flow_entry_file, metric_flow_file,
// metric_entry_point_cap and metric_entry_point_user. Seeded with hand-written
// metric_* rows shaped like FLOW-002 / FLOW-003 output, so every count is
// known: an HTTP route, a package.json main, an import-level CLI command, a
// public API function and a test file.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  getFlowReach,
  listFlowReach,
  getEntryPoints,
  FLOW_KIND_ORDER,
} from '../../../../src/main/queries/flowQueries.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const FILES = ['src/index.js', 'src/routes.js', 'src/users.js', 'src/db.js', 'src/fmt.js', 'bin/cli.py', 'lib/util.py', 'src/users.test.js'].map(
  (p) => ({ path: p, content: '// x\n' }),
);

const HTTP = 'http_route:src/routes.js#listUsers GET /users';
const MAIN = 'main:src/index.js#<module>';
const CLI = 'cli_command:bin/cli.py:10';
const API = 'public_api:src/db.js#unusedApi';
const TEST = 'test:src/users.test.js#<module>';

// [entry_id, kind, rule, label, path, line, source, reach_files]
const ENTRIES = [
  [HTTP, 'http_route', 'express', 'GET /users', 'src/routes.js', 4, 'raw_route', 3],
  [MAIN, 'main', 'package_json_main', 'src/index.js', 'src/index.js', 1, 'raw_entry_point', 4],
  [CLI, 'cli_command', 'click', 'cli sync', 'bin/cli.py', 10, 'raw_entry_point', 2],
  [API, 'public_api', 'exported_no_caller', 'unusedApi', 'src/db.js', 5, 'public_api', 2],
  [TEST, 'test', 'test_file', 'src/users.test.js', 'src/users.test.js', 1, 'test', 3],
];

// [entry_id, path, level, strong, dominated_files]
const ENTRY_FILES = [
  // HTTP route: routes → users → db; users dominates db (1 >= 0.5 × 2): chokepoint.
  [HTTP, 'src/routes.js', 'call', 1, 2],
  [HTTP, 'src/users.js', 'call', 1, 1],
  [HTTP, 'src/db.js', 'call', 1, 0],
  // Main: index → routes → users → db, fmt weak only. routes dominates 2 >= 1.5:
  // chokepoint; users dominates 1 < 1.5: not.
  [MAIN, 'src/index.js', 'call', 1, 3],
  [MAIN, 'src/routes.js', 'call', 1, 2],
  [MAIN, 'src/users.js', 'call', 1, 1],
  [MAIN, 'src/db.js', 'call', 1, 0],
  [MAIN, 'src/fmt.js', 'call', 0, 0],
  // CLI: import-level.
  [CLI, 'bin/cli.py', 'import', 1, 1],
  [CLI, 'lib/util.py', 'import', 1, 0],
  // Public API: db (entry file, never a chokepoint) → fmt.
  [API, 'src/db.js', 'call', 1, 1],
  [API, 'src/fmt.js', 'call', 1, 0],
  // Test: users.test → users → db; users is a chokepoint of the test.
  [TEST, 'src/users.test.js', 'call', 1, 2],
  [TEST, 'src/users.js', 'call', 1, 1],
  [TEST, 'src/db.js', 'call', 1, 0],
];

// [path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate]
const FLOW_FILES = [
  ['src/index.js', 1, 1, 0, 0, '{"main":1}', 0],
  ['src/routes.js', 2, 2, 0, 1, '{"http_route":1,"main":1}', 0],
  ['src/users.js', 2, 2, 1, 1, '{"http_route":1,"main":1}', 0],
  ['src/db.js', 3, 3, 1, 0, '{"http_route":1,"main":1,"public_api":1}', 0],
  ['src/fmt.js', 1, 2, 0, 0, '{"public_api":1}', 1],
  ['bin/cli.py', 1, 1, 0, 0, '{"cli_command":1}', 1],
  ['lib/util.py', 1, 1, 0, 0, '{"cli_command":1}', 1],
  ['src/users.test.js', 0, 0, 1, 0, '{}', 0],
];

function seedFlow(db, commitSha = COMMIT_A, { cap = { candidates: 1, kept: 1 }, users = true } = {}) {
  seedCommit(db, { commitSha, files: FILES });
  const ep = db.prepare(
    `INSERT INTO metric_entry_point (commit_sha, entry_id, kind, rule, label, path, line, symbol_id, source, reach_files)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  );
  for (const e of ENTRIES) ep.run(commitSha, ...e);
  const ef = db.prepare(
    'INSERT INTO metric_flow_entry_file (commit_sha, entry_id, path, level, strong, dominated_files) VALUES (?, ?, ?, ?, ?, ?)',
  );
  for (const r of ENTRY_FILES) ef.run(commitSha, ...r);
  const ff = db.prepare(
    `INSERT INTO metric_flow_file (commit_sha, path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const r of FLOW_FILES) ff.run(commitSha, ...r);
  if (cap) {
    db.prepare('INSERT INTO metric_entry_point_cap (commit_sha, source, cap_limit, candidates, kept) VALUES (?, ?, ?, ?, ?)').run(
      commitSha,
      'public_api',
      500,
      cap.candidates,
      cap.kept,
    );
  }
  if (users) {
    const u = db.prepare('INSERT INTO metric_entry_point_user (commit_sha, spec, position, status, entry_id) VALUES (?, ?, ?, ?, ?)');
    u.run(commitSha, 'src/missing.js', 0, 'unknown_path', null);
    u.run(commitSha, 'src/db.js#query', 1, 'resolved', 'user:src/db.js#query');
    u.run(commitSha, 'src/db.js#nope', 2, 'unknown_symbol', null);
  }
}

describe('flow reach queries (FLOW-004)', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });

  afterEach(() => t.cleanup());

  describe('getFlowReach', () => {
    it('returns the file counts, by-kind breakdown, approximate flag and totals', () => {
      seedFlow(db);
      const r = getFlowReach(db, COMMIT_A, 'src/users.js');
      expect(r).toMatchObject({
        commitSha: COMMIT_A,
        path: 'src/users.js',
        reachProd: 2,
        reachProdWeak: 2,
        reachTest: 1,
        chokepointCount: 1,
        byKind: { http_route: 1, main: 1 },
        approximate: false,
        totalProd: 4,
        totalTest: 1,
      });
    });

    it('groups production entry points by kind in the fixed order, with label, path, line, chokepoint, level and strong', () => {
      seedFlow(db);
      const r = getFlowReach(db, COMMIT_A, 'src/users.js');
      expect(r.groups.map((g) => g.kind)).toEqual(['http_route', 'main']);
      expect(r.groups[0].entryPoints).toEqual([
        expect.objectContaining({
          entryId: HTTP,
          kind: 'http_route',
          rule: 'express',
          label: 'GET /users',
          path: 'src/routes.js',
          line: 4,
          chokepoint: true,
          level: 'call',
          strong: true,
        }),
      ]);
      expect(r.groups[1].entryPoints).toEqual([
        expect.objectContaining({ entryId: MAIN, label: 'src/index.js', path: 'src/index.js', line: 1, chokepoint: false, level: 'call', strong: true }),
      ]);
    });

    it('lists the tests that reach the file separately, never in the groups', () => {
      seedFlow(db);
      const r = getFlowReach(db, COMMIT_A, 'src/users.js');
      expect(r.tests).toEqual([
        expect.objectContaining({ entryId: TEST, kind: 'test', label: 'src/users.test.js', path: 'src/users.test.js', line: 1, chokepoint: true, strong: true }),
      ]);
      for (const g of r.groups) expect(g.kind).not.toBe('test');
    });

    it('marks weak-only reach strong: false and import-level reach level: import, with the file approximate', () => {
      seedFlow(db);
      const fmt = getFlowReach(db, COMMIT_A, 'src/fmt.js');
      expect(fmt.approximate).toBe(true);
      expect(fmt.reachProd).toBe(1);
      expect(fmt.reachProdWeak).toBe(2);
      const byKind = Object.fromEntries(fmt.groups.map((g) => [g.kind, g.entryPoints]));
      expect(Object.keys(byKind)).toEqual(['main', 'public_api']);
      expect(byKind.main[0]).toMatchObject({ entryId: MAIN, strong: false, chokepoint: false });
      expect(byKind.public_api[0]).toMatchObject({ entryId: API, strong: true });

      const util = getFlowReach(db, COMMIT_A, 'lib/util.py');
      expect(util.approximate).toBe(true);
      expect(util.groups).toEqual([{ kind: 'cli_command', entryPoints: [expect.objectContaining({ entryId: CLI, level: 'import', strong: true })] }]);
    });

    it('never marks an entry point\'s own file as its chokepoint', () => {
      seedFlow(db);
      const db_ = getFlowReach(db, COMMIT_A, 'src/db.js');
      const api = db_.groups.find((g) => g.kind === 'public_api').entryPoints[0];
      expect(api).toMatchObject({ entryId: API, chokepoint: false });
      const routes = getFlowReach(db, COMMIT_A, 'src/routes.js');
      const http = routes.groups.find((g) => g.kind === 'http_route').entryPoints[0];
      expect(http.chokepoint).toBe(false); // the route's own file
      const main = routes.groups.find((g) => g.kind === 'main').entryPoints[0];
      expect(main.chokepoint).toBe(true); // dominates 2 of the main's 3 other files
    });

    it('answers zero counts and empty lists, not an error, for a file nothing reaches or a commit without flow data', () => {
      seedFlow(db);
      const empty = {
        commitSha: COMMIT_A,
        path: 'nope.js',
        reachProd: 0,
        reachProdWeak: 0,
        reachTest: 0,
        chokepointCount: 0,
        byKind: {},
        approximate: false,
        totalProd: 4,
        totalTest: 1,
        groups: [],
        tests: [],
      };
      expect(getFlowReach(db, COMMIT_A, 'nope.js')).toEqual(empty);
      expect(getFlowReach(db, COMMIT_B, 'src/users.js')).toMatchObject({ reachProd: 0, totalProd: 0, totalTest: 0, groups: [], tests: [] });
    });

    it('is a plain, JSON-serialisable object (sent over IPC)', () => {
      seedFlow(db);
      const r = getFlowReach(db, COMMIT_A, 'src/db.js');
      expect(JSON.parse(JSON.stringify(r))).toEqual(r);
    });
  });

  describe('listFlowReach', () => {
    it('returns per-file aggregates for Hotspots: reach_prod, reach_prod_weak, total production entry points, chokepoint_count, approximate', () => {
      seedFlow(db);
      const r = listFlowReach(db, COMMIT_A);
      expect(r.commitSha).toBe(COMMIT_A);
      expect(r.totalProd).toBe(4);
      expect(r.totalTest).toBe(1);
      expect(r.files).toHaveLength(FLOW_FILES.length);
      const users = r.files.find((f) => f.path === 'src/users.js');
      expect(users).toEqual({
        path: 'src/users.js',
        reachProd: 2,
        reachProdWeak: 2,
        reachTest: 1,
        totalProd: 4,
        chokepointCount: 1,
        byKind: { http_route: 1, main: 1 },
        approximate: false,
      });
      expect(r.files.find((f) => f.path === 'src/fmt.js')).toMatchObject({ reachProd: 1, reachProdWeak: 2, approximate: true });
    });

    it('orders by production reach, then path', () => {
      seedFlow(db);
      const paths = listFlowReach(db, COMMIT_A).files.map((f) => f.path);
      expect(paths).toEqual(['src/db.js', 'src/routes.js', 'src/users.js', 'bin/cli.py', 'lib/util.py', 'src/fmt.js', 'src/index.js', 'src/users.test.js']);
    });

    it('is scoped to the commit and empty, not an error, without flow data', () => {
      seedFlow(db);
      expect(listFlowReach(db, COMMIT_B)).toEqual({ commitSha: COMMIT_B, totalProd: 0, totalTest: 0, files: [] });
    });

    it('reads a malformed by_kind as an empty breakdown', () => {
      seedFlow(db);
      db.prepare("UPDATE metric_flow_file SET by_kind = 'not json' WHERE commit_sha = ? AND path = 'src/db.js'").run(COMMIT_A);
      expect(listFlowReach(db, COMMIT_A).files.find((f) => f.path === 'src/db.js').byKind).toEqual({});
    });
  });

  describe('getEntryPoints', () => {
    it('lists every entry point with kind, rule, source, location and reach_files, production kinds in order then tests', () => {
      seedFlow(db);
      const r = getEntryPoints(db, COMMIT_A);
      expect(r.commitSha).toBe(COMMIT_A);
      expect(r.entryPoints.map((e) => e.entryId)).toEqual([HTTP, CLI, MAIN, API, TEST]);
      expect(r.entryPoints[0]).toEqual({
        entryId: HTTP,
        kind: 'http_route',
        rule: 'express',
        source: 'raw_route',
        label: 'GET /users',
        path: 'src/routes.js',
        line: 4,
        symbolId: null,
        reachFiles: 3,
        level: 'call',
      });
      expect(r.entryPoints.find((e) => e.entryId === CLI)).toMatchObject({ source: 'raw_entry_point', rule: 'click', reachFiles: 2, level: 'import' });
      expect(r.counts).toEqual({ total: 5, prod: 4, test: 1, byKind: { cli_command: 1, http_route: 1, main: 1, public_api: 1, test: 1 } });
    });

    it('reports the public API cap state', () => {
      seedFlow(db);
      expect(getEntryPoints(db, COMMIT_A).publicApiCap).toEqual({ limit: 500, candidates: 1, kept: 1, capped: false });
      seedFlow(db, COMMIT_B, { cap: { candidates: 1234, kept: 500 }, users: false });
      expect(getEntryPoints(db, COMMIT_B).publicApiCap).toEqual({ limit: 500, candidates: 1234, kept: 500, capped: true });
    });

    it('lists the unresolved user entry points in setting order, leaving out resolved ones', () => {
      seedFlow(db);
      expect(getEntryPoints(db, COMMIT_A).unresolvedUser).toEqual([
        { spec: 'src/missing.js', position: 0, status: 'unknown_path' },
        { spec: 'src/db.js#nope', position: 2, status: 'unknown_symbol' },
      ]);
    });

    it('answers empty, not an error, for a commit without entry points', () => {
      expect(getEntryPoints(db, COMMIT_B)).toEqual({
        commitSha: COMMIT_B,
        counts: { total: 0, prod: 0, test: 0, byKind: {} },
        entryPoints: [],
        publicApiCap: null,
        unresolvedUser: [],
      });
    });
  });

  it('FLOW_KIND_ORDER puts the production kinds in the epic §6 order, tests last', () => {
    expect(FLOW_KIND_ORDER).toEqual(['http_route', 'cli_command', 'main', 'job', 'message', 'ipc', 'event', 'public_api', 'user', 'test']);
  });
});
