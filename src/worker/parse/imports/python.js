// Import extraction for Python (MODST-001, FR-034). Every Python import is
// recorded with raw_import.kind = 'static' (Schema.ddl has no other Python kind).
//
//   import a.b as c, d          one row per module: 'a.b', 'd'; names NULL
//   from x.y import z, w as v   'x.y'    ["z", "w"]   (imported names, not aliases)
//   from . import s             '.'      ["s"]
//   from ..p.q import r         '..p.q'  ["r"]
//   from m import *             'm'      NULL (whole module)
// Imports anywhere in the file count, including inside functions.

/** The imported name of a dotted_name / aliased_import child. */
function nameOf(node) {
  if (node.type === 'aliased_import') return node.childForFieldName('name')?.text ?? null;
  if (node.type === 'dotted_name') return node.text;
  return null;
}

/** Field children of `node` named `field`, in order. */
function fieldChildren(node, field) {
  const out = [];
  const count = node.childCount;
  for (let i = 0; i < count; i++) {
    if (node.fieldNameForChild(i) === field) {
      const c = node.child(i);
      if (c) out.push(c);
    }
  }
  return out;
}

/**
 * Imports of a parsed Python tree, in document order.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, kind: string, importedNames: string[]|null, line: number}>}
 */
export function extractPythonImports(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    const line = node.startPosition.row + 1;
    if (node.type === 'import_statement') {
      for (const n of fieldChildren(node, 'name')) {
        const specifier = nameOf(n);
        if (specifier) out.push({ specifier, kind: 'static', importedNames: null, line });
      }
      continue;
    }
    if (node.type === 'import_from_statement') {
      const moduleName = node.childForFieldName('module_name');
      if (moduleName) {
        // relative_import text is the dots plus the optional dotted name ('..p.q').
        const specifier = moduleName.text.replace(/\s+/g, '');
        const isWildcard = node.namedChildren.some((c) => c.type === 'wildcard_import');
        const names = isWildcard ? [] : fieldChildren(node, 'name').map(nameOf).filter(Boolean);
        out.push({ specifier, kind: 'static', importedNames: names.length > 0 ? names : null, line });
      }
      continue;
    }
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}
