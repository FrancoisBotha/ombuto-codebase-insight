// Shared helpers for the Go route rules (FLOW-009, FR-171): net/http
// (nethttp.js) and gin (gin.js), on a tree-sitter-go tree.
import { findHandlerSymbol, handlerSourceText, namedChildren, walk } from './common.js';

/** Value of a Go string literal (interpreted or raw); null for anything else. */
export function goString(node) {
  if (node?.type === 'interpreted_string_literal') {
    if (node.namedChildren.some((c) => c.type === 'escape_sequence')) return null;
    return node.namedChildren
      .filter((c) => c.type === 'interpreted_string_literal_content')
      .map((c) => c.text)
      .join('');
  }
  if (node?.type === 'raw_string_literal') return node.text.slice(1, -1);
  return null;
}

/** A call through a selector (`mux.HandleFunc(...)`) as { operand, name, nameNode, args }, or null. */
export function selectorCall(node) {
  if (node?.type !== 'call_expression') return null;
  const fn = node.childForFieldName('function');
  if (fn?.type !== 'selector_expression') return null;
  const operand = fn.childForFieldName('operand');
  const field = fn.childForFieldName('field');
  if (!operand || !field) return null;
  return { operand, name: field.text, nameNode: field, args: namedChildren(node.childForFieldName('arguments')) };
}

/**
 * The handler's symbol and source text: `name` → the function `name`;
 * `x.Method` → the one method `Method` declared in the file (the receiver's
 * type is not known), else a function `Method` (a package-qualified name
 * declared here); anything else (a func literal, a wrapped handler) has no
 * symbol.
 *
 * @returns {{ handlerSymbolIndex: number|null, handlerText: string }}
 */
export function resolveGoHandler(node, symbols) {
  const handlerText = handlerSourceText(node.text);
  let index = null;
  if (node.type === 'identifier') {
    index = findHandlerSymbol(symbols, (s) => s.kind === 'function' && s.name === node.text);
  } else if (node.type === 'selector_expression') {
    const field = node.childForFieldName('field')?.text;
    if (field) {
      index = findHandlerSymbol(symbols, (s) => s.kind === 'method' && s.name === field);
      if (index === null) index = findHandlerSymbol(symbols, (s) => s.kind === 'function' && s.name === field);
    }
  }
  return { handlerSymbolIndex: index, handlerText };
}

/**
 * Assignments `name := value` / `name = value` / `var name = value` in the
 * tree, as [{ name, value }] (single-name forms only).
 */
export function goAssignments(root) {
  const out = [];
  walk(root, (node) => {
    if (node.type === 'short_var_declaration' || node.type === 'assignment_statement') {
      const left = namedChildren(node.childForFieldName('left'));
      const right = namedChildren(node.childForFieldName('right'));
      if (left.length === 1 && right.length === 1 && left[0].type === 'identifier') out.push({ name: left[0].text, value: right[0] });
    } else if (node.type === 'var_spec') {
      const names = namedChildren(node).filter((c) => c.type === 'identifier');
      const values = namedChildren(node.childForFieldName('value'));
      if (names.length === 1 && values.length === 1) out.push({ name: names[0].text, value: values[0] });
    }
    return true;
  });
  return out;
}
