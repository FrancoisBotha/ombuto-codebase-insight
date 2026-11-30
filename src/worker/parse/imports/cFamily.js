// #include extraction for C and C++ (CCPP-004, FR-259). One row per
// `#include` directive, wherever it sits (preprocessor conditionals, function
// bodies, namespaces, extern "C" blocks), with imported_names NULL (an include
// pulls in the whole file):
//
//   #include "shop/cart.h"     'shop/cart.h'   kind include
//   #include <stdio.h>         'stdio.h'       kind include_system
//   #include CONFIG_HEADER     not recorded (computed through a macro)
//
// Resolution against the include roots is src/worker/transform/imports/cFamily.js.

/** { specifier, kind } of a preproc_include's path node, or null. */
function includeOf(pathNode) {
  if (!pathNode) return null;
  if (pathNode.type === 'string_literal') {
    const content = pathNode.namedChildren.find((c) => c.type === 'string_content');
    const specifier = content ? content.text.trim() : '';
    return specifier ? { specifier, kind: 'include' } : null;
  }
  if (pathNode.type === 'system_lib_string') {
    const text = pathNode.text;
    const specifier = text.length >= 2 ? text.slice(1, -1).trim() : '';
    return specifier ? { specifier, kind: 'include_system' } : null;
  }
  return null;
}

/**
 * Includes of a parsed C or C++ tree, in document order.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, kind: string, importedNames: null, line: number}>}
 */
export function extractCFamilyImports(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.type === 'preproc_include') {
      const inc = includeOf(node.childForFieldName('path'));
      if (inc) out.push({ ...inc, importedNames: null, line: node.startPosition.row + 1 });
      continue;
    }
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}
