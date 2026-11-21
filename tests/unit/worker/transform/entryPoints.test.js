// metric_entry_point (FLOW-002, epic 27 FR-167; src/worker/transform/entryPoints.js):
// every entry point source combined per commit (program mains from
// raw_entry_point, HTTP routes from raw_route, tests, user-defined entry
// points and the capped public API fallback), with stable entry ids and the
// Epic 15 exclusions applied.
import { describe, it, expect } from 'vitest';
import { PUBLIC_API_CAP, computeEntryPoints, entryIdOf } from '../../../../src/worker/transform/entryPoints.js';

const file = (path, blobSha, extra = {}) => ({ path, blobSha, language: 'go', isTest: false, isGenerated: false, ...extra });
const sym = (id, blobSha, name, extra = {}) => ({
  id,
  blobSha,
  kind: 'function',
  name,
  qualifiedName: name,
  isExported: 0,
  startLine: id,
  ...extra,
});
const edge = (fromSymbolId, toSymbolId, fromPath, toPath, resolution = 'exact') => ({ fromSymbolId, toSymbolId, fromPath, toPath, resolution });

const bySource = (out, source) => out.entries.filter((e) => e.source === source);
const ids = (rows) => rows.map((e) => e.entryId).sort();

/** A small Go-ish commit: cmd/main.go's main calls svc.Run, which calls util.Helper. */
function base(overrides = {}) {
  return {
    files: [file('cmd/main.go', 'bMain'), file('svc/svc.go', 'bSvc'), file('util/util.go', 'bUtil')],
    symbols: [
      sym(1, 'bMain', 'main'),
      sym(2, 'bSvc', 'Run', { isExported: 1 }),
      sym(3, 'bUtil', 'Helper', { isExported: 1 }),
      sym(4, 'bUtil', 'Orphan', { isExported: 1 }),
    ],
    mains: [{ blobSha: 'bMain', kind: 'main', rule: 'go_main', label: 'func main', handlerSymbolId: 1, handlerText: 'main', line: 3 }],
    routes: [],
    callEdges: [edge(1, 2, 'cmd/main.go', 'svc/svc.go'), edge(2, 3, 'svc/svc.go', 'util/util.go')],
    importEdges: [],
    userEntryPoints: [],
    ...overrides,
  };
}

describe('entryIdOf', () => {
  it('is kind + path + symbol qualified name, or + line when there is no symbol', () => {
    expect(entryIdOf({ kind: 'main', path: 'cmd/main.go', symbolName: 'main', line: 3 })).toBe('main:cmd/main.go#main');
    expect(entryIdOf({ kind: 'http_route', path: 'app.js', symbolName: null, line: 12 })).toBe('http_route:app.js:12');
  });
});

describe('computeEntryPoints: raw_entry_point (mains)', () => {
  it('turns a raw_entry_point row into a main entry point at its file, with call reach', () => {
    const out = computeEntryPoints(base());
    const [main] = bySource(out, 'raw_entry_point');
    expect(main).toMatchObject({
      entryId: 'main:cmd/main.go#main',
      kind: 'main',
      rule: 'go_main',
      label: 'func main',
      path: 'cmd/main.go',
      line: 3,
      symbolId: 1,
      reachFiles: 3,
    });
  });

  it('resolves package.json entries against the commit files and falls back to the import graph for reach', () => {
    const out = computeEntryPoints({
      files: [
        file('pkg/package.json', 'bPkg', { language: null }),
        file('pkg/src/index.ts', 'bIdx', { language: 'typescript' }),
        file('pkg/src/lib.ts', 'bLib', { language: 'typescript' }),
      ],
      symbols: [],
      mains: [
        { blobSha: 'bPkg', kind: 'main', rule: 'package_main', label: 'main', handlerSymbolId: null, handlerText: 'src/index.js', line: 4 },
        { blobSha: 'bPkg', kind: 'main', rule: 'package_bin', label: 'bin tool', handlerSymbolId: null, handlerText: 'bin/missing.js', line: 5 },
      ],
      routes: [],
      callEdges: [],
      importEdges: [{ fromPath: 'pkg/src/index.ts', toPath: 'pkg/src/lib.ts' }],
      userEntryPoints: [],
    });
    const mains = bySource(out, 'raw_entry_point');
    expect(mains).toHaveLength(1);
    expect(mains[0]).toMatchObject({ kind: 'main', rule: 'package_main', path: 'pkg/src/index.ts', symbolId: null, reachFiles: 2 });
    expect(mains[0].entryId).toBe('main:pkg/src/index.ts#<module>');
    expect(out.stats.unresolvedPackageEntries).toBe(1);
  });
});

describe('computeEntryPoints: raw_route (HTTP routes)', () => {
  it('turns every raw_route row into an http_route entry point, labelled by method and path', () => {
    const out = computeEntryPoints({
      files: [file('src/app.js', 'bApp', { language: 'javascript' })],
      symbols: [sym(10, 'bApp', 'listUsers'), sym(11, 'bApp', 'getUser')],
      mains: [],
      routes: [
        { blobSha: 'bApp', framework: 'express', method: 'GET', path: '/users', handlerSymbolId: 10, handlerText: 'listUsers', line: 7 },
        { blobSha: 'bApp', framework: 'express', method: 'GET', path: '/users/:id', handlerSymbolId: null, handlerText: 'getUser', line: 8 },
        { blobSha: 'bApp', framework: 'express', method: 'POST', path: '/ping', handlerSymbolId: null, handlerText: '(req, res) => res.send()', line: 9 },
      ],
      callEdges: [],
      importEdges: [],
      userEntryPoints: [],
    });
    const routes = bySource(out, 'raw_route');
    expect(routes.map((r) => [r.kind, r.rule, r.label, r.line, r.symbolId])).toEqual([
      ['http_route', 'express', 'GET /users', 7, 10],
      ['http_route', 'express', 'GET /users/:id', 8, 11],
      ['http_route', 'express', 'POST /ping', 9, null],
    ]);
    expect(new Set(routes.map((r) => r.entryId)).size).toBe(3);
  });

  it('keeps two routes served by one handler apart', () => {
    const out = computeEntryPoints({
      files: [file('src/app.js', 'bApp', { language: 'javascript' })],
      symbols: [sym(10, 'bApp', 'handle')],
      mains: [],
      routes: [
        { blobSha: 'bApp', framework: 'express', method: 'GET', path: '/a', handlerSymbolId: 10, handlerText: 'handle', line: 3 },
        { blobSha: 'bApp', framework: 'express', method: 'POST', path: '/a', handlerSymbolId: 10, handlerText: 'handle', line: 4 },
      ],
      callEdges: [],
      importEdges: [],
      userEntryPoints: [],
    });
    expect(bySource(out, 'raw_route')).toHaveLength(2);
  });
});

describe('computeEntryPoints: tests', () => {
  it('makes test functions in is_test files test entry points, leaving out helpers they call', () => {
    const out = computeEntryPoints(
      base({
        files: [...base().files, file('svc/svc_test.go', 'bT', { isTest: true })],
        symbols: [...base().symbols, sym(20, 'bT', 'TestRun'), sym(21, 'bT', 'setup')],
        callEdges: [...base().callEdges, edge(20, 21, 'svc/svc_test.go', 'svc/svc_test.go'), edge(20, 2, 'svc/svc_test.go', 'svc/svc.go')],
      }),
    );
    const tests = bySource(out, 'test');
    expect(tests.map((t) => [t.kind, t.rule, t.label, t.symbolId])).toEqual([['test', 'test_function', 'TestRun', 20]]);
    expect(tests[0].reachFiles).toBe(3);
  });

  it('makes a JS/TS test file one file-level test entry point (its tests are anonymous callbacks)', () => {
    const out = computeEntryPoints({
      files: [file('src/a.test.js', 'bT', { language: 'javascript', isTest: true }), file('src/a.js', 'bA', { language: 'javascript' })],
      symbols: [sym(30, 'bT', 'makeFixture')],
      mains: [],
      routes: [],
      callEdges: [],
      importEdges: [{ fromPath: 'src/a.test.js', toPath: 'src/a.js' }],
      userEntryPoints: [],
    });
    const tests = bySource(out, 'test');
    expect(tests.map((t) => [t.kind, t.rule, t.path, t.symbolId, t.reachFiles])).toEqual([['test', 'test_file', 'src/a.test.js', null, 2]]);
  });
});

describe('computeEntryPoints: public API fallback', () => {
  it('adds exported functions and methods with no caller in the repo that no other entry point reaches', () => {
    const out = computeEntryPoints(
      base({
        symbols: [...base().symbols, sym(5, 'bUtil', 'Method', { kind: 'method', qualifiedName: 'T.Method', isExported: 1 }), sym(6, 'bUtil', 'Kind', { kind: 'class', isExported: 1 })],
      }),
    );
    // Run and Helper are reached by main; Orphan and T.Method have no caller; a class is not a function.
    expect(bySource(out, 'public_api').map((e) => [e.kind, e.rule, e.label, e.symbolId])).toEqual([
      ['public_api', 'exported_no_caller', 'Orphan', 4],
      ['public_api', 'exported_no_caller', 'T.Method', 5],
    ]);
  });

  it('does not add an exported function that another entry point reaches, even with no direct caller', () => {
    // A user entry point reaches Helper through Run, so Helper is not public API.
    const out = computeEntryPoints(base({ mains: [], callEdges: [edge(2, 3, 'svc/svc.go', 'util/util.go')], userEntryPoints: ['svc/svc.go#Run'] }));
    expect(bySource(out, 'public_api').map((e) => e.label)).toEqual(['Orphan']);
  });

  it('does not add an exported function with a caller inside the repo', () => {
    const out = computeEntryPoints(base({ mains: [], callEdges: [edge(2, 3, 'svc/svc.go', 'util/util.go')] }));
    // Run has no caller (it is public API); Helper is called by Run.
    expect(bySource(out, 'public_api').map((e) => e.label).sort()).toEqual(['Orphan', 'Run']);
  });

  it('ignores calls from tests and recursion when looking for a caller', () => {
    const out = computeEntryPoints(
      base({
        mains: [],
        files: [...base().files, file('util/util_test.go', 'bT', { isTest: true })],
        symbols: [...base().symbols, sym(20, 'bT', 'TestOrphan')],
        callEdges: [...base().callEdges, edge(20, 4, 'util/util_test.go', 'util/util.go'), edge(4, 4, 'util/util.go', 'util/util.go')],
      }),
    );
    expect(bySource(out, 'public_api').map((e) => e.label)).toContain('Orphan');
  });

  it(`caps public API entry points at ${PUBLIC_API_CAP}, keeping the largest by reach, and records the cap`, () => {
    expect(PUBLIC_API_CAP).toBe(500);
    const files = [file('lib/a.go', 'bA'), file('lib/deep.go', 'bD')];
    const symbols = [sym(9000, 'bD', 'deep')];
    const callEdges = [];
    for (let i = 0; i < 6; i++) {
      symbols.push(sym(100 + i, 'bA', `Api${i}`, { isExported: 1 }));
      // Api4 and Api5 reach a second file; the others reach only their own.
      if (i >= 4) callEdges.push(edge(100 + i, 9000, 'lib/a.go', 'lib/deep.go'));
    }
    const input = { files, symbols, mains: [], routes: [], callEdges, importEdges: [], userEntryPoints: [] };
    const out = computeEntryPoints({ ...input, publicApiCap: 3 });
    const kept = bySource(out, 'public_api');
    expect(kept).toHaveLength(3);
    expect(kept.map((e) => e.label).sort()).toEqual(['Api0', 'Api4', 'Api5']);
    expect(out.cap).toEqual({ source: 'public_api', capLimit: 3, candidates: 6, kept: 3 });
    const uncapped = computeEntryPoints(input);
    expect(uncapped.cap).toEqual({ source: 'public_api', capLimit: PUBLIC_API_CAP, candidates: 6, kept: 6 });
  });
});

describe('computeEntryPoints: user entry points', () => {
  it('resolves a file path and a path#symbol, keeping unknown ones and reporting them as unresolved', () => {
    const out = computeEntryPoints(
      base({
        userEntryPoints: ['svc/svc.go', 'util/util.go#Helper', 'nope/missing.go', 'svc/svc.go#Missing', 'vendor/x/x.go'],
      }),
    );
    const users = bySource(out, 'user');
    expect(users.map((u) => [u.kind, u.rule, u.label, u.path, u.symbolId])).toEqual([
      ['user', 'user_file', 'svc/svc.go', 'svc/svc.go', null],
      ['user', 'user_symbol', 'util/util.go#Helper', 'util/util.go', 3],
    ]);
    expect(out.user.map((u) => [u.spec, u.status, u.entryId !== null])).toEqual([
      ['svc/svc.go', 'resolved', true],
      ['util/util.go#Helper', 'resolved', true],
      ['nope/missing.go', 'unknown_path', false],
      ['svc/svc.go#Missing', 'unknown_symbol', false],
      ['vendor/x/x.go', 'excluded', false],
    ]);
    expect(out.stats.unresolvedUser).toBe(3);
  });

  it('resolves a symbol by qualified name first, then by a unique plain name', () => {
    const out = computeEntryPoints(
      base({
        symbols: [...base().symbols, sym(7, 'bSvc', 'Start', { kind: 'method', qualifiedName: 'Server.Start' }), sym(8, 'bSvc', 'Stop', { kind: 'method', qualifiedName: 'A.Stop' }), sym(9, 'bSvc', 'Stop', { kind: 'method', qualifiedName: 'B.Stop' })],
        userEntryPoints: ['svc/svc.go#Server.Start', 'svc/svc.go#Start', 'svc/svc.go#Stop'],
      }),
    );
    expect(out.user.map((u) => [u.spec, u.status, u.entryId])).toEqual([
      ['svc/svc.go#Server.Start', 'resolved', 'user:svc/svc.go#Server.Start'],
      ['svc/svc.go#Start', 'resolved', 'user:svc/svc.go#Server.Start'],
      ['svc/svc.go#Stop', 'ambiguous_symbol', null],
    ]);
    // Both specs name the same symbol: one entry point.
    expect(bySource(out, 'user').map((u) => u.symbolId)).toEqual([7]);
  });
});

describe('computeEntryPoints: exclusions and stability', () => {
  it('gives excluded and vendored files no entry points of any source', () => {
    const vendored = 'vendor/lib/lib.go';
    const out = computeEntryPoints({
      files: [file(vendored, 'bV'), file('gen/x.go', 'bG', { isGenerated: true }), file('skip/s.go', 'bS'), file('skip/s_test.go', 'bST', { isTest: true })],
      symbols: [sym(1, 'bV', 'main'), sym(2, 'bV', 'Api', { isExported: 1 }), sym(3, 'bG', 'Gen', { isExported: 1 }), sym(4, 'bS', 'Skip', { isExported: 1 }), sym(5, 'bST', 'TestSkip')],
      mains: [{ blobSha: 'bV', kind: 'main', rule: 'go_main', label: 'func main', handlerSymbolId: 1, handlerText: 'main', line: 1 }],
      routes: [{ blobSha: 'bS', framework: 'gin', method: 'GET', path: '/', handlerSymbolId: 4, handlerText: 'Skip', line: 2 }],
      callEdges: [],
      importEdges: [],
      userEntryPoints: ['skip/s.go'],
      isExcludedPath: (p) => p.startsWith('skip/'),
    });
    expect(out.entries).toEqual([]);
    expect(out.user).toEqual([{ spec: 'skip/s.go', position: 0, status: 'excluded', entryId: null }]);
  });

  it('gives the same entry ids for the same entry points across runs, whatever the input order or symbol ids', () => {
    const first = computeEntryPoints(base({ userEntryPoints: ['svc/svc.go#Run'] }));
    // A later run: rows come back in another order and the blob was re-parsed with new symbol ids.
    const b = base();
    const renumber = (id) => id + 1000;
    const second = computeEntryPoints({
      ...b,
      files: [...b.files].reverse(),
      symbols: b.symbols.map((s) => ({ ...s, id: renumber(s.id), startLine: s.startLine + 5 })).reverse(),
      mains: b.mains.map((m) => ({ ...m, handlerSymbolId: renumber(m.handlerSymbolId), line: m.line + 5 })),
      callEdges: b.callEdges.map((e) => ({ ...e, fromSymbolId: renumber(e.fromSymbolId), toSymbolId: renumber(e.toSymbolId) })).reverse(),
      userEntryPoints: ['svc/svc.go#Run'],
    });
    expect(ids(second.entries)).toEqual(ids(first.entries));
    expect(ids(first.entries)).toEqual(['main:cmd/main.go#main', 'public_api:util/util.go#Orphan', 'user:svc/svc.go#Run']);
  });

  it('is deterministic: the same input gives identical rows', () => {
    expect(computeEntryPoints(base())).toEqual(computeEntryPoints(base()));
  });
});
