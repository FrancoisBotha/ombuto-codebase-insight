// Type edges of a commit (CDIAG-005, FR-110): resolves the commit's
// raw_type_ref rows (written by Extract files, src/worker/parse/languages/)
// to type symbols in the repo and returns the edges between types plus the
// per-module counts of resolved and external references. The Transform stage
// writes them to metric_type_edge and metric_type_ref_count.
//
// Types are symbols of kind class, interface, struct, union (C / C++,
// CCPP-006), enum and type, plus Ruby modules (RUBY-005: a Ruby module is a
// mixin target and holds methods; the `module` symbols of C# namespaces, TS
// namespaces and Rust mods are not types).
//
// C and C++ (CCPP-006, epic 53 FR-260) are one language family (a .h is read
// as one or the other per repository, and C++ uses C structs). Beyond the
// rules below:
//   - an #include brings every type of the header in, and so do the headers
//     it includes in turn (the preprocessor pastes them in): step 2 follows
//     the include resolutions transitively;
//   - a typedef is not a type, but a reference that resolves to nothing is
//     looked up as a typedef name (same file, then included files, then a
//     unique one in the repo) and resolved again as the type that typedef
//     aliases (its own field_type reference, `typedef struct point point_t;`
//     → point), up to ALIAS_DEPTH typedefs deep;
//   - an out-of-line method (`void Scene::add() {}`, its parent a namespace)
//     belongs to the type whose qualified name is the method's without its
//     last `::` segment (`geo::Scene`): the same file first, else a unique
//     one in the repo, so a source file's definitions attach to the class in
//     its header.
//
// Owner. An edge runs from the type that owns the reference:
//   - a type symbol (class, interface, struct, enum, type) owns its own
//     extends / implements / embeds (and any field_type on a type alias);
//   - a field, property or method owns nothing itself: its reference goes to
//     its parent type. A method declared outside its type (Go receivers, Rust
//     impl blocks) has no type parent; its receiver is the second-to-last
//     segment of its qualified name (`Point.Scale` → Point), looked up as a
//     type of that name in the same file, then the same folder (unique match
//     only).
//   - Anything else (a top-level function's return type, a nested function)
//     is not a type relationship and is skipped: not resolved, not counted.
//
// Resolution. The target is the name as written. `::` is read as `.` (in the
// target and in qualified names, so Ruby's `Billing::Invoice` matches), a
// leading `::` (Ruby's top-level constant) is dropped, and
// leading Rust path keywords (crate, self, super) are dropped. A bare name
// (`Base`) and a qualified name (`models.Base`) are looked up in order, and
// the first step that has any candidate decides:
//   1. Same file: a type of that name (qualified: whose qualified name is, or
//      ends with, the target, so `Outer.Inner` matches a nested type).
//   2. Resolved imports (Epic 06, metric_import_edge's per-import
//      resolutions): types of the last segment's name in the files an import
//      of this file resolves to, when the import brings the name in:
//        - bare name: the import names it (`import { Base }`,
//          `from m import Base`), or, in Java, C# and Rust, the import takes
//          the whole module (`import a.b.Base;`, `using A.B;`, `use a::Base;`);
//        - qualified name: the import takes the whole module (`import * as
//          models`, `import models`, Go packages, Rust `mod`), or names the
//          qualifier's first segment.
//   3. The module: a type of that name in the same folder, then in the same
//      Epic 06 module (moduleOf, MODULE_DEPTH folders). A qualified name only
//      matches here by qualified name (never by its last segment alone), so
//      `JSX.Element` or `pkg.Options` never land on an unrelated local type.
// Candidates must be in the same language family (JS, JSX, TS and TSX are
// one family). When a step has more than one candidate, top-level types are
// preferred; if that still leaves more than one, the reference is external —
// never guessed — and later steps are not tried. Ruby candidates that all
// share one qualified name are one class reopened in several files (or twice
// in one), not a choice: the first definition (path, line, id) is the target.
// The class diagram merges the reopened definitions by qualified name.
//
// Kinds (raw_type_ref.kind → metric_type_edge.kind, TYPE_EDGE_KIND_OF):
//   extends      → extends
//   implements   → implements      (also Rust `impl Trait for Type`)
//   mixin        → implements      (Ruby include / extend / prepend, RUBY-005:
//                  the class takes the module's methods, as from an interface
//                  with a default implementation)
//   embeds       → Go embedding: implements when a struct (or other
//                  non-interface) embeds an interface — it satisfies that
//                  interface through the embedded value — and extends
//                  otherwise (struct in struct: promoted members; interface
//                  in interface: the interface extends it).
//   field_type   → association     (the owning type holds the target)
//   return_type  → association     (a member of the owning type returns it)
//   friend       → association     (C++ `friend class X;`, CCPP-006: the
//                  owning type grants X access to its members)
// Repeated references of one kind between the same two types are one edge
// with ref_count and the first (lowest) line. Self-references are kept.
//
// External. A reference that resolves to no repo type is external: it is
// never stored as an edge, only counted on its owner's module
// (metric_type_ref_count) and in the stage stats.
//
// Determinism. Output depends only on the rows, not their order: candidates
// are only taken when unique, and edges are sorted by owner (path, line,
// qualified name, id), kind (extends, implements, association) and target
// (path, line, qualified name, id); modules by path.
import { moduleOf } from './modules.js';

const TYPE_KINDS = new Set(['class', 'interface', 'struct', 'union', 'enum', 'type']);
/** Whether a symbol is a type: one of TYPE_KINDS, or a Ruby module. */
const isType = (s) => TYPE_KINDS.has(s.kind) || (s.kind === 'module' && s.language === 'ruby');
const MEMBER_KINDS = new Set(['field', 'property', 'method']);

/** raw_type_ref.kind → metric_type_edge.kind; embeds depends on the types (see embedsKind). */
export const TYPE_EDGE_KIND_OF = Object.freeze({
  extends: 'extends',
  implements: 'implements',
  mixin: 'implements',
  embeds: 'extends',
  field_type: 'association',
  return_type: 'association',
  friend: 'association',
});

/** metric_type_edge.kind values in output order. */
export const TYPE_EDGE_KINDS = Object.freeze(['extends', 'implements', 'association']);

/** Languages where an import of a whole module brings its type names into scope unqualified. */
const WHOLE_IMPORT_BRINGS_NAMES = new Set(['java', 'c_sharp', 'rust', 'c', 'cpp']);

const RUST_PATH_KEYWORDS = new Set(['crate', 'self', 'super']);

/** C and C++ (CCPP-006): one family, transitive includes, typedef names, out-of-line methods. */
const C_FAMILY = 'c';
/** How many typedefs deep a C / C++ typedef name is followed (`typedef point_t pt;`). */
const ALIAS_DEPTH = 3;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** JS / TS and the Vue / Svelte components whose <script> blocks are JS / TS (DEADC-009). */
const JS_FAMILY_LANGUAGES = new Set(['javascript', 'typescript', 'tsx', 'vue', 'svelte']);
const familyOf = (language) => (JS_FAMILY_LANGUAGES.has(language) ? 'js' : language === 'cpp' ? C_FAMILY : language ?? '');
const dirOf = (p) => {
  const i = p.lastIndexOf('/');
  return i === -1 ? '' : p.slice(0, i);
};
const AMBIGUOUS = Symbol('ambiguous');

/** Splits a target as written into segments (`a::b::C` and `a.b.C` → [a, b, C]). */
function segmentsOf(target) {
  const segs = String(target ?? '')
    .replace(/::/g, '.')
    .split('.')
    .map((s) => s.trim())
    .filter(Boolean);
  while (segs.length > 1 && RUST_PATH_KEYWORDS.has(segs[0])) segs.shift();
  return segs;
}

/** Embedded type → edge kind (Go): a non-interface embedding an interface implements it. */
function embedsKind(owner, target) {
  return target.kind === 'interface' && owner.kind !== 'interface' ? 'implements' : 'extends';
}

/**
 * @typedef {{id: number, path: string, language: string|null, kind: string, name: string,
 *            qualifiedName: string|null, parentId: number|null, startLine: number}} TypeSymbol
 * @typedef {{id: number, path: string, language: string|null, symbolId: number, kind: string,
 *            targetName: string, line: number}} TypeRef
 */

/**
 * The type-name resolver behind resolveTypeEdges, shared with call
 * resolution (src/worker/transform/callEdges.js, CALLG-003) so both follow the
 * same rules (same file, resolved imports, the module; unique candidates only).
 *
 * @param {object} args
 * @param {TypeSymbol[]} args.symbols      every symbol of the commit's files
 * @param {Array<{fromPath: string, toPath: string, importedNames: string[]|null}>} args.resolutions
 * @param {Map<number, string>} [args.aliases]   C / C++ typedef symbol id → the type name it aliases
 * @returns {{byId: Map<number, TypeSymbol>, ownerOf: (sym: TypeSymbol) => TypeSymbol|null,
 *            resolve: (ref: {targetName: string, path: string, language: string|null}, owner: {path: string}) => TypeSymbol|null}}
 */
export function createTypeResolver({ symbols = [], resolutions = [], aliases = new Map() }) {
  const byId = new Map();
  const typesByPath = new Map();
  const typesByName = new Map(); // family \0 name → types
  const typesByQualified = new Map(); // C / C++ qualified name → types
  const typedefsByName = new Map(); // C / C++ typedef name → typedef symbols with an alias
  for (const s of symbols) {
    byId.set(s.id, s);
    const cFamily = familyOf(s.language) === C_FAMILY;
    if (cFamily && s.kind === 'typedef' && aliases.has(s.id)) push(typedefsByName, s.name, s);
    if (!isType(s)) continue;
    push(typesByPath, s.path, s);
    push(typesByName, `${familyOf(s.language)}\0${s.name}`, s);
    if (cFamily) push(typesByQualified, s.qualifiedName ?? s.name, s);
  }
  const importsByFrom = new Map();
  for (const r of resolutions) push(importsByFrom, r.fromPath, r);
  /** C / C++: every file a file includes, directly or through the headers it includes, as whole-module imports. */
  const includeCache = new Map();
  const includedFrom = (path) => {
    if (includeCache.has(path)) return includeCache.get(path);
    const seen = new Set([path]);
    const queue = [path];
    const out = [];
    while (queue.length > 0) {
      for (const imp of importsByFrom.get(queue.shift()) ?? []) {
        if (seen.has(imp.toPath)) continue;
        seen.add(imp.toPath);
        queue.push(imp.toPath);
        out.push({ fromPath: path, toPath: imp.toPath, importedNames: null });
      }
    }
    includeCache.set(path, out);
    return out;
  };
  const importsOf = (path, family) => (family === C_FAMILY ? includedFrom(path) : importsByFrom.get(path) ?? []);

  const isTopLevel = (s) => {
    const p = s.parentId === null || s.parentId === undefined ? null : byId.get(s.parentId);
    return !p || !isType(p);
  };
  const firstDefinition = (a, b) => cmp(a.path, b.path) || a.startLine - b.startLine || a.id - b.id;
  /** One symbol, AMBIGUOUS, or null when there are no candidates. */
  const pick = (cands) => {
    const unique = [...new Map(cands.map((c) => [c.id, c])).values()];
    if (unique.length === 0) return null;
    if (unique.length === 1) return unique[0];
    const qn = unique[0].qualifiedName;
    if (qn && unique.every((c) => c.language === 'ruby' && c.qualifiedName === qn)) return unique.sort(firstDefinition)[0];
    const top = unique.filter(isTopLevel);
    return top.length === 1 ? top[0] : AMBIGUOUS;
  };
  const sameFamily = (a, family) => familyOf(a.language) === family;
  const qualifiedMatch = (s, dotted) => {
    const qn = (s.qualifiedName ?? s.name).replace(/::/g, '.');
    return qn === dotted || qn.endsWith(`.${dotted}`);
  };

  /** C / C++ out-of-line method `a::B::m`: the type qualified a::B, in its file, else unique in the repo. */
  const outOfLineOwner = (sym) => {
    const qn = String(sym.qualifiedName ?? '');
    const cut = qn.lastIndexOf('::');
    if (cut <= 0) return null;
    const cands = typesByQualified.get(qn.slice(0, cut)) ?? [];
    const local = pick(cands.filter((t) => t.path === sym.path));
    const found = local !== null ? local : pick(cands);
    return found === AMBIGUOUS ? null : found;
  };

  /** Owning type of a symbol that carries a reference, or null. */
  const ownerCache = new Map();
  const ownerOf = (sym) => {
    if (ownerCache.has(sym.id)) return ownerCache.get(sym.id);
    let owner = null;
    if (isType(sym)) owner = sym;
    else if (MEMBER_KINDS.has(sym.kind)) {
      const parent = sym.parentId === null || sym.parentId === undefined ? null : byId.get(sym.parentId);
      if (parent && isType(parent)) owner = parent;
      else if (sym.kind === 'method' && familyOf(sym.language) === C_FAMILY) owner = outOfLineOwner(sym);
      else if (sym.kind === 'method') {
        const segs = String(sym.qualifiedName ?? '').split('.');
        const receiver = segs.length >= 2 ? segs[segs.length - 2] : null;
        if (receiver) {
          const family = familyOf(sym.language);
          const local = pick((typesByPath.get(sym.path) ?? []).filter((t) => t.name === receiver && sameFamily(t, family)));
          if (local !== null) owner = local === AMBIGUOUS ? null : local;
          else {
            const dir = dirOf(sym.path);
            const near = pick((typesByName.get(`${family}\0${receiver}`) ?? []).filter((t) => dirOf(t.path) === dir));
            owner = near === AMBIGUOUS ? null : near;
          }
        }
      }
    }
    ownerCache.set(sym.id, owner);
    return owner;
  };

  /** C / C++: the typedef a name means at `path` (same file, included files, else unique in the repo), or null. */
  const typedefAt = (name, path) => {
    const all = typedefsByName.get(name) ?? [];
    if (all.length === 0) return null;
    const local = pick(all.filter((t) => t.path === path));
    if (local !== null) return local === AMBIGUOUS ? null : local;
    const included = new Set(includedFrom(path).map((i) => i.toPath));
    const near = pick(all.filter((t) => included.has(t.path)));
    if (near !== null) return near === AMBIGUOUS ? null : near;
    const any = pick(all);
    return any === AMBIGUOUS ? null : any;
  };

  const resolve = (ref, owner, depth = 0) => {
    const found = lookup(ref, owner);
    if (found !== null) return found === AMBIGUOUS ? null : found;
    // C / C++: a typedef name stands for the type it aliases.
    if (familyOf(ref.language) !== C_FAMILY || depth >= ALIAS_DEPTH) return null;
    const td = typedefAt(String(ref.targetName ?? ''), ref.path);
    if (!td) return null;
    return resolve({ targetName: aliases.get(td.id), path: td.path, language: td.language }, { path: td.path }, depth + 1);
  };

  /** One symbol, AMBIGUOUS, or null when no step has a candidate. */
  const lookup = (ref, owner) => {
    const segs = segmentsOf(ref.targetName);
    if (segs.length === 0) return null;
    const simple = segs[segs.length - 1];
    const qualified = segs.length > 1;
    const dotted = segs.join('.');
    const family = familyOf(ref.language);
    const nameMatch = (t) => sameFamily(t, family) && (qualified ? qualifiedMatch(t, dotted) : t.name === simple);

    // 1. Same file.
    let found = pick((typesByPath.get(ref.path) ?? []).filter(nameMatch));
    if (found !== null) return found;

    // 2. Resolved imports that bring the name in (C / C++: transitive includes).
    const cands = [];
    for (const imp of importsOf(ref.path, family)) {
      const names = Array.isArray(imp.importedNames) ? imp.importedNames : null;
      const brings = qualified
        ? names === null || names.includes(segs[0])
        : names !== null
          ? names.includes(simple)
          : WHOLE_IMPORT_BRINGS_NAMES.has(ref.language);
      if (!brings) continue;
      for (const t of typesByPath.get(imp.toPath) ?? []) {
        if (t.name === simple && sameFamily(t, family)) cands.push(t);
      }
    }
    found = pick(cands);
    if (found !== null) return found;

    // 3. The module: same folder, then the Epic 06 module.
    const others = (typesByName.get(`${family}\0${simple}`) ?? []).filter((t) => t.path !== ref.path && nameMatch(t));
    const dir = dirOf(owner.path);
    found = pick(others.filter((t) => dirOf(t.path) === dir));
    if (found !== null) return found;
    const mod = moduleOf(owner.path);
    return pick(others.filter((t) => moduleOf(t.path) === mod));
  };

  return { byId, ownerOf, resolve };
}

/** C / C++ typedef symbol id → the type name it aliases: its first field_type reference (CCPP-006). */
function typedefAliases(symbols, typeRefs) {
  const typedefs = new Set(symbols.filter((s) => s.kind === 'typedef' && familyOf(s.language) === C_FAMILY).map((s) => s.id));
  const aliases = new Map();
  for (const r of typeRefs) {
    if (r.kind === 'field_type' && typedefs.has(r.symbolId) && !aliases.has(r.symbolId)) aliases.set(r.symbolId, r.targetName);
  }
  return aliases;
}

/**
 * Resolves type references to repo symbols. Pure.
 *
 * @param {object} args
 * @param {TypeSymbol[]} args.symbols      every symbol of the commit's files
 * @param {TypeRef[]} args.typeRefs        every raw_type_ref of the commit's files
 * @param {Array<{fromPath: string, toPath: string, importedNames: string[]|null}>} args.resolutions
 *        per-import resolutions from resolveImportEdges
 * @returns {{edges: Array<{fromSymbolId: number, toSymbolId: number, kind: string, refCount: number,
 *                          fromPath: string, toPath: string, line: number}>,
 *            modules: Array<{modulePath: string, refCount: number, resolvedCount: number, externalCount: number}>,
 *            stats: {refs: number, resolved: number, external: number}}}
 */
export function resolveTypeEdges({ symbols = [], typeRefs = [], resolutions = [] }) {
  const { byId, ownerOf, resolve } = createTypeResolver({ symbols, resolutions, aliases: typedefAliases(symbols, typeRefs) });

  const edgeMap = new Map();
  const moduleMap = new Map();
  let refs = 0;
  let resolvedCount = 0;
  for (const ref of typeRefs) {
    if (!(ref.kind in TYPE_EDGE_KIND_OF)) continue;
    const sym = byId.get(ref.symbolId);
    if (!sym) continue;
    const owner = ownerOf(sym);
    if (!owner) continue;
    refs++;
    const modulePath = moduleOf(owner.path);
    const m = moduleMap.get(modulePath) ?? { modulePath, refCount: 0, resolvedCount: 0, externalCount: 0 };
    moduleMap.set(modulePath, m);
    m.refCount++;
    const target = resolve(ref, owner);
    if (!target) {
      m.externalCount++;
      continue;
    }
    m.resolvedCount++;
    resolvedCount++;
    const kind = ref.kind === 'embeds' ? embedsKind(owner, target) : TYPE_EDGE_KIND_OF[ref.kind];
    const key = `${owner.id}\0${target.id}\0${kind}`;
    const e = edgeMap.get(key);
    if (e) {
      e.refCount++;
      if (ref.line < e.line) e.line = ref.line;
    } else {
      edgeMap.set(key, { from: owner, to: target, kind, refCount: 1, line: ref.line });
    }
  }

  const symCmp = (a, b) =>
    cmp(a.path, b.path) || a.startLine - b.startLine || cmp(a.qualifiedName ?? a.name, b.qualifiedName ?? b.name) || a.id - b.id;
  const edges = [...edgeMap.values()]
    .sort((a, b) => symCmp(a.from, b.from) || TYPE_EDGE_KINDS.indexOf(a.kind) - TYPE_EDGE_KINDS.indexOf(b.kind) || symCmp(a.to, b.to))
    .map((e) => ({
      fromSymbolId: e.from.id,
      toSymbolId: e.to.id,
      kind: e.kind,
      refCount: e.refCount,
      fromPath: e.from.path,
      toPath: e.to.path,
      line: e.line,
    }));
  const modules = [...moduleMap.values()].sort((a, b) => cmp(a.modulePath, b.modulePath));
  return { edges, modules, stats: { refs, resolved: resolvedCount, external: refs - resolvedCount } };
}

function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/**
 * Reads the commit's symbols and type references (through raw_tree_entry)
 * and resolves them. Files under generated or vendored paths
 * (`isExcludedPath`) are neither sources nor targets.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, resolutions: Array<{fromPath: string, toPath: string, importedNames: string[]|null}>,
 *          isExcludedPath?: (path: string) => boolean}} opts
 */
export function loadTypeEdges(db, { commitSha, resolutions = [], isExcludedPath = () => false }) {
  const symbols = db
    .prepare(
      `SELECT s.id, t.path, b.language, s.kind, s.name, s.qualified_name, s.parent_id, s.start_line
       FROM raw_tree_entry t
       JOIN raw_blob b ON b.blob_sha = t.blob_sha
       JOIN raw_symbol s ON s.blob_sha = t.blob_sha
       WHERE t.commit_sha = ?
       ORDER BY t.path, s.id`,
    )
    .all(commitSha)
    .filter((r) => !isExcludedPath(r.path))
    .map((r) => ({
      id: r.id,
      path: r.path,
      language: r.language,
      kind: r.kind,
      name: r.name,
      qualifiedName: r.qualified_name,
      parentId: r.parent_id,
      startLine: r.start_line,
    }));
  const typeRefs = db
    .prepare(
      `SELECT r.id, t.path, b.language, r.symbol_id, r.kind, r.target_name, r.line
       FROM raw_tree_entry t
       JOIN raw_blob b ON b.blob_sha = t.blob_sha
       JOIN raw_type_ref r ON r.blob_sha = t.blob_sha
       WHERE t.commit_sha = ?
       ORDER BY t.path, r.line, r.id`,
    )
    .all(commitSha)
    .filter((r) => !isExcludedPath(r.path))
    .map((r) => ({
      id: r.id,
      path: r.path,
      language: r.language,
      symbolId: r.symbol_id,
      kind: r.kind,
      targetName: r.target_name,
      line: r.line,
    }));
  const included = resolutions.filter((r) => !isExcludedPath(r.fromPath) && !isExcludedPath(r.toPath));
  return resolveTypeEdges({ symbols, typeRefs, resolutions: included });
}
