// Import extraction for JavaScript, JSX, TypeScript and TSX (MODST-001,
// FR-034). One extractor serves all four grammars: tree-sitter-typescript and
// tree-sitter-tsx share tree-sitter-javascript's import/export node shapes.
//
// Rows (raw_import.kind values from Schema.ddl):
//   import x, { a as b } from 's'   static     ["default", "a"]   (imported names, not local aliases)
//   import * as ns from 's'         static     NULL (whole module)
//   import 's'                      static     NULL
//   export { a } from 's'           static     ["a"]   (export-from)
//   export * from 's'               static     NULL
//   export * as ns from 's'         static     NULL
//   import type { A } from 's'      type_only  ["A"]   (also `export type { A } from`)
//   import('s')                     dynamic    NULL   (string or substitution-free template only)
//   require('s')                    require    NULL
//   import x = require('s')         require    NULL   (TypeScript)
// A specifier that is not a literal string (import(name), require(a + b)) is
// not recorded: it cannot be resolved statically.

/** The literal text of a string / template_string node, or null when it is computed. */
function literalText(node) {
  if (!node) return null;
  if (node.type === 'string') {
    const text = node.text;
    return text.length >= 2 ? text.slice(1, -1) : null;
  }
  if (node.type === 'template_string') {
    if (node.namedChildren.some((c) => c.type === 'template_substitution')) return null;
    const text = node.text;
    return text.length >= 2 ? text.slice(1, -1) : null;
  }
  return null;
}

/** True when `node` has an anonymous `type` keyword child (import type / export type / { type A }). */
function hasTypeKeyword(node) {
  const count = node.childCount;
  for (let i = 0; i < count; i++) {
    const c = node.child(i);
    if (c && !c.isNamed && c.type === 'type') return true;
  }
  return false;
}

/**
 * Imported names of an import_clause, or null when the whole module is taken
 * (a namespace import is present).
 */
function clauseNames(clause) {
  const names = [];
  for (const c of clause.namedChildren) {
    if (c.type === 'identifier') names.push('default');
    else if (c.type === 'namespace_import') return null;
    else if (c.type === 'named_imports') {
      for (const spec of c.namedChildren) {
        if (spec.type !== 'import_specifier') continue;
        const name = spec.childForFieldName('name');
        if (name) names.push(name.text);
      }
    }
  }
  return names.length > 0 ? names : null;
}

/** Names of an export_clause (`export { a as b } from`): the source module's names. */
function exportClauseNames(clause) {
  const names = [];
  for (const spec of clause.namedChildren) {
    if (spec.type !== 'export_specifier') continue;
    const name = spec.childForFieldName('name');
    if (name) names.push(name.text);
  }
  return names.length > 0 ? names : null;
}

function fromImportStatement(node) {
  const line = node.startPosition.row + 1;
  const requireClause = node.namedChildren.find((c) => c.type === 'import_require_clause');
  if (requireClause) {
    const specifier = literalText(requireClause.childForFieldName('source'));
    return specifier === null ? null : { specifier, kind: 'require', importedNames: null, line };
  }
  const specifier = literalText(node.childForFieldName('source'));
  if (specifier === null) return null;
  const clause = node.namedChildren.find((c) => c.type === 'import_clause');
  return {
    specifier,
    kind: hasTypeKeyword(node) ? 'type_only' : 'static',
    importedNames: clause ? clauseNames(clause) : null,
    line,
  };
}

function fromExportStatement(node) {
  const specifier = literalText(node.childForFieldName('source'));
  if (specifier === null) return null;
  const clause = node.namedChildren.find((c) => c.type === 'export_clause');
  return {
    specifier,
    kind: hasTypeKeyword(node) ? 'type_only' : 'static',
    importedNames: clause ? exportClauseNames(clause) : null,
    line: node.startPosition.row + 1,
  };
}

function fromCallExpression(node) {
  const fn = node.childForFieldName('function');
  if (!fn) return null;
  let kind = null;
  if (fn.type === 'import') kind = 'dynamic';
  else if (fn.type === 'identifier' && fn.text === 'require') kind = 'require';
  if (!kind) return null;
  const args = node.childForFieldName('arguments');
  const first = args?.namedChildren.filter((c) => c.type !== 'comment')[0];
  const specifier = literalText(first);
  if (specifier === null) return null;
  return { specifier, kind, importedNames: null, line: node.startPosition.row + 1 };
}

/**
 * Imports of a parsed JS / JSX / TS / TSX tree, in document order.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, kind: string, importedNames: string[]|null, line: number}>}
 */
export function extractJavaScriptImports(root) {
  const out = [];
  // Iterative walk: deep expression trees must not overflow the stack.
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    let row = null;
    if (node.type === 'import_statement') row = fromImportStatement(node);
    else if (node.type === 'export_statement') row = fromExportStatement(node);
    else if (node.type === 'call_expression') row = fromCallExpression(node);
    if (row) out.push(row);
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}
