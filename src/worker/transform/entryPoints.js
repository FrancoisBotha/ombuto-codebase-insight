// Entry points of a commit (FLOW-002, epic 27 FR-167): every source combined
// into metric_entry_point rows. Pure: computeEntryPoints works on plain
// rows; loadEntryPoints reads them from insight.db for Transform.
//
// Sources, in the order they are combined:
//   raw_entry_point  program mains found by Extract files (FLOW-001). Rows
//                    on a package.json (package_main, package_bin,
//                    package_exports, electron_main) name the entry file
//                    relative to the package.json folder; it is resolved
//                    against the commit's files like Node would (the JS
//                    import resolver's probing: exact, TS-for-JS swaps,
//                    extensions, index files). An entry file no commit file
//                    matches is dropped and counted in
//                    stats.unresolvedPackageEntries. The handler is the
//                    file's top-level code. ruby_bin rows on a *.gemspec
//                    blob (RUBY-007) name `<bindir>/<name>` relative to the
//                    gemspec's folder, matched exactly; one the commit lacks
//                    is counted in unresolvedPackageEntries too, and one
//                    whose file has its own ruby_bin row (a bin/ or exe/
//                    script) is dropped, so each executable is one entry.
//                    rails_initializer rows (RAILS-007) are kept only for a
//                    config/initializers/*.rb directly under a detected Rails
//                    app root (railsApps; ./railsFramework.js).
//                    Also under this source: the Rails job, mailer and
//                    channel entry points (rules active_job, sidekiq,
//                    action_mailer, action_cable; kinds job, event,
//                    message), derived from raw_symbol and raw_type_ref
//                    superclass chains inside detected Rails app roots
//                    (./railsFramework.js railsEntryPoints), since Extract
//                    files cannot see a repo superclass.
//                    cmake_executable rows (CCPP-008) on a CMakeLists.txt /
//                    *.cmake blob, one per source an add_executable lists,
//                    are resolved per target: handler_text relative to the
//                    CMake file's folder (`/x` relative to the repo root),
//                    a source the commit lacks counted in
//                    unresolvedPackageEntries. A target whose sources hold a
//                    c_main row is one entry point on that main (the
//                    c_main row is then dropped: one entry per executable);
//                    otherwise each listed source's top-level code is one.
//                    Both carry the ` add_executable(<name>)` suffix in
//                    their entry id.
//   raw_route        HTTP routes (kind http_route, rule = the framework,
//                    label `METHOD /path`). A route whose handler_symbol_id
//                    is NULL gets the symbol its handler_text names in the
//                    same file when exactly one matches (inline handlers
//                    stay NULL). A rails route (RAILS-005) in a detected
//                    Rails app resolves its `controller#action` handler_text
//                    to the controller's action method instead, inherited
//                    ones included (./railsRouteHandlers.js); the row is then
//                    on the handler's path, symbol and first line. An
//                    unresolved rails handler or a mount route stays on the
//                    routes file with no symbol, counted in
//                    stats.unresolvedRailsRoutes.
//   user             the repo's "Entry points" setting (START_RUN
//                    userEntryPoints): a file (its top-level code, rule
//                    user_file) or path#symbol (rule user_symbol), the
//                    symbol matched by qualified name, then by plain name;
//                    several matches of the same strength prefer functions
//                    and methods, and are otherwise ambiguous (never
//                    guessed). Each entry's outcome (resolved, unknown_path,
//                    unknown_symbol, ambiguous_symbol, excluded) is returned
//                    in `user`; unresolved entries give no row.
//   test             in metric_file.is_test files: each function or method
//                    no other function calls (helpers called by a test are
//                    not entry points), rule test_function; a JS / TS test
//                    file (its tests are anonymous it / test callbacks, which
//                    have no symbol) or a test file with no such function is
//                    one file-level entry point, rule test_file. A Ruby
//                    test file's test_function entries are its test
//                    definitions instead (testMapping.js
//                    rubyTestDefinitions, from the blob's text): it /
//                    specify / example / test "..." blocks (no symbol; label
//                    the call as written) and def test_* methods (their
//                    symbol), so setup and helper methods are not tests. A
//                    C / C++ test file's are its test definitions
//                    (testMapping.js cFamilyTestDefinitions, CCPP-008) when it
//                    has any: GoogleTest / Catch2 / doctest / Boost.Test
//                    macro tests (label and entry id name the macro and its
//                    arguments, `TEST(Calc, Adds)`; the symbol the extractor
//                    made of the macro at that line, if any), and Unity /
//                    CMocka functions registered in a runner (the function
//                    in the same file, else the one function of that name
//                    in the commit's C / C++ test files; unresolved: no
//                    symbol, at the registration line). Also kind test:
//                    each CMake add_test (rule cmake_test, CCPP-008), on the
//                    handler of the add_executable target its command names
//                    (first by CMake path and line), else on the CMake file
//                    at its line; ` add_test(<name>)` suffix. Tests are
//                    counted apart from production entry points everywhere.
//   public_api       the fallback for libraries and anything the rules miss
//                    (rule exported_no_caller): an exported function or
//                    method (raw_symbol.is_exported = 1) in a production
//                    file with no incoming metric_call_edge from another
//                    production function (calls from tests and recursion
//                    are ignored: tests are not callers of a library's API),
//                    and that no raw_entry_point, raw_route or user entry
//                    point reaches through the call graph, so nothing is
//                    counted twice. Capped at PUBLIC_API_CAP: above it the
//                    largest by reach_files are kept (ties by entry id), and
//                    `cap` records the limit, the candidates and the kept
//                    count for the UI.
//
// entry_id is stable across runs for the same entry point:
//   `<kind>:<path>#<symbol qualified name>`, `<module>` as the name for a
//   file's top-level code, or `<kind>:<path>:<line>` when there is no symbol;
//   HTTP routes add ` <METHOD> <route path>` (one handler can serve several
//   routes), and Rake tasks ` <task name>` (every task in a Rakefile has
//   the file's top-level code as its handler). Symbol ids and row order never enter it. Two different entry
//   points with the same id (overloads sharing a qualified name) are told
//   apart with `@L<line>`; the same entry point found twice (two package.json
//   files naming one file, two user entries naming one symbol) is one row.
//
// reach_files is the number of distinct files the entry point reaches, its
// own file included: forward over metric_call_edge (every resolution kind)
// from the handler symbol, or, when there is no handler symbol or the entry
// file has no outgoing call edge (top-level code, a language without call
// extraction), forward over metric_import_edge from the entry file. FLOW-003
// computes the full reach (strong / weak edges, dominators); this count
// ranks the public API cap and fills the column.
//
// Exclusions (Epic 15): excluded paths (the run's patterns), generated and
// vendored files (raw_blob.is_generated, or a generated / vendored path) give
// no entry points of any source, and are never counted as reached.
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';
import { splitUserEntryPoint } from '../../shared/files/userEntryPoints.js';
import { javascriptResolver } from './imports/javascript.js';
import { cFamilyTestDefinitions, rubyTestDefinitions } from './testMapping.js';
import { dirOf, joinPath } from './imports/pathUtils.js';
import { isRailsInitializerPath, railsEntryPoints } from './railsFramework.js';
import { createRailsRouteResolver } from './railsRouteHandlers.js';

/** Most public_api entry points kept per commit (epic 27: tune after measuring a large library). */
export const PUBLIC_API_CAP = 500;

/** Name used in entry ids for a file's top-level code. */
export const MODULE_HANDLER = '<module>';

export const ENTRY_SOURCES = Object.freeze(['raw_entry_point', 'raw_route', 'user', 'test', 'public_api']);

const PACKAGE_RULES = new Set(['package_main', 'package_bin', 'package_exports', 'electron_main']);
const JS_LANGUAGES = new Set(['javascript', 'typescript', 'tsx']);
const GEMSPEC = /\.gemspec$/;
const FUNCTION_KINDS = new Set(['function', 'method']);
const NAME_LIKE = /^[A-Za-z_$][\w$]*(?:(?:\.|::)[A-Za-z_$][\w$]*)*$/;
const CMAKE_FILE = /(?:^|\/)CMakeLists\.txt$|\.cmake$/i;
const CMAKE_RULES = new Set(['cmake_executable', 'cmake_test']);
const CMAKE_TARGET_LABEL = /^add_executable\((.*)\)$/;
const C_FAMILY = new Set(['c', 'cpp']);

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The stable id of an entry point.
 *
 * @param {{kind: string, path: string, symbolName?: string|null, line: number, suffix?: string|null}} e
 * @returns {string}
 */
export function entryIdOf({ kind, path, symbolName = null, line, suffix = null }) {
  const base = symbolName ? `${kind}:${path}#${symbolName}` : `${kind}:${path}:${line}`;
  return suffix ? `${base} ${suffix}` : base;
}

const qualifiedNameOf = (s) => s.qualifiedName || s.name;

/**
 * Combines every entry point source for one commit.
 *
 * @param {object} input
 * @param {Array<{path: string, blobSha: string, language: string|null, isTest: boolean|number, isGenerated?: boolean|number}>} input.files
 *        the commit's analysed files (metric_file with its blob)
 * @param {Array<{id: number, blobSha: string, kind: string, name: string, qualifiedName: string|null,
 *                isExported: number|boolean, startLine: number}>} input.symbols  raw_symbol rows of the commit's blobs
 * @param {Array<{blobSha: string, kind: string, rule: string, label: string, handlerSymbolId: number|null,
 *                handlerText: string, line: number}>} input.mains  raw_entry_point rows of the commit's blobs
 * @param {Array<{blobSha: string, framework: string, method: string, path: string, handlerSymbolId: number|null,
 *                handlerText: string, line: number}>} input.routes  raw_route rows of the commit's blobs
 * @param {Array<{fromSymbolId: number, toSymbolId: number, fromPath: string, toPath: string}>} input.callEdges
 * @param {Array<{fromPath: string, toPath: string}>} input.importEdges
 * @param {string[]} [input.userEntryPoints]  normalised `path` / `path#symbol` entries
 * @param {(path: string) => boolean} [input.isExcludedPath]  the run's exclusions (Epic 15)
 * @param {number} [input.publicApiCap]
 * @param {(blobSha: string) => string|null} [input.readText]  a blob's text (read for Ruby and C / C++ test files only)
 * @param {Array<{root: string}>} [input.railsApps]  detected Rails app roots (RAILS-007; rails route handlers, RAILS-005)
 * @param {Array<{symbolId: number, kind: string, targetName: string}>} [input.typeRefs]  raw_type_ref rows (Rails superclass chains);
 *        the Rails rules also read symbols' parentId and visibility; readText also serves the app's inflections.rb
 */
export function computeEntryPoints({
  files = [],
  symbols = [],
  mains = [],
  routes = [],
  callEdges = [],
  importEdges = [],
  userEntryPoints = [],
  isExcludedPath = () => false,
  publicApiCap = PUBLIC_API_CAP,
  readText = () => null,
  railsApps = [],
  typeRefs = [],
}) {
  const isExcluded = (p) => isGeneratedPath(p) || Boolean(isExcludedPath(p));
  const generatedPaths = new Set(files.filter((f) => f.isGenerated).map((f) => f.path));
  const live = files.filter((f) => !f.isGenerated && !isExcluded(f.path)).sort((a, b) => cmp(a.path, b.path));
  const fileByPath = new Map(live.map((f) => [f.path, f]));
  const livePaths = new Set(fileByPath.keys());
  const testPaths = new Set(live.filter((f) => f.isTest).map((f) => f.path));

  const symbolsByBlob = new Map();
  const symbolById = new Map();
  for (const s of [...symbols].sort((a, b) => a.startLine - b.startLine || cmp(qualifiedNameOf(a), qualifiedNameOf(b)) || a.id - b.id)) {
    symbolById.set(s.id, s);
    if (!symbolsByBlob.has(s.blobSha)) symbolsByBlob.set(s.blobSha, []);
    symbolsByBlob.get(s.blobSha).push(s);
  }
  const groupByBlob = (rows) => {
    const m = new Map();
    for (const r of rows) {
      if (!m.has(r.blobSha)) m.set(r.blobSha, []);
      m.get(r.blobSha).push(r);
    }
    return m;
  };
  const mainsByBlob = groupByBlob(mains);
  const routesByBlob = groupByBlob(routes);

  // The call and import graphs, over live files only.
  const callsFrom = new Map(); // symbol -> [{ to, toPath }]
  const filesWithCalls = new Set();
  const prodCallers = new Map(); // symbol -> count of production callers (not itself, not a test)
  const anyCallers = new Map(); // symbol -> count of callers other than itself
  for (const e of callEdges) {
    if (!livePaths.has(e.fromPath) || !livePaths.has(e.toPath)) continue;
    if (!callsFrom.has(e.fromSymbolId)) callsFrom.set(e.fromSymbolId, []);
    callsFrom.get(e.fromSymbolId).push({ to: e.toSymbolId, toPath: e.toPath });
    filesWithCalls.add(e.fromPath);
    if (e.fromSymbolId === e.toSymbolId) continue;
    anyCallers.set(e.toSymbolId, (anyCallers.get(e.toSymbolId) ?? 0) + 1);
    if (!testPaths.has(e.fromPath)) prodCallers.set(e.toSymbolId, (prodCallers.get(e.toSymbolId) ?? 0) + 1);
  }
  const importsFrom = new Map();
  for (const e of importEdges) {
    if (!livePaths.has(e.fromPath) || !livePaths.has(e.toPath)) continue;
    if (!importsFrom.has(e.fromPath)) importsFrom.set(e.fromPath, []);
    importsFrom.get(e.fromPath).push(e.toPath);
  }

  const reachCache = new Map();
  /** Files and symbols an entry point reaches (see the header). */
  function reachOf(path, symbolId) {
    const key = `${symbolId ?? ''}\u0000${path}`;
    if (reachCache.has(key)) return reachCache.get(key);
    const files = new Set([path]);
    const syms = new Set(symbolId != null ? [symbolId] : []);
    if (symbolId != null && filesWithCalls.has(path)) {
      const stack = [symbolId];
      while (stack.length > 0) {
        for (const { to, toPath } of callsFrom.get(stack.pop()) ?? []) {
          files.add(toPath);
          if (!syms.has(to)) {
            syms.add(to);
            stack.push(to);
          }
        }
      }
    } else {
      const stack = [path];
      while (stack.length > 0) {
        for (const to of importsFrom.get(stack.pop()) ?? []) {
          if (!files.has(to)) {
            files.add(to);
            stack.push(to);
          }
        }
      }
    }
    const r = { files, symbols: syms };
    reachCache.set(key, r);
    return r;
  }

  /** The one symbol of `blobSha` that `name` names, or why there is none. */
  function findSymbol(blobSha, name) {
    const list = symbolsByBlob.get(blobSha) ?? [];
    for (const matches of [list.filter((s) => qualifiedNameOf(s) === name), list.filter((s) => s.name === name)]) {
      if (matches.length === 1) return { symbol: matches[0] };
      if (matches.length > 1) {
        const fns = matches.filter((s) => FUNCTION_KINDS.has(s.kind));
        return fns.length === 1 ? { symbol: fns[0] } : { status: 'ambiguous_symbol' };
      }
    }
    return { status: 'unknown_symbol' };
  }

  const byId = new Map();
  const stats = { unresolvedPackageEntries: 0, unresolvedUser: 0, unresolvedRailsRoutes: 0 };

  /** Adds an entry point; returns its id (an existing one for a duplicate), or null when it cannot be added. */
  function add(e) {
    const symbolId = e.symbolId ?? null;
    let entryId = entryIdOf(e);
    const existing = byId.get(entryId);
    if (existing) {
      if (existing.source === e.source && existing.path === e.path && existing.symbolId === symbolId) return entryId;
      entryId = `${entryId}@L${e.line}`;
      if (byId.has(entryId)) return byId.get(entryId).source === e.source ? entryId : null;
    }
    const reach = reachOf(e.path, symbolId);
    const row = {
      entryId,
      kind: e.kind,
      rule: e.rule,
      label: e.label,
      path: e.path,
      line: e.line,
      symbolId,
      source: e.source,
      reachFiles: reach.files.size,
    };
    byId.set(entryId, row);
    return entryId;
  }

  // 1a. CMake add_executable targets (CCPP-008): the rows of one target resolved together.
  const claimedMains = new Set(); // c_main rows a target names (one entry per executable)
  const cmakeTargets = new Map(); // executable name -> its first target's handler { path, line, symbolId, symbolName }
  for (const f of live) {
    if (!CMAKE_FILE.test(f.path)) continue;
    const targets = new Map(); // `${line}\0${label}` -> { label, line, sources }
    for (const m of mainsByBlob.get(f.blobSha) ?? []) {
      if (m.rule !== 'cmake_executable') continue;
      const key = `${m.line}\u0000${m.label}`;
      if (!targets.has(key)) targets.set(key, { label: m.label, line: m.line, sources: [] });
      targets.get(key).sources.push(m.handlerText);
    }
    for (const t of [...targets.values()].sort((a, b) => a.line - b.line || cmp(a.label, b.label))) {
      const resolved = [];
      for (const text of t.sources) {
        const p = text.startsWith('/') ? joinPath(text) : joinPath(dirOf(f.path), text);
        if (p !== null && fileByPath.has(p)) {
          if (!resolved.includes(p)) resolved.push(p);
        } else stats.unresolvedPackageEntries++;
      }
      let main = null;
      for (const p of resolved) {
        const row = (mainsByBlob.get(fileByPath.get(p).blobSha) ?? []).find((r) => r.rule === 'c_main' && symbolById.get(r.handlerSymbolId)?.blobSha === fileByPath.get(p).blobSha);
        if (row) {
          main = { row, path: p, symbol: symbolById.get(row.handlerSymbolId) };
          break;
        }
      }
      const entry = { source: 'raw_entry_point', kind: 'main', rule: 'cmake_executable', label: t.label, suffix: t.label };
      let handler = null;
      if (main) {
        claimedMains.add(main.row);
        handler = { path: main.path, line: main.symbol.startLine, symbolId: main.symbol.id, symbolName: qualifiedNameOf(main.symbol) };
        add({ ...entry, ...handler });
      } else {
        for (const p of resolved) {
          const h = { path: p, line: 1, symbolId: null, symbolName: MODULE_HANDLER };
          handler ??= h;
          add({ ...entry, ...h });
        }
      }
      const name = CMAKE_TARGET_LABEL.exec(t.label)?.[1];
      if (handler && name && !cmakeTargets.has(name)) cmakeTargets.set(name, handler);
    }
  }

  // 1. raw_entry_point: program mains.
  const resolverCtx = javascriptResolver.createContext({ paths: livePaths, readText: () => null });
  for (const f of live) {
    const rows = [...(mainsByBlob.get(f.blobSha) ?? [])].sort((a, b) => a.line - b.line || cmp(a.rule, b.rule) || cmp(a.handlerText, b.handlerText));
    for (const m of rows) {
      if (CMAKE_RULES.has(m.rule) || claimedMains.has(m)) continue;
      if (m.rule === 'rails_initializer' && !isRailsInitializerPath(f.path, railsApps)) continue;
      if (m.rule === 'ruby_bin' && GEMSPEC.test(f.path)) {
        // A gemspec executable: `<bindir>/<name>` relative to the gemspec's folder.
        const dir = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/') + 1) : '';
        const target = `${dir}${m.handlerText}`;
        const targetFile = fileByPath.get(target);
        if (!targetFile) {
          stats.unresolvedPackageEntries++;
          continue;
        }
        // The executable's own ruby_bin row (a bin/ or exe/ file) already makes it an entry point.
        if ((mainsByBlob.get(targetFile.blobSha) ?? []).some((r) => r.rule === 'ruby_bin')) continue;
        add({ source: 'raw_entry_point', kind: m.kind, rule: m.rule, label: m.label, path: target, line: 1, symbolId: null, symbolName: MODULE_HANDLER });
        continue;
      }
      if (PACKAGE_RULES.has(m.rule)) {
        const target = javascriptResolver.resolve({ specifier: `./${m.handlerText}` }, f.path, resolverCtx).targets[0] ?? null;
        if (!target || !fileByPath.has(target)) {
          stats.unresolvedPackageEntries++;
          continue;
        }
        add({ source: 'raw_entry_point', kind: m.kind, rule: m.rule, label: m.label, path: target, line: 1, symbolId: null, symbolName: MODULE_HANDLER });
        continue;
      }
      const sym = m.handlerSymbolId != null ? symbolById.get(m.handlerSymbolId) : null;
      const ownSym = sym && sym.blobSha === f.blobSha ? sym : null;
      add({
        source: 'raw_entry_point',
        kind: m.kind,
        rule: m.rule,
        label: m.label,
        path: f.path,
        line: m.line,
        symbolId: ownSym ? ownSym.id : null,
        symbolName: ownSym ? qualifiedNameOf(ownSym) : m.handlerText || null,
        // Rake tasks share their file's top-level handler; the task name tells them apart.
        suffix: m.rule === 'rake_task' ? m.label : null,
      });
    }
  }

  // 1b. Rails jobs, mailers and channels (source raw_entry_point, see the header).
  if (railsApps.length > 0) {
    const rubySymbols = [];
    for (const f of live) {
      if (f.language !== 'ruby') continue;
      for (const s of symbolsByBlob.get(f.blobSha) ?? []) rubySymbols.push({ ...s, path: f.path });
    }
    for (const e of railsEntryPoints({ apps: railsApps, symbols: rubySymbols, typeRefs })) add({ source: 'raw_entry_point', ...e });
  }

  // 2. raw_route: HTTP routes.
  let railsRoutes = null;
  const railsResolver = () => {
    if (railsRoutes === null) {
      const blobOfPath = new Map(files.map((f) => [f.path, f.blobSha]));
      const liveSymbols = [];
      for (const f of live) {
        if (f.language !== 'ruby') continue;
        for (const s of symbolsByBlob.get(f.blobSha) ?? []) liveSymbols.push({ ...s, path: f.path });
      }
      railsRoutes = createRailsRouteResolver({
        apps: railsApps,
        symbols: liveSymbols,
        typeRefs,
        readText: (p) => (blobOfPath.has(p) ? readText(blobOfPath.get(p)) : null),
      });
    }
    return railsRoutes;
  };
  for (const f of live) {
    const rows = [...(routesByBlob.get(f.blobSha) ?? [])].sort(
      (a, b) => a.line - b.line || cmp(a.method, b.method) || cmp(a.path, b.path) || cmp(a.framework, b.framework),
    );
    for (const r of rows) {
      const route = { source: 'raw_route', kind: 'http_route', rule: r.framework, label: `${r.method} ${r.path}`, suffix: `${r.method} ${r.path}` };
      if (r.framework === 'rails' && r.handlerSymbolId == null) {
        // The handler is a controller action in another file (RAILS-005).
        const handler = railsApps.length > 0 ? railsResolver().resolve({ handlerText: r.handlerText, routePath: f.path }).symbol : null;
        if (handler) {
          add({ ...route, path: handler.path, line: handler.startLine, symbolId: handler.id, symbolName: qualifiedNameOf(handler) });
        } else {
          stats.unresolvedRailsRoutes++;
          add({ ...route, path: f.path, line: r.line, symbolId: null, symbolName: null });
        }
        continue;
      }
      let sym = r.handlerSymbolId != null ? symbolById.get(r.handlerSymbolId) ?? null : null;
      if (sym && sym.blobSha !== f.blobSha) sym = null;
      if (!sym && typeof r.handlerText === 'string' && NAME_LIKE.test(r.handlerText.trim())) {
        sym = findSymbol(f.blobSha, r.handlerText.trim()).symbol ?? null;
      }
      add({
        ...route,
        path: f.path,
        line: r.line,
        symbolId: sym ? sym.id : null,
        symbolName: sym ? qualifiedNameOf(sym) : null,
      });
    }
  }

  // 3. user: the repo's Entry points setting.
  const user = [];
  userEntryPoints.forEach((spec, position) => {
    const { path, symbol } = splitUserEntryPoint(spec);
    const outcome = { spec, position, status: 'resolved', entryId: null };
    user.push(outcome);
    if (isExcluded(path) || generatedPaths.has(path)) outcome.status = 'excluded';
    else if (!fileByPath.has(path)) outcome.status = 'unknown_path';
    else {
      const f = fileByPath.get(path);
      let sym = null;
      if (symbol) {
        const found = findSymbol(f.blobSha, symbol);
        if (!found.symbol) outcome.status = found.status;
        sym = found.symbol ?? null;
      }
      if (outcome.status === 'resolved') {
        outcome.entryId = add({
          source: 'user',
          kind: 'user',
          rule: sym ? 'user_symbol' : 'user_file',
          label: spec,
          path,
          line: sym ? sym.startLine : 1,
          symbolId: sym ? sym.id : null,
          symbolName: sym ? qualifiedNameOf(sym) : MODULE_HANDLER,
        });
        if (outcome.entryId === null) outcome.status = 'unknown_symbol';
      }
    }
    if (outcome.status !== 'resolved') stats.unresolvedUser++;
  });

  // 4. test: CMake add_test (CCPP-008), on the executable it runs or else on the CMake file.
  for (const f of live) {
    if (!CMAKE_FILE.test(f.path)) continue;
    const rows = (mainsByBlob.get(f.blobSha) ?? []).filter((m) => m.rule === 'cmake_test').sort((a, b) => a.line - b.line || cmp(a.label, b.label));
    for (const m of rows) {
      const target = cmakeTargets.get(m.handlerText);
      const handler = target ?? { path: f.path, line: m.line, symbolId: null, symbolName: null };
      add({ source: 'test', kind: 'test', rule: 'cmake_test', label: m.label, suffix: m.label, ...handler });
    }
  }

  // 4. test: test functions, or the test file.
  let cTestFunctions = null; // name -> [symbol] of the functions in C / C++ test files (Unity / CMocka runners)
  const cTestFunction = (name) => {
    if (cTestFunctions === null) {
      cTestFunctions = new Map();
      for (const t of live) {
        if (!t.isTest || !C_FAMILY.has(t.language)) continue;
        for (const s of symbolsByBlob.get(t.blobSha) ?? []) {
          if (s.kind !== 'function') continue;
          if (!cTestFunctions.has(s.name)) cTestFunctions.set(s.name, []);
          cTestFunctions.get(s.name).push({ symbol: s, path: t.path });
        }
      }
    }
    const found = cTestFunctions.get(name) ?? [];
    return found.length === 1 ? found[0] : null;
  };
  for (const f of live) {
    if (!f.isTest) continue;
    if (C_FAMILY.has(f.language)) {
      const own = symbolsByBlob.get(f.blobSha) ?? [];
      let added = 0;
      for (const d of cFamilyTestDefinitions(readText(f.blobSha))) {
        let e;
        if (d.macro) {
          const s = own.find((x) => x.kind === 'function' && x.name === d.macro && x.startLine === d.line) ?? null;
          e = { path: f.path, line: d.line, symbolId: s ? s.id : null, symbolName: d.label, label: d.label };
        } else {
          const local = own.find((x) => x.kind === 'function' && x.name === d.function);
          const hit = local ? { symbol: local, path: f.path } : cTestFunction(d.function);
          const name = hit ? qualifiedNameOf(hit.symbol) : null;
          e = hit
            ? { path: hit.path, line: hit.symbol.startLine, symbolId: hit.symbol.id, symbolName: name, label: name }
            : { path: f.path, line: d.line, symbolId: null, symbolName: null, label: d.label };
        }
        if (add({ source: 'test', kind: 'test', rule: 'test_function', ...e }) !== null) added++;
      }
      if (added > 0) continue;
    }
    if (f.language === 'ruby') {
      const own = symbolsByBlob.get(f.blobSha) ?? [];
      const defs = rubyTestDefinitions(readText(f.blobSha));
      let added = 0;
      for (const d of defs) {
        const s = d.method ? own.find((x) => FUNCTION_KINDS.has(x.kind) && x.name === d.method && x.startLine === d.line) ?? null : null;
        const name = s ? qualifiedNameOf(s) : null;
        const id = add({ source: 'test', kind: 'test', rule: 'test_function', label: name ?? d.label, path: f.path, line: d.line, symbolId: s ? s.id : null, symbolName: name });
        if (id !== null) added++;
      }
      if (added > 0) continue;
      add({ source: 'test', kind: 'test', rule: 'test_file', label: f.path, path: f.path, line: 1, symbolId: null, symbolName: MODULE_HANDLER });
      continue;
    }
    const fns = JS_LANGUAGES.has(f.language)
      ? []
      : (symbolsByBlob.get(f.blobSha) ?? []).filter((s) => FUNCTION_KINDS.has(s.kind) && !anyCallers.has(s.id));
    if (fns.length === 0) {
      add({ source: 'test', kind: 'test', rule: 'test_file', label: f.path, path: f.path, line: 1, symbolId: null, symbolName: MODULE_HANDLER });
      continue;
    }
    for (const s of fns) {
      add({ source: 'test', kind: 'test', rule: 'test_function', label: qualifiedNameOf(s), path: f.path, line: s.startLine, symbolId: s.id, symbolName: qualifiedNameOf(s) });
    }
  }

  // 5. public_api: exported, uncalled, unreached functions and methods, capped.
  const reached = new Set();
  for (const row of byId.values()) {
    if (row.source === 'test') continue;
    for (const s of reachOf(row.path, row.symbolId).symbols) reached.add(s);
  }
  const candidates = [];
  const seenSymbols = new Set();
  for (const f of live) {
    if (f.isTest) continue;
    for (const s of symbolsByBlob.get(f.blobSha) ?? []) {
      if (!FUNCTION_KINDS.has(s.kind) || !s.isExported || seenSymbols.has(s.id)) continue;
      seenSymbols.add(s.id);
      if (reached.has(s.id) || prodCallers.has(s.id)) continue;
      const name = qualifiedNameOf(s);
      candidates.push({
        source: 'public_api',
        kind: 'public_api',
        rule: 'exported_no_caller',
        label: name,
        path: f.path,
        line: s.startLine,
        symbolId: s.id,
        symbolName: name,
        reachFiles: reachOf(f.path, s.id).files.size,
        id: entryIdOf({ kind: 'public_api', path: f.path, symbolName: name, line: s.startLine }),
      });
    }
  }
  candidates.sort((a, b) => b.reachFiles - a.reachFiles || cmp(a.id, b.id) || a.line - b.line);
  const cap = Math.max(0, Math.floor(publicApiCap));
  const keptCandidates = candidates.slice(0, cap);
  for (const c of keptCandidates) add(c);

  const rank = new Map(ENTRY_SOURCES.map((s, i) => [s, i]));
  const entries = [...byId.values()].sort(
    (a, b) => rank.get(a.source) - rank.get(b.source) || cmp(a.path, b.path) || a.line - b.line || cmp(a.entryId, b.entryId),
  );
  const bySource = Object.fromEntries(ENTRY_SOURCES.map((s) => [s, 0]));
  for (const e of entries) bySource[e.source]++;

  return {
    entries,
    user,
    cap: { source: 'public_api', capLimit: cap, candidates: candidates.length, kept: keptCandidates.length },
    stats: {
      total: entries.length,
      bySource,
      unresolvedUser: stats.unresolvedUser,
      unresolvedPackageEntries: stats.unresolvedPackageEntries,
      unresolvedRailsRoutes: stats.unresolvedRailsRoutes,
      publicApiCandidates: candidates.length,
      publicApiCapped: candidates.length > cap,
    },
  };
}

/**
 * Reads the commit's inputs from insight.db and computes its entry points.
 * Needs the commit's metric_file, metric_call_edge and metric_import_edge
 * rows, so Transform calls it after writing those.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, userEntryPoints?: string[], isExcludedPath?: (path: string) => boolean,
 *          publicApiCap?: number, railsApps?: Array<{root: string}>}} options
 */
export function loadEntryPoints(db, { commitSha, userEntryPoints = [], isExcludedPath = () => false, publicApiCap = PUBLIC_API_CAP, railsApps = [] }) {
  const files = db
    .prepare(
      `SELECT m.path, t.blob_sha AS blobSha, m.language, m.is_test AS isTest, b.is_generated AS isGenerated
         FROM metric_file m
         JOIN raw_tree_entry t ON t.commit_sha = m.commit_sha AND t.path = m.path
         JOIN raw_blob b ON b.blob_sha = t.blob_sha
        WHERE m.commit_sha = ?`,
    )
    .all(commitSha);
  const symbols = db
    .prepare(
      `SELECT DISTINCT s.id, s.blob_sha AS blobSha, s.kind, s.name, s.qualified_name AS qualifiedName,
              s.is_exported AS isExported, s.start_line AS startLine, s.parent_id AS parentId, s.visibility
         FROM raw_tree_entry t
         JOIN raw_symbol s ON s.blob_sha = t.blob_sha
        WHERE t.commit_sha = ?`,
    )
    .all(commitSha);
  const mains = db
    .prepare(
      `SELECT DISTINCT e.id, e.blob_sha AS blobSha, e.kind, e.rule, e.label, e.handler_symbol_id AS handlerSymbolId,
              e.handler_text AS handlerText, e.line
         FROM raw_tree_entry t
         JOIN raw_entry_point e ON e.blob_sha = t.blob_sha
        WHERE t.commit_sha = ?`,
    )
    .all(commitSha);
  const routes = db
    .prepare(
      `SELECT DISTINCT r.id, r.blob_sha AS blobSha, r.framework, r.method, r.path, r.handler_symbol_id AS handlerSymbolId,
              r.handler_text AS handlerText, r.line
         FROM raw_tree_entry t
         JOIN raw_route r ON r.blob_sha = t.blob_sha
        WHERE t.commit_sha = ?`,
    )
    .all(commitSha);
  const callEdges = db
    .prepare(
      `SELECT from_symbol_id AS fromSymbolId, to_symbol_id AS toSymbolId, from_path AS fromPath, to_path AS toPath
         FROM metric_call_edge WHERE commit_sha = ?`,
    )
    .all(commitSha);
  const importEdges = db
    .prepare('SELECT from_path AS fromPath, to_path AS toPath FROM metric_import_edge WHERE commit_sha = ?')
    .all(commitSha);
  const typeRefs =
    railsApps.length === 0
      ? []
      : db
          .prepare(
            `SELECT DISTINCT r.id, r.symbol_id AS symbolId, r.kind, r.target_name AS targetName
               FROM raw_tree_entry t
               JOIN raw_type_ref r ON r.blob_sha = t.blob_sha
              WHERE t.commit_sha = ? AND r.kind IN ('extends', 'mixin')`,
          )
          .all(commitSha);
  const contentOf = db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?');
  const readText = (blobSha) => contentOf.get(blobSha)?.content ?? null;
  return computeEntryPoints({
    files,
    symbols,
    mains,
    routes,
    callEdges,
    importEdges,
    userEntryPoints,
    isExcludedPath,
    publicApiCap,
    readText,
    railsApps,
    typeRefs,
  });
}
