// Import extraction for C# (MODST-002, FR-034). Every using directive is
// recorded with raw_import.kind = 'using' and imported_names NULL; the
// specifier is the namespace or type name with generic arguments dropped:
//
//   using A.B;                  'A.B'
//   global using A.B;           'A.B'
//   using static A.B.C;         'A.B.C'          (a type: the resolver tries
//   using X = A.B.C;            'A.B.C'           namespace first, then type)
//   using L = A.List<int>;      'A.List'
// Using directives inside namespace blocks count; using *statements*
// (`using (var x = ...)`, `using var x = ...`) are not imports.

/** Dotted name of a name node, without generic type arguments. */
function nameText(node) {
  switch (node.type) {
    case 'identifier':
      return node.text;
    case 'generic_name':
      return node.namedChildren.find((c) => c.type === 'identifier')?.text ?? null;
    case 'qualified_name': {
      const q = node.childForFieldName('qualifier');
      const n = node.childForFieldName('name');
      const left = q ? nameText(q) : null;
      const right = n ? nameText(n) : null;
      return left && right ? `${left}.${right}` : null;
    }
    case 'alias_qualified_name': {
      // global::A.B → A.B
      const n = node.childForFieldName('name');
      return n ? nameText(n) : null;
    }
    default:
      return null;
  }
}

/**
 * Imports of a parsed C# tree, in document order.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, kind: string, importedNames: string[]|null, line: number}>}
 */
export function extractCSharpImports(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.type === 'using_directive') {
      const alias = node.childForFieldName('name');
      const target = node.namedChildren.find((c) => !(alias && c.id === alias.id) && nameText(c) !== null);
      const specifier = target ? nameText(target) : null;
      if (specifier) out.push({ specifier, kind: 'using', importedNames: null, line: node.startPosition.row + 1 });
      continue;
    }
    // Using directives sit in the compilation unit and namespace bodies only.
    if (!['compilation_unit', 'namespace_declaration', 'file_scoped_namespace_declaration', 'declaration_list'].includes(node.type)) continue;
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}
