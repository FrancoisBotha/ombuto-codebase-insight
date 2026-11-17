// Small tree-sitter node helpers shared by the language specs (FNCPX-002).
// Pure functions over web-tree-sitter nodes; no grammar knowledge beyond the
// field and type names the caller passes in.

/**
 * True when `node` is the child of `parentType` held in field `field`
 * (e.g. the `alternative` branch of an if statement, which is how Java, C#
 * and Go represent `else` / `else if`).
 */
export function isFieldChildOf(node, parentType, field) {
  const p = node.parent;
  if (!p || p.type !== parentType) return false;
  const held = p.childForFieldName(field);
  return Boolean(held) && held.id === node.id;
}

/** The previous named sibling, skipping nodes whose type is in `skipTypes`. */
export function previousNamedSiblingSkipping(node, skipTypes) {
  let prev = node.previousNamedSibling;
  while (prev && skipTypes.has(prev.type)) prev = prev.previousNamedSibling;
  return prev;
}

/** True when `node` has a direct (named or anonymous) child whose type is `type`. */
export function hasChildOfType(node, type) {
  const count = node.childCount;
  for (let i = 0; i < count; i++) if (node.child(i)?.type === type) return true;
  return false;
}

/** The first direct child whose type is in `types`, or null. */
export function childOfType(node, types) {
  const count = node.childCount;
  for (let i = 0; i < count; i++) {
    const c = node.child(i);
    if (c && types.has(c.type)) return c;
  }
  return null;
}

/** The `operator` field's node type (tree-sitter exposes operators as anonymous nodes named after their text). */
export function operatorOf(node) {
  return node.childForFieldName('operator')?.type ?? null;
}

/** Number of children of `node` held in field `field`. */
export function countFieldChildren(node, field) {
  let n = 0;
  const count = node.childCount;
  for (let i = 0; i < count; i++) if (node.fieldNameForChild(i) === field) n++;
  return n;
}
