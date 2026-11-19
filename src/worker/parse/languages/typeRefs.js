// Shared helpers for type references (raw_type_ref) in the Java, C#, Go and
// Rust extraction specs (CDIAG-004, epic 17 FR-109).
//
// A type reference is { kind, target, line }: kind extends | implements |
// embeds | field_type | return_type, target the type name as written (a
// qualified name keeps its qualifier: `app.io.Serializable`, `fmt::Display`,
// `pkg.Options`), line 1-based. One row per kind and target per symbol.

export const lineOfNode = (node) => node.startPosition.row + 1;

/** Last segment of a qualified name (`a.b.C`, `a::b::C`). */
export const lastSegment = (name) => name.split(/::|\./).pop();

/**
 * Every named type inside a type node, without repeats, as type references.
 *
 * @param {object} typeNode tree-sitter node (or null)
 * @param {string} kind     field_type | return_type
 * @param {object} lang
 * @param {Set<string>} lang.names     node types that are a whole type name (taken as written, not descended)
 * @param {(node) => {head: object|null, args: object[]}|null} lang.generic
 *        splits a generic node into its head name node and its argument nodes, or null when not generic
 * @param {Set<string>} lang.builtins  names (last segment) that are never repo types
 * @param {Set<string>} [typeParams]   type parameter names in scope (never references)
 */
export function namedTypeRefs(typeNode, kind, lang, typeParams = new Set()) {
  const out = [];
  if (!typeNode) return out;
  const seen = new Set();
  const add = (node) => {
    const target = node.text;
    if (seen.has(target) || typeParams.has(target) || lang.builtins.has(lastSegment(target))) return;
    seen.add(target);
    out.push({ kind, target, line: lineOfNode(node) });
  };
  const walk = (n) => {
    const g = lang.generic(n);
    if (g) {
      if (g.head) walk(g.head);
      for (const a of g.args) walk(a);
      return;
    }
    if (lang.names.has(n.type)) {
      add(n);
      return;
    }
    for (const c of n.namedChildren) walk(c);
  };
  walk(typeNode);
  return out;
}

/** The name of a heritage entry as written: a generic's head (`Comparable<Car>` → Comparable). */
export function heritageName(node, lang) {
  let n = node;
  for (let g = lang.generic(n); g && g.head; g = lang.generic(n)) n = g.head;
  return n.text;
}

/** A heritage reference (extends / implements / embeds) for an entry node. */
export function heritageRef(kind, node, lang) {
  return { kind, target: heritageName(node, lang), line: lineOfNode(node) };
}

/** Drops repeated (kind, target) pairs, keeping the first. */
export function uniqueRefs(refs) {
  const seen = new Set();
  return refs.filter((r) => {
    const key = `${r.kind}\0${r.target}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Names of type parameters declared on `node` and its ancestors.
 *
 * @param {object} node
 * @param {(n) => string[]} declared names declared directly on a node
 */
export function typeParamsInScope(node, declared) {
  const names = new Set();
  for (let n = node; n; n = n.parent) for (const name of declared(n)) names.add(name);
  return names;
}
