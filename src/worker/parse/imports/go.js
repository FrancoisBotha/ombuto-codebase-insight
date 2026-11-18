// Import extraction for Go (MODST-002, FR-034). One row per import spec,
// single or grouped, with raw_import.kind = 'static' and imported_names NULL
// (a Go import always takes the whole package). The specifier is the import
// path; the local name (alias, `.`, `_`) is not recorded:
//
//   import "fmt"                    'fmt'
//   import ( f "example.com/m/foo"  'example.com/m/foo'
//            . "example.com/m/bar"  'example.com/m/bar'
//            _ "example.com/m/baz"  'example.com/m/baz' )

/** The import path of an import_spec's path node, or null. */
function pathText(node) {
  if (!node) return null;
  if (node.type === 'interpreted_string_literal') {
    const content = node.namedChildren.find((c) => c.type === 'interpreted_string_literal_content');
    return content ? content.text : null;
  }
  if (node.type === 'raw_string_literal') {
    const text = node.text;
    return text.length >= 2 ? text.slice(1, -1) : null;
  }
  return null;
}

/**
 * Imports of a parsed Go tree, in document order.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, kind: string, importedNames: string[]|null, line: number}>}
 */
export function extractGoImports(root) {
  const out = [];
  for (const decl of root.namedChildren) {
    if (decl.type !== 'import_declaration') continue;
    const specs = [];
    for (const c of decl.namedChildren) {
      if (c.type === 'import_spec') specs.push(c);
      else if (c.type === 'import_spec_list') specs.push(...c.namedChildren.filter((s) => s.type === 'import_spec'));
    }
    for (const spec of specs) {
      const specifier = pathText(spec.childForFieldName('path'));
      if (specifier) out.push({ specifier, kind: 'static', importedNames: null, line: spec.startPosition.row + 1 });
    }
  }
  return out;
}
