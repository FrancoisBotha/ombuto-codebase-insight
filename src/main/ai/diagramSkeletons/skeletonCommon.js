// Shared plumbing for the AI diagram skeleton builders (epic 18 AIDIAG-003):
// the module graph with source lines, line counts, the cap and the finished
// skeleton shape. Read-only over raw_* and metric_*; nothing here writes.
//
// Exclusions (Epic 15, FR-119): everything goes through the Epic 17 diagram
// context (src/main/diagrams/diagramContext.js), so a path must be in the
// analysed tree and not match the exclusions of the run that analysed the
// commit; generated or vendored files are left out too. A module without an
// included file is not in any skeleton.
//
// Module location. A module is a folder (Epic 06 moduleOf), not a file, but
// every skeleton element must point at real lines. A module points at its
// REPRESENTATIVE FILE, lines 1..line_count: an entry file directly in the
// module folder (index, main, __init__, mod, lib, app, server, program), else
// its largest non-test file by LOC, then by path.
//
// Module edge location: the import line that creates the edge. Of the file
// import edges (metric_import_edge) between the two modules, the first by
// (from_path, to_path); in that file, the raw_import line whose specifier
// best names the target file (its stem, or its folder for an index file),
// else the file's first import.
import { moduleOf } from '../../../worker/transform/modules.js';
import { inFolder } from '../../diagrams/diagramContext.js';
import { compareStrings } from '../../../shared/diagrams/diagramModel.js';
import { normaliseCap } from './skeletonCaps.js';

const ENTRY_RE = /^(index|main|__init__|mod|lib|app|server|program)\.[^.]+$/i;
const INDEX_STEMS = new Set(['index', '__init__', 'mod']);

export const byId = (a, b) => compareStrings(a.id, b.id);

/** The folder a path is in; '.' at the root. */
export function dirOf(path) {
  const i = path.lastIndexOf('/');
  return i === -1 ? '.' : path.slice(0, i);
}

const baseOf = (path) => path.slice(path.lastIndexOf('/') + 1);
const stemOf = (path) => baseOf(path).replace(/\.[^.]*$/, '');

/** A folder scope from a scopeRef: '' (the repo) or a repo-relative folder. */
export function normaliseFolder(scopeRef) {
  if (scopeRef === undefined || scopeRef === null) return '';
  if (typeof scopeRef !== 'string') throw new TypeError('A skeleton scopeRef must be a string');
  let p = scopeRef.trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  p = p.replace(/^\/+/, '').replace(/\/+$/, '');
  return p === '.' ? '' : p;
}

/** Line counts of the files of the commit: path → raw_blob.line_count. */
export function lineCounts(ctx) {
  ctx.lineCounts ??= new Map(
    ctx.db
      .prepare('SELECT t.path, b.line_count FROM raw_tree_entry t JOIN raw_blob b ON b.blob_sha = t.blob_sha WHERE t.commit_sha = ?')
      .all(ctx.commitSha)
      .map((r) => [r.path, r.line_count]),
  );
  return ctx.lineCounts;
}

/** A location covering a line (or the whole file when line is null), or null for a file outside the analysed, included tree. */
export function locate(ctx, path, line = null) {
  if (typeof path !== 'string' || !ctx.isIncluded(path) || ctx.isGenerated(path)) return null;
  if (Number.isInteger(line) && line >= 1) return { path, startLine: line, endLine: line };
  return { path, startLine: 1, endLine: Math.max(1, lineCounts(ctx).get(path) ?? 1) };
}

/** The line of `fromPath` that imports `toPath` (see the header), or 1. */
export function importLine(ctx, fromPath, toPath) {
  const blob = ctx.blobOf(fromPath);
  if (!blob) return 1;
  ctx.importStmt ??= ctx.db.prepare('SELECT specifier, line FROM raw_import WHERE blob_sha = ? ORDER BY line, specifier');
  const imports = ctx.importStmt.all(blob);
  if (imports.length === 0) return 1;
  const stem = stemOf(toPath).toLowerCase();
  const dir = baseOf(dirOf(toPath)).toLowerCase();
  const names = INDEX_STEMS.has(stem) ? [dir] : [stem];
  let best = imports[0];
  let bestScore = 0;
  for (const imp of imports) {
    const segs = String(imp.specifier)
      .replace(/\\/g, '/')
      .replace(/\.[a-z0-9]+$/i, '')
      .split(/[/.:]+/)
      .filter((s) => s !== '')
      .map((s) => s.toLowerCase());
    const last = segs.at(-1);
    const score = names.includes(last) ? 2 : segs.includes(stem) || segs.includes(dir) ? 1 : 0;
    if (score > bestScore) {
      best = imp;
      bestScore = score;
    }
  }
  return best.line;
}

/** Included, non-generated analysed files per module: Map<module, [{path, loc, isTest}]>, by path. */
function moduleFiles(ctx) {
  const out = new Map();
  const rows = ctx.db.prepare('SELECT path, loc, is_test FROM metric_file WHERE commit_sha = ? ORDER BY path').all(ctx.commitSha);
  for (const r of rows) {
    if (!ctx.isIncluded(r.path) || ctx.isGenerated(r.path)) continue;
    const m = moduleOf(r.path);
    if (!out.has(m)) out.set(m, []);
    out.get(m).push({ path: r.path, loc: r.loc, isTest: r.is_test === 1 });
  }
  return out;
}

/** The module's representative file (see the header). */
export function representativeFile(modulePath, files) {
  const rank = (f) => (dirOf(f.path) === modulePath && ENTRY_RE.test(baseOf(f.path)) ? 0 : 1);
  return [...files].sort(
    (a, b) => rank(a) - rank(b) || Number(a.isTest) - Number(b.isTest) || b.loc - a.loc || compareStrings(a.path, b.path),
  )[0].path;
}

/**
 * The module graph in a folder scope, with locations.
 *
 * @returns {{modules: Array<{id: string, path: string, loc: number, fileCount: number, location: object}>,
 *            edges: Array<{id: string, from: string, to: string, importCount: number, location: object}>}}
 */
export function loadModuleGraph(ctx, folder = '') {
  const files = moduleFiles(ctx);
  const modules = [];
  const rows = ctx.db.prepare('SELECT module_path, file_count, loc FROM metric_module WHERE commit_sha = ? ORDER BY module_path').all(ctx.commitSha);
  for (const r of rows) {
    const own = files.get(r.module_path);
    if (!own || own.length === 0 || !inFolder(r.module_path, folder)) continue;
    const location = locate(ctx, representativeFile(r.module_path, own));
    if (!location) continue;
    modules.push({ id: `module:${r.module_path}`, path: r.module_path, loc: r.loc, fileCount: own.length, location });
  }
  const byPath = new Map(modules.map((m) => [m.path, m]));

  const firstPair = new Map();
  const fileEdges = ctx.db.prepare('SELECT from_path, to_path FROM metric_import_edge WHERE commit_sha = ? ORDER BY from_path, to_path').all(ctx.commitSha);
  for (const e of fileEdges) {
    if (!ctx.isIncluded(e.from_path) || !ctx.isIncluded(e.to_path) || ctx.isGenerated(e.from_path)) continue;
    const key = `${moduleOf(e.from_path)}\0${moduleOf(e.to_path)}`;
    if (!firstPair.has(key)) firstPair.set(key, e);
  }

  const edges = [];
  const moduleEdges = ctx.db.prepare('SELECT from_module, to_module, import_count FROM metric_module_edge WHERE commit_sha = ? ORDER BY from_module, to_module').all(ctx.commitSha);
  for (const e of moduleEdges) {
    const from = byPath.get(e.from_module);
    const to = byPath.get(e.to_module);
    if (!from || !to || from === to) continue;
    const pair = firstPair.get(`${e.from_module}\0${e.to_module}`);
    const location = pair ? locate(ctx, pair.from_path, importLine(ctx, pair.from_path, pair.to_path)) : { ...from.location, endLine: from.location.startLine };
    edges.push({ id: `imports:${from.id}->${to.id}`, from: from.id, to: to.id, importCount: e.import_count, location });
  }
  return { modules, edges };
}

/** '1 file' / '2 files'. */
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** A module as a skeleton element (plus its size for the cap). */
export function moduleElement(m) {
  return { id: m.id, kind: 'module', label: m.path, detail: `${count(m.fileCount, 'file')}, ${m.loc} LOC`, ...m.location, size: m.loc };
}

/** A module import edge as a skeleton edge. */
export function moduleEdge(e) {
  return { id: e.id, from: e.from, to: e.to, kind: 'import', label: count(e.importCount, 'import'), ...e.location };
}

/** The `limit` largest elements (size descending, then id). */
export function largest(elements, limit) {
  return [...elements].sort((a, b) => (b.size ?? 0) - (a.size ?? 0) || byId(a, b)).slice(0, Math.max(0, limit));
}

/**
 * The finished skeleton: elements and edges by id, edges only between kept
 * elements, the build-only `size` removed, and completeness for the cap.
 *
 * @param {{kind: string, scopeRef: string, title?: string, unit: string, cap: number,
 *          all: object[], kept: object[], edges: object[], extra?: object}} parts
 */
export function finishSkeleton({ kind, scopeRef, title, unit, cap, all, kept, edges, extra = {} }) {
  const ids = new Set(kept.map((e) => e.id));
  const shownEdges = edges.filter((e) => ids.has(e.from) && ids.has(e.to)).sort(byId);
  const strip = ({ size: _size, ...rest }) => rest;
  return {
    kind,
    scopeRef,
    ...(title ? { title } : {}),
    ...extra,
    elements: kept.map(strip).sort(byId),
    edges: shownEdges,
    completeness: {
      unit,
      shown: kept.length,
      total: all.length,
      cap,
      truncated: kept.length < all.length,
      edgesShown: shownEdges.length,
      edgesTotal: edges.length,
    },
  };
}

export { normaliseCap };
