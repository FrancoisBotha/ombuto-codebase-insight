// Import extraction for Rust (MODST-002, FR-034). raw_import.kind is
//   'use'           one row per leaf of a use tree, the full path joined by '::'
//   'mod'           a `mod foo;` declaration (no body): the module's path
//                   relative to the file's own module ('foo')
//   'extern_crate'  `extern crate foo;` ('foo'); the alias is not recorded
// imported_names is always NULL. Use trees are flattened:
//
//   use crate::a::{self, b::C as D, e::*, f::{g, h}};
//     → 'crate::a', 'crate::a::b::C', 'crate::a::e::*', 'crate::a::f::g', 'crate::a::f::h'
//
// Inside an inline module (`mod tests { ... }`) paths are rewritten so they
// read from the file's own module, which is all the resolver knows about:
// in `mod inline { use super::r; use self::t; mod nested; }` the rows are
// 'self::r', 'self::inline::t' and 'inline::nested'; `mod tests { use super::*; }`
// becomes 'self::*' (the file itself). `crate::` and plain paths are kept.

const strip = (text) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|\s+/g, '');

/** Flattens a use-tree node into full paths; `prefix` is '' or ends with '::'. */
function flatten(node, prefix, out) {
  switch (node.type) {
    case 'self':
      out.push(prefix ? prefix.slice(0, -2) : 'self');
      return;
    case 'identifier':
    case 'crate':
    case 'super':
    case 'scoped_identifier':
      out.push(prefix + strip(node.text));
      return;
    case 'use_as_clause': {
      const path = node.childForFieldName('path');
      if (path) flatten(path, prefix, out);
      return;
    }
    case 'use_wildcard': {
      const path = node.namedChildren[0];
      out.push(path ? `${prefix}${strip(path.text)}::*` : `${prefix}*`);
      return;
    }
    case 'scoped_use_list': {
      const path = node.childForFieldName('path');
      const list = node.childForFieldName('list');
      // `use ::{a, b}` has no path node but a leading '::'.
      const head = path ? `${strip(path.text)}::` : node.text.trimStart().startsWith('::') ? '::' : '';
      if (list) flatten(list, prefix + head, out);
      return;
    }
    case 'use_list':
      for (const c of node.namedChildren) flatten(c, prefix, out);
      return;
    default:
  }
}

/** Rewrites a path written inside inline modules `inline` to read from the file's module. */
function fromFileModule(path, inline) {
  if (inline.length === 0) return path;
  const segs = path.split('::');
  if (segs[0] === 'self') return ['self', ...inline, ...segs.slice(1)].join('::');
  if (segs[0] !== 'super') return path;
  let ups = 0;
  while (segs[ups] === 'super') ups++;
  const rest = segs.slice(ups);
  if (ups <= inline.length) return ['self', ...inline.slice(0, inline.length - ups), ...rest].join('::');
  return [...Array(ups - inline.length).fill('super'), ...rest].join('::');
}

/**
 * Imports of a parsed Rust tree, in document order.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, kind: string, importedNames: string[]|null, line: number}>}
 */
export function extractRustImports(root) {
  const out = [];
  const stack = [{ node: root, inline: [] }];
  while (stack.length > 0) {
    const { node, inline } = stack.pop();
    const line = node.startPosition.row + 1;
    if (node.type === 'use_declaration') {
      const arg = node.childForFieldName('argument');
      const paths = [];
      if (arg) flatten(arg, '', paths);
      for (const p of paths) out.push({ specifier: fromFileModule(p, inline), kind: 'use', importedNames: null, line });
      continue;
    }
    if (node.type === 'extern_crate_declaration') {
      const name = node.childForFieldName('name');
      if (name) out.push({ specifier: name.text, kind: 'extern_crate', importedNames: null, line });
      continue;
    }
    let childInline = inline;
    if (node.type === 'mod_item') {
      const name = node.childForFieldName('name')?.text;
      const body = node.childForFieldName('body');
      if (!name) continue;
      if (!body) {
        out.push({ specifier: [...inline, name].join('::'), kind: 'mod', importedNames: null, line });
        continue;
      }
      childInline = [...inline, name];
    }
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push({ node: children[i], inline: childInline });
  }
  return out;
}
