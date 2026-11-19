// C4 context and containers skeleton (epic 18 AIDIAG-003, FR-123).
//
//   element  module    'module:<path>', as in the domain map (./domainSkeleton.js)
//            infra     'infra:<path>#<ordinal>', the Epic 17 infrastructure
//                      boxes (compose / Kubernetes objects, ../../diagrams/builders/infra.js);
//                      label the object name, detail its kind and image,
//                      lines the object's line
//            external  'external:<slug of the system name>', one per external
//                      system that a direct, non-dev package of an included
//                      lockfile maps to in resources/c4/known-externals.json
//                      (./knownExternals.js); packages that are not in the
//                      table are left out. Label the system name, detail the
//                      packages, lines the manifest line that declares the
//                      first package (else the lockfile's)
//   edge     import    module → module, as in the domain map
//            <kind>    infra → infra, 'infra-edge:<id>', the resolved
//                      compose / Kubernetes link (depends_on, volume, ...)
//            uses      module → external, 'uses:module:<m>->external:<x>',
//                      lines the first import of one of the system's packages
//                      from the module's files
// scopeRef: '' for the whole repo, or a folder: its modules and
// infrastructure, and the externals its modules import or its lockfiles
// declare.
// Cap: up to half the cap goes to externals (most used first) and
// infrastructure (largest first), the rest to the largest modules; a side
// that needs less leaves the room to the other.
// Returns null when there is nothing at all to show.
import { createDiagramContext, inFolder } from '../../diagrams/diagramContext.js';
import { infraBuilder } from '../../diagrams/builders/infra.js';
import { moduleOf } from '../../../worker/transform/modules.js';
import { LOCKFILE_FORMATS } from '../../../worker/deps/lockfiles/index.js';
import { compareStrings } from '../../../shared/diagrams/diagramModel.js';
import { lookupExternal, importUsesPackage } from './knownExternals.js';
import { loadModuleGraph, moduleElement, moduleEdge, largest, finishSkeleton, normaliseFolder, normaliseCap, dirOf, byId } from './skeletonCommon.js';

/** 'Google Cloud' → 'google-cloud'. */
export function externalSlug(name) {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function contentOf(ctx, path) {
  ctx.contentStmt ??= ctx.db.prepare(
    'SELECT c.content FROM raw_tree_entry t JOIN raw_blob_content c ON c.blob_sha = t.blob_sha WHERE t.commit_sha = ? AND t.path = ?',
  );
  if (!ctx.isIncluded(path)) return null;
  const row = ctx.contentStmt.get(ctx.commitSha, path);
  return typeof row?.content === 'string' ? row.content : null;
}

/** The manifest (else lockfile) line that declares a package; the lockfile's first line when none does. */
function declarationOf(ctx, { lockfile, ecosystem, pkg }) {
  const base = lockfile.slice(lockfile.lastIndexOf('/') + 1);
  const format = LOCKFILE_FORMATS.find((f) => f.ecosystem === ecosystem && f.match(base));
  const dir = dirOf(lockfile);
  const manifest = format?.manifest ? (dir === '.' ? format.manifest : `${dir}/${format.manifest}`) : null;
  const token = ecosystem === 'maven' ? pkg.split(':').at(-1) : pkg;
  const re = new RegExp(`(^|[^A-Za-z0-9_.@/-])${escapeRe(token)}($|[^A-Za-z0-9_.-])`, ecosystem === 'npm' || ecosystem === 'go' ? '' : 'i');
  for (const path of manifest ? [manifest, lockfile] : [lockfile]) {
    const text = contentOf(ctx, path);
    if (text === null) continue;
    const i = text.split('\n').findIndex((line) => re.test(line));
    if (i !== -1) return { path, startLine: i + 1, endLine: i + 1 };
  }
  return { path: lockfile, startLine: 1, endLine: 1 };
}

/** External systems of the direct packages, with use edges from the given modules. */
function collectExternals(ctx, modules, folder) {
  const rows = ctx.db
    .prepare(
      `SELECT DISTINCT lockfile_path, ecosystem, package FROM metric_dependency
        WHERE commit_sha = ? AND is_direct = 1 AND is_dev = 0
        ORDER BY ecosystem, package, lockfile_path`,
    )
    .all(ctx.commitSha);
  const systems = new Map();
  for (const r of rows) {
    if (!ctx.isIncluded(r.lockfile_path)) continue;
    const name = lookupExternal(r.ecosystem, r.package);
    if (!name) continue;
    const id = `external:${externalSlug(name)}`;
    if (!systems.has(id)) systems.set(id, { id, name, packages: [], declaredInScope: false });
    const sys = systems.get(id);
    if (!sys.packages.some((p) => p.ecosystem === r.ecosystem && p.pkg === r.package)) {
      sys.packages.push({ ecosystem: r.ecosystem, pkg: r.package, lockfile: r.lockfile_path });
    }
    if (inFolder(r.lockfile_path, folder)) sys.declaredInScope = true;
  }

  const moduleIds = new Set(modules.map((m) => m.id));
  const uses = new Map();
  if (systems.size > 0 && moduleIds.size > 0) {
    const packages = [...systems.values()].flatMap((s) => s.packages.map((p) => ({ ...p, systemId: s.id })));
    const imports = ctx.db
      .prepare(
        `SELECT t.path, i.specifier, i.line FROM raw_tree_entry t JOIN raw_import i ON i.blob_sha = t.blob_sha
          WHERE t.commit_sha = ? ORDER BY t.path, i.line, i.specifier`,
      )
      .all(ctx.commitSha);
    for (const imp of imports) {
      if (!ctx.isIncluded(imp.path) || ctx.isGenerated(imp.path)) continue;
      const moduleId = `module:${moduleOf(imp.path)}`;
      if (!moduleIds.has(moduleId)) continue;
      const hit = packages.find((p) => importUsesPackage(p.ecosystem, imp.specifier, p.pkg));
      if (!hit) continue;
      const id = `uses:${moduleId}->${hit.systemId}`;
      if (uses.has(id)) continue;
      uses.set(id, { id, from: moduleId, to: hit.systemId, kind: 'uses', label: hit.pkg, path: imp.path, startLine: imp.line, endLine: imp.line });
    }
  }

  const used = new Map();
  for (const u of uses.values()) used.set(u.to, (used.get(u.to) ?? 0) + 1);
  const elements = [];
  for (const sys of systems.values()) {
    if (folder !== '' && !sys.declaredInScope && !used.has(sys.id)) continue;
    elements.push({
      id: sys.id,
      kind: 'external',
      label: sys.name,
      detail: sys.packages.map((p) => `${p.ecosystem} ${p.pkg}`).join(', '),
      ...declarationOf(ctx, sys.packages[0]),
      size: used.get(sys.id) ?? 0,
    });
  }
  return { elements, edges: [...uses.values()] };
}

function collectInfra(ctx, folder) {
  const parts = infraBuilder.collect(ctx, folder ? { kind: 'folder', path: folder } : { kind: 'repo', path: null });
  const elements = parts.elements
    .filter((b) => b.source?.path)
    .map((b) => {
      const image = b.rows.find((r) => r.kind === 'image')?.label;
      const line = Number.isInteger(b.source.line) && b.source.line >= 1 ? b.source.line : 1;
      return {
        id: b.id,
        kind: 'infra',
        label: b.label,
        detail: image ? `${b.kind}, image ${image}` : b.kind,
        path: b.source.path,
        startLine: line,
        endLine: line,
        size: b.size,
      };
    });
  const edges = parts.edges
    .filter((e) => e.source?.path)
    .map((e) => {
      const line = Number.isInteger(e.source.line) && e.source.line >= 1 ? e.source.line : 1;
      return { id: `infra-${e.id}`, from: e.from, to: e.to, kind: e.kind, ...(e.label ? { label: e.label } : {}), path: e.source.path, startLine: line, endLine: line };
    });
  return { elements, edges };
}

export function buildC4Skeleton({ db, commitSha, scopeRef = '', cap } = {}) {
  const folder = normaliseFolder(scopeRef);
  const limit = normaliseCap(cap);
  const ctx = createDiagramContext(db, commitSha);
  const graph = loadModuleGraph(ctx, folder);
  const modules = graph.modules.map(moduleElement);
  const infra = collectInfra(ctx, folder);
  const externals = collectExternals(ctx, graph.modules, folder);

  const others = [
    ...[...externals.elements].sort((a, b) => b.size - a.size || byId(a, b)),
    ...[...infra.elements].sort((a, b) => b.size - a.size || compareStrings(a.id, b.id)),
  ];
  const all = [...modules, ...others];
  if (all.length === 0) return null;
  let otherRoom = Math.min(others.length, Math.floor(limit / 2));
  const moduleRoom = Math.min(modules.length, limit - otherRoom);
  otherRoom = Math.min(others.length, limit - moduleRoom);
  const kept = [...largest(modules, moduleRoom), ...others.slice(0, otherRoom)];

  return finishSkeleton({
    kind: 'c4',
    scopeRef: folder,
    title: folder ? `Containers in ${folder}` : 'C4 context and containers',
    unit: 'elements',
    cap: limit,
    all,
    kept,
    edges: [...graph.edges.map(moduleEdge), ...infra.edges, ...externals.edges],
  });
}
