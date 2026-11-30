// Class diagram builder (CDIAG-007, FR-112, FR-118): the type symbols of a
// module, folder or file (raw_symbol kinds class, interface, struct, enum,
// type, and Ruby modules) with their members, and the resolved type edges
// between them (metric_type_edge, written by Transform,
// src/worker/transform/typeEdges.js).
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
// Ruby (RUBY-005). A Ruby class or module reopened in several files (or
// twice in one) is one box per scope, merged by qualified name: the first
// definition in the scope (path, line) gives the id, label and source, and
// `class << X` (#<Class:X>) folds into X's box. Its rows are the members of
// every definition, ordered by path then line, each kind and qualified name
// once (`attr_reader :name` in both files is one row); its edges are merged
// too (one edge per kind and pair of boxes, weights added), so neither types,
// members nor edges are counted twice, also on the cards.
// C and C++ (CCPP-006). Unions are types. A C++ method defined out of line
// (`void Scene::add() {}` in scene.cpp, its parent a namespace) is a row of
// the type whose qualified name is the method's without its last `::`
// segment (geo::Scene, typically in a header): the one type of that name in
// the method's file, else the one in the commit (none when that is
// ambiguous), so a header class shows the methods its source file defines.
// Generated or vendored files are left out. Cards: one per module (Epic 06
// moduleOf) that has types.
import { moduleOf } from '../../../worker/transform/modules.js';
import { inFolder } from '../diagramContext.js';
import { note, plural, sourceAt, compareStrings } from '../../../shared/diagrams/diagramModel.js';

const TYPE_KINDS = ['class', 'interface', 'struct', 'union', 'enum', 'type'];
/** Languages whose out-of-line methods are rows of their class (CCPP-006). */
const OUT_OF_LINE_LANGUAGES = new Set(['c', 'cpp']);
const MEMBER_KINDS = ['field', 'property', 'method'];
const IN_TYPES = TYPE_KINDS.map((k) => `'${k}'`).join(', ');
const IN_MEMBERS = MEMBER_KINDS.map((k) => `'${k}'`).join(', ');
/** Type symbols: TYPE_KINDS, plus Ruby modules (C#, TS and Rust `module` symbols are namespaces, not types). */
const TYPE_FILTER = `(s.kind IN (${IN_TYPES}) OR (s.kind = 'module' AND b.language = 'ruby'))`;
const SINGLETON_Q = /^#<Class:(.*)>$/;

const key = (symbolId, path) => `${symbolId}\u0000${path}`;

/** The Ruby merge key of a type (its qualified name; X for `#<Class:X>`), or null for other languages. */
function mergeKeyOf(r, qualified) {
  if (r.language !== 'ruby') return null;
  return `ruby\u0000${SINGLETON_Q.exec(qualified)?.[1] ?? qualified}`;
}

/** The box group of a type: Ruby types by qualified name, any other type on its own. */
const groupOf = (t) => t.merge ?? t.id;

/**
 * Groups types into boxes, in order: Map<group, {rep, types}>. The
 * representative is the group's first type that is not a `class << X`.
 */
function groupTypes(types) {
  const groups = new Map();
  for (const t of types) {
    const g = groups.get(groupOf(t)) ?? { rep: null, types: [] };
    groups.set(groupOf(t), g);
    g.types.push(t);
    if (!g.rep || (g.rep.singleton && !t.singleton)) g.rep = t;
  }
  return groups;
}

/** Every included type at the commit: Map<key, type>, with box ids assigned. */
function loadTypes(ctx) {
  const rows = ctx.db
    .prepare(
      `SELECT s.id, s.kind, s.name, s.qualified_name, s.start_line, t.path, b.is_generated, b.language
         FROM raw_tree_entry t
         JOIN raw_blob b ON b.blob_sha = t.blob_sha
         JOIN raw_symbol s ON s.blob_sha = t.blob_sha
        WHERE t.commit_sha = ? AND ${TYPE_FILTER}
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
    types.set(key(r.id, r.path), {
      id,
      symbolId: r.id,
      path: r.path,
      kind: r.kind,
      label: r.name,
      line: r.start_line,
      merge: mergeKeyOf(r, qualified),
      singleton: r.language === 'ruby' && SINGLETON_Q.test(qualified),
      qualified,
      language: r.language,
    });
  }
  return types;
}

/**
 * C++ methods defined out of line, by the symbol id of their type (see the
 * header): Map<symbol id, method rows>. `types` is every included type.
 */
function outOfLineMethods(ctx, types) {
  /** qualified name → C / C++ types of that name */
  const byQualified = new Map();
  for (const t of types.values()) {
    if (!OUT_OF_LINE_LANGUAGES.has(t.language)) continue;
    const list = byQualified.get(t.qualified) ?? [];
    list.push(t);
    byQualified.set(t.qualified, list);
  }
  const out = new Map();
  if (byQualified.size === 0) return out;
  const rows = ctx.db
    .prepare(
      `SELECT m.id, m.kind, m.name, m.qualified_name, m.visibility, m.type_text, m.start_line, t.path, b.is_generated
         FROM raw_tree_entry t
         JOIN raw_blob b ON b.blob_sha = t.blob_sha
         JOIN raw_symbol m ON m.blob_sha = t.blob_sha
         LEFT JOIN raw_symbol p ON p.id = m.parent_id
        WHERE t.commit_sha = ? AND b.language = 'cpp' AND m.kind = 'method' AND (m.parent_id IS NULL OR p.kind = 'namespace')
        ORDER BY t.path, m.start_line, m.id`,
    )
    .all(ctx.commitSha);
  for (const m of rows) {
    if (m.is_generated || ctx.isGenerated(m.path) || !ctx.isIncluded(m.path)) continue;
    const qn = String(m.qualified_name ?? '');
    const cut = qn.lastIndexOf('::');
    if (cut <= 0) continue;
    const cands = byQualified.get(qn.slice(0, cut)) ?? [];
    const local = cands.filter((t) => t.path === m.path);
    const owner = local.length === 1 ? local[0] : local.length === 0 && cands.length === 1 ? cands[0] : null;
    if (!owner) continue;
    const list = out.get(owner.symbolId) ?? [];
    list.push(m);
    out.set(owner.symbolId, list);
  }
  return out;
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
  /** key(symbol, path) of every shown type → its box id. */
  const boxOf = new Map();
  /** symbol id → [{ type, boxId, merged, repPath }] */
  const shownBySymbol = new Map();
  const boxes = new Map();
  for (const { rep, types: members } of groupTypes(shown).values()) {
    boxes.set(rep.id, {
      id: rep.id,
      label: rep.label,
      kind: rep.kind,
      stereotype: rep.kind === 'class' ? null : rep.kind,
      source: sourceAt(rep.path, rep.line),
      size: 0,
      rows: [],
    });
    for (const t of members) {
      boxOf.set(key(t.symbolId, t.path), rep.id);
      const list = shownBySymbol.get(t.symbolId) ?? [];
      list.push({ type: t, boxId: rep.id, merged: t.merge !== null, repPath: rep.path });
      shownBySymbol.set(t.symbolId, list);
    }
  }
  if (shown.length > 0) {
    const members = ctx.db
      .prepare(
        `SELECT m.id, m.parent_id, m.kind, m.name, m.qualified_name, m.visibility, m.type_text, m.start_line
           FROM raw_symbol m
           JOIN raw_symbol p ON p.id = m.parent_id
          WHERE p.kind IN (${IN_TYPES}, 'module') AND m.kind IN (${IN_MEMBERS})
            AND p.blob_sha IN (SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ?)
          ORDER BY m.start_line, m.id`,
      )
      .all(ctx.commitSha);
    /** box id → Ruby member key (kind, qualified name) per row, for the merge below. */
    const onceOf = new Map();
    for (const m of members) {
      for (const { type: t, boxId, merged, repPath } of shownBySymbol.get(m.parent_id) ?? []) {
        const at = t.path === repPath ? `${m.start_line}` : `${t.path}:${m.start_line}`;
        const row = {
          id: `${boxId}.${m.kind}:${m.name}@${at}`,
          label: m.name,
          kind: m.kind,
          type: m.type_text ?? null,
          visibility: m.visibility ?? null,
          flags: [],
          source: sourceAt(t.path, m.start_line),
        };
        if (merged) onceOf.set(row, `${m.kind}\u0000${m.qualified_name ?? m.name}`);
        boxes.get(boxId).rows.push(row);
      }
    }
    for (const [symbolId, methods] of outOfLineMethods(ctx, types)) {
      for (const { type: t, boxId, repPath } of shownBySymbol.get(symbolId) ?? []) {
        if (t.path !== repPath) continue;
        for (const m of methods) {
          boxes.get(boxId).rows.push({
            id: `${boxId}.${m.kind}:${m.name}@${m.path === repPath ? m.start_line : `${m.path}:${m.start_line}`}`,
            label: m.name,
            kind: m.kind,
            type: m.type_text ?? null,
            visibility: m.visibility ?? null,
            flags: [],
            source: sourceAt(m.path, m.start_line),
          });
        }
      }
    }
    for (const box of boxes.values()) {
      // A merged box has rows from several files: by path, then line (a stable
      // sort keeps one file's order); then a reopened Ruby class keeps the first
      // row of each kind and qualified name.
      box.rows.sort((a, b) => compareStrings(a.source.path, b.source.path) || a.source.line - b.source.line);
      const seen = new Set();
      box.rows = box.rows.filter((row) => {
        const once = onceOf.get(row);
        if (once === undefined) return true;
        if (seen.has(once)) return false;
        seen.add(once);
        return true;
      });
    }
  }
  for (const box of boxes.values()) {
    box.size = box.rows.length;
  }

  const edges = [];
  const edgeById = new Map();
  const outside = new Set();
  for (const e of loadEdges(ctx)) {
    const from = types.get(key(e.from_symbol_id, e.from_path));
    const to = types.get(key(e.to_symbol_id, e.to_path));
    if (!from || !to) continue;
    const fromBox = boxOf.get(key(from.symbolId, from.path));
    const toBox = boxOf.get(key(to.symbolId, to.path));
    if (fromBox && toBox) {
      const id = `${e.kind}:${fromBox}->${toBox}`;
      const merged = edgeById.get(id);
      if (merged) {
        merged.weight += e.ref_count;
        merged.attrs.refCount += e.ref_count;
        continue;
      }
      const edge = {
        id,
        from: fromBox,
        to: toBox,
        kind: e.kind,
        weight: e.ref_count,
        source: sourceAt(e.from_path, e.line),
        attrs: { refCount: e.ref_count },
      };
      edgeById.set(id, edge);
      edges.push(edge);
    } else if (fromBox || toBox) {
      outside.add(fromBox ? `${e.kind}\u0000${fromBox}\u0000>${groupOf(to)}` : `${e.kind}\u0000${groupOf(from)}\u0000>${toBox}`);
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
      note('edges_outside_scope', outside.size, `${plural(outside.size, 'relation')} outside this scope`),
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
    /** key(symbol, path) → { module, group } */
    const placeOf = new Map();
    for (const [k, t] of types) {
      const m = moduleOf(t.path);
      placeOf.set(k, { module: m, group: groupOf(t) });
      const c = perModule.get(m) ?? { groups: new Set(), edges: new Set() };
      perModule.set(m, c);
      c.groups.add(groupOf(t));
    }
    for (const e of loadEdges(ctx)) {
      const a = placeOf.get(key(e.from_symbol_id, e.from_path));
      const b = placeOf.get(key(e.to_symbol_id, e.to_path));
      if (a !== undefined && b !== undefined && a.module === b.module) {
        perModule.get(a.module).edges.add(`${e.kind}\u0000${a.group}\u0000${b.group}`);
      }
    }
    return [...perModule.keys()].sort(compareStrings).map((m) => {
      const scope = { kind: 'module', path: m };
      const c = perModule.get(m);
      return { type: 'class', scope, title: scopeTitle(scope), source: m, counts: { types: c.groups.size, edges: c.edges.size } };
    });
  },
};
