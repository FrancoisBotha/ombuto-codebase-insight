// Class diagram builder (CDIAG-007, FR-112, FR-118): the type symbols of a
// module, folder or file (raw_symbol kinds class, interface, struct, enum,
// type) with their members, and the resolved type edges between them
// (metric_type_edge, written by Transform, src/worker/transform/typeEdges.js).
//
//   box   one per type at a path, id 'type:<path>#<qualified name>' (a
//         second type of that name in the file gets '@<line>'), ordered by
//         id; kind is the symbol kind, stereotype the kind for anything but
//         a class; size is the member count.
//   row   the type's direct field, property and method children in line
//         order, with visibility and declared type text (field type or
//         return type). Members declared outside the type (Go receivers,
//         Rust impl blocks) are not rows; their type references still make
//         edges.
//   edge  extends / implements / association between two shown types, id
//         '<kind>:<from>-><to>', source the first reference's line.
//   notes edges_outside_scope (an edge with one end in the scope, the other
//         a repo type outside it) and type_refs_unresolved (external type
//         references, metric_type_ref_count, for module and folder scopes).
// Generated or vendored files are left out. Cards: one per module (Epic 06
// moduleOf) that has types.
import { moduleOf } from '../../../worker/transform/modules.js';
import { inFolder } from '../diagramContext.js';
import { note, plural, sourceAt, compareStrings } from '../../../shared/diagrams/diagramModel.js';

const TYPE_KINDS = ['class', 'interface', 'struct', 'enum', 'type'];
const MEMBER_KINDS = ['field', 'property', 'method'];
const IN_TYPES = TYPE_KINDS.map((k) => `'${k}'`).join(', ');
const IN_MEMBERS = MEMBER_KINDS.map((k) => `'${k}'`).join(', ');

const key = (symbolId, path) => `${symbolId}\u0000${path}`;

/** Every included type at the commit: Map<key, type>, with box ids assigned. */
function loadTypes(ctx) {
  const rows = ctx.db
    .prepare(
      `SELECT s.id, s.kind, s.name, s.qualified_name, s.start_line, t.path, b.is_generated
         FROM raw_tree_entry t
         JOIN raw_blob b ON b.blob_sha = t.blob_sha
         JOIN raw_symbol s ON s.blob_sha = t.blob_sha
        WHERE t.commit_sha = ? AND s.kind IN (${IN_TYPES})
        ORDER BY t.path, s.start_line, s.id`,
    )
    .all(ctx.commitSha);
  const types = new Map();
  const used = new Set();
  for (const r of rows) {
    if (r.is_generated || ctx.isGenerated(r.path) || !ctx.isIncluded(r.path)) continue;
    const qualified = r.qualified_name ?? r.name;
    let id = `type:${r.path}#${qualified}`;
    if (used.has(id)) id = `${id}@${r.start_line}`;
    for (let n = 2; used.has(id); n++) id = `type:${r.path}#${qualified}@${r.start_line}.${n}`;
    used.add(id);
    types.set(key(r.id, r.path), { id, symbolId: r.id, path: r.path, kind: r.kind, label: r.name, line: r.start_line });
  }
  return types;
}

function loadEdges(ctx) {
  return ctx.db
    .prepare('SELECT from_symbol_id, to_symbol_id, kind, ref_count, from_path, to_path, line FROM metric_type_edge WHERE commit_sha = ?')
    .all(ctx.commitSha);
}

function scopeMatcher(scope) {
  if (scope.kind === 'file') return (path) => path === scope.path;
  if (scope.kind === 'module') return (path) => moduleOf(path) === scope.path;
  return (path) => inFolder(path, scope.path);
}

function scopeTitle(scope) {
  if (scope.kind === 'folder' && scope.path === '') return 'Classes in the repository';
  if (scope.kind === 'module' && scope.path === '.') return 'Classes in the repository root';
  return `Classes in ${scope.path}`;
}

function unresolvedRefs(ctx, scope) {
  if (scope.kind === 'file') return 0;
  const rows = ctx.db.prepare('SELECT module_path, external_count FROM metric_type_ref_count WHERE commit_sha = ?').all(ctx.commitSha);
  const match = scope.kind === 'module' ? (m) => m === scope.path : (m) => scope.path === '' || inFolder(m, scope.path);
  return rows.filter((r) => match(r.module_path)).reduce((n, r) => n + r.external_count, 0);
}

function collect(ctx, scope) {
  const types = loadTypes(ctx);
  const inScope = scopeMatcher(scope);
  const shown = [...types.values()].filter((t) => inScope(t.path));
  const shownBySymbol = new Map();
  for (const t of shown) {
    const list = shownBySymbol.get(t.symbolId) ?? [];
    list.push(t);
    shownBySymbol.set(t.symbolId, list);
  }

  const boxes = new Map();
  for (const t of shown) {
    boxes.set(t.id, {
      id: t.id,
      label: t.label,
      kind: t.kind,
      stereotype: t.kind === 'class' ? null : t.kind,
      source: sourceAt(t.path, t.line),
      size: 0,
      rows: [],
    });
  }
  if (shown.length > 0) {
    const members = ctx.db
      .prepare(
        `SELECT m.id, m.parent_id, m.kind, m.name, m.visibility, m.type_text, m.start_line
           FROM raw_symbol m
           JOIN raw_symbol p ON p.id = m.parent_id
          WHERE p.kind IN (${IN_TYPES}) AND m.kind IN (${IN_MEMBERS})
            AND p.blob_sha IN (SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ?)
          ORDER BY m.start_line, m.id`,
      )
      .all(ctx.commitSha);
    for (const m of members) {
      for (const t of shownBySymbol.get(m.parent_id) ?? []) {
        const box = boxes.get(t.id);
        box.rows.push({
          id: `${t.id}.${m.kind}:${m.name}@${m.start_line}`,
          label: m.name,
          kind: m.kind,
          type: m.type_text ?? null,
          visibility: m.visibility ?? null,
          flags: [],
          source: sourceAt(t.path, m.start_line),
        });
      }
    }
  }
  for (const box of boxes.values()) box.size = box.rows.length;

  const edges = [];
  let outside = 0;
  for (const e of loadEdges(ctx)) {
    const from = types.get(key(e.from_symbol_id, e.from_path));
    const to = types.get(key(e.to_symbol_id, e.to_path));
    if (!from || !to) continue;
    const fromIn = boxes.has(from.id);
    const toIn = boxes.has(to.id);
    if (fromIn && toIn) {
      edges.push({
        id: `${e.kind}:${from.id}->${to.id}`,
        from: from.id,
        to: to.id,
        kind: e.kind,
        weight: e.ref_count,
        source: sourceAt(e.from_path, e.line),
        attrs: { refCount: e.ref_count },
      });
    } else if (fromIn || toIn) {
      outside += 1;
    }
  }

  const unresolved = unresolvedRefs(ctx, scope);
  const elements = [...boxes.values()].sort((a, b) => compareStrings(a.id, b.id));
  return {
    title: scopeTitle(scope),
    source: scope.path === '' ? 'Repository' : scope.path,
    elements,
    edges,
    notes: [
      note('type_refs_unresolved', unresolved, `${plural(unresolved, 'type reference')} unresolved`),
      note('edges_outside_scope', outside, `${plural(outside, 'relation')} outside this scope`),
    ],
    counts: { types: elements.length, edges: edges.length },
  };
}

export const classBuilder = {
  collect,
  /** One class diagram card per module that has types, ordered by module path. */
  cards(ctx) {
    const types = loadTypes(ctx);
    const perModule = new Map();
    const moduleOfType = new Map();
    for (const [k, t] of types) {
      const m = moduleOf(t.path);
      moduleOfType.set(k, m);
      perModule.set(m, { types: (perModule.get(m)?.types ?? 0) + 1, edges: perModule.get(m)?.edges ?? 0 });
    }
    for (const e of loadEdges(ctx)) {
      const a = moduleOfType.get(key(e.from_symbol_id, e.from_path));
      const b = moduleOfType.get(key(e.to_symbol_id, e.to_path));
      if (a !== undefined && a === b) perModule.get(a).edges += 1;
    }
    return [...perModule.keys()].sort(compareStrings).map((m) => {
      const scope = { kind: 'module', path: m };
      return { type: 'class', scope, title: scopeTitle(scope), source: m, counts: perModule.get(m) };
    });
  },
};
