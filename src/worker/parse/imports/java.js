// Import extraction for Java (MODST-002, FR-034). Every Java import is
// recorded with raw_import.kind = 'static' (a compile-time import, as for
// JS/Python); `import static` is told apart by its specifier and names:
//
//   import a.b.C;               'a.b.C'    NULL
//   import a.b.C.Inner;         'a.b.C.Inner'  NULL (nested type, as written)
//   import a.b.*;               'a.b.*'    NULL (every type in package a.b)
//   import static a.b.C.m;      'a.b.C'    ["m"]  (the member's class; the member)
//   import static a.b.C.*;      'a.b.C'    NULL   (every static member of C)

/** Dotted text of a (scoped_)identifier, whitespace and comments dropped. */
const dotted = (node) => node.text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|\s+/g, '');

/**
 * Imports of a parsed Java tree, in document order.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, kind: string, importedNames: string[]|null, line: number}>}
 */
export function extractJavaImports(root) {
  const out = [];
  // Imports are top-level children of the program node only.
  for (const node of root.namedChildren) {
    if (node.type !== 'import_declaration') continue;
    const line = node.startPosition.row + 1;
    let isStatic = false;
    for (let i = 0; i < node.childCount; i++) {
      const c = node.child(i);
      if (c && !c.isNamed && c.type === 'static') isStatic = true;
    }
    const name = node.namedChildren.find((c) => c.type === 'scoped_identifier' || c.type === 'identifier');
    if (!name) continue;
    const isWildcard = node.namedChildren.some((c) => c.type === 'asterisk');
    const path = dotted(name);
    if (isStatic && !isWildcard) {
      const i = path.lastIndexOf('.');
      if (i === -1) continue;
      out.push({ specifier: path.slice(0, i), kind: 'static', importedNames: [path.slice(i + 1)], line });
    } else if (isStatic) {
      out.push({ specifier: path, kind: 'static', importedNames: null, line });
    } else {
      out.push({ specifier: isWildcard ? `${path}.*` : path, kind: 'static', importedNames: null, line });
    }
  }
  return out;
}
