// Package tree builder (CDIAG-007, FR-114): one lockfile's packages at the
// commit (metric_dependency, written by the Dependencies & secrets stage).
//
// Lockfiles record which packages are direct and which are transitive, but
// not which package pulls in which (raw_lockfile_entry has no parent), so
// the tree is two levels and never guesses the links:
//   lockfile:<path>      the root, ref the lockfile
//   ├─ package:<name>@<version>   each direct package (edge kind 'direct')
//   └─ transitive:<path>          a group node, when there are transitive packages
//      └─ package:<name>@<version>  each transitive package (edge kind 'transitive')
// Nodes are ordered by id; package attrs carry version, ecosystem, isDirect,
// isDev (the dev marker), advisoryCount and maxSeverity, and ref the package
// for click-through to Dependencies. Over the node limit the root, the group
// and direct packages are kept first. Scope: { kind: 'lockfile', path }; an
// excluded or unknown lockfile gives an empty tree.
import { sourceAt, compareStrings } from '../../../shared/diagrams/diagramModel.js';

function collect(ctx, scope) {
  const path = scope.path;
  const rows = ctx.isIncluded(path)
    ? ctx.db
        .prepare(
          `SELECT ecosystem, package, version, is_direct, is_dev, advisory_count, max_severity
             FROM metric_dependency WHERE commit_sha = ? AND lockfile_path = ? ORDER BY package, version`,
        )
        .all(ctx.commitSha, path)
    : [];
  const base = { title: `Packages in ${path}`, source: path, notes: [] };
  if (rows.length === 0) return { ...base, elements: [], edges: [], counts: { packages: 0, direct: 0, dev: 0 } };

  const rootId = `lockfile:${path}`;
  const groupId = `transitive:${path}`;
  const source = sourceAt(path, null);
  const elements = [
    { id: rootId, label: path, kind: 'lockfile', source, ref: { kind: 'file', path }, size: 3, attrs: {} },
  ];
  const edges = [];
  let hasTransitive = false;
  for (const r of rows) {
    const id = `package:${r.package}@${r.version}`;
    const isDirect = r.is_direct === 1;
    elements.push({
      id,
      label: r.package,
      kind: 'package',
      source,
      ref: { kind: 'package', path: r.package, ecosystem: r.ecosystem, version: r.version },
      size: isDirect ? 1 : 0,
      attrs: {
        version: r.version,
        ecosystem: r.ecosystem,
        isDirect,
        isDev: r.is_dev === 1,
        advisoryCount: r.advisory_count,
        maxSeverity: r.max_severity ?? null,
      },
    });
    if (isDirect) edges.push({ id: `direct:${id}`, from: rootId, to: id, kind: 'direct' });
    else {
      hasTransitive = true;
      edges.push({ id: `transitive:${id}`, from: groupId, to: id, kind: 'transitive' });
    }
  }
  if (hasTransitive) {
    elements.push({ id: groupId, label: 'Transitive dependencies', kind: 'group', source: null, ref: null, size: 2, attrs: {} });
    edges.push({ id: `transitive:${groupId}`, from: rootId, to: groupId, kind: 'transitive' });
  }
  elements.sort((a, b) => compareStrings(a.id, b.id));
  return {
    ...base,
    elements,
    edges,
    counts: {
      packages: rows.length,
      direct: rows.filter((r) => r.is_direct === 1).length,
      dev: rows.filter((r) => r.is_dev === 1).length,
    },
  };
}

export const packageTreeBuilder = {
  collect,
  /** One card per included lockfile with packages, ordered by path. */
  cards(ctx) {
    return ctx.db
      .prepare(
        `SELECT lockfile_path, COUNT(*) AS packages, SUM(is_direct) AS direct, SUM(is_dev) AS dev
           FROM metric_dependency WHERE commit_sha = ? GROUP BY lockfile_path ORDER BY lockfile_path`,
      )
      .all(ctx.commitSha)
      .filter((r) => ctx.isIncluded(r.lockfile_path))
      .map((r) => ({
        type: 'package_tree',
        scope: { kind: 'lockfile', path: r.lockfile_path },
        title: `Packages in ${r.lockfile_path}`,
        source: r.lockfile_path,
        counts: { packages: r.packages, direct: r.direct ?? 0, dev: r.dev ?? 0 },
      }));
  },
};
