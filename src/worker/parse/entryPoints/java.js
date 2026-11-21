// Java program main (FLOW-001, FR-167): `public static void main(String[])`
// (also `String... args`, `String args[]`, `java.lang.String[]`, and with
// `final` on the parameter) in any class, interface, enum or record. Other
// mains (instance, private, non-void, other parameters, Java 21's
// instance main) are not entry points. The handler is the method symbol, so
// its calls are already call-graph edges.
import { descendantsOfType, mainEntry, symbolIndexForNode } from './common.js';

const METHOD = new Set(['method_declaration']);
const STRING_TYPES = new Set(['String', 'java.lang.String']);

function modifierWords(method) {
  const mods = method.namedChildren.find((c) => c.type === 'modifiers');
  return new Set(mods ? mods.children.filter((c) => c.type !== 'marker_annotation' && c.type !== 'annotation').map((c) => c.text) : []);
}

/** True when the single parameter is a String array or String varargs. */
function takesStringArray(method) {
  const params = method.childForFieldName('parameters');
  const list = params ? params.namedChildren.filter((c) => c.type !== 'comment') : [];
  if (list.length !== 1) return false;
  const [p] = list;
  if (p.type === 'spread_parameter') {
    const type = p.namedChildren.find((c) => c.type === 'type_identifier' || c.type === 'scoped_type_identifier');
    return Boolean(type) && STRING_TYPES.has(type.text);
  }
  if (p.type !== 'formal_parameter') return false;
  const type = p.childForFieldName('type');
  if (!type) return false;
  if (type.type === 'array_type') {
    const element = type.childForFieldName('element');
    return Boolean(element) && STRING_TYPES.has(element.text) && type.childForFieldName('dimensions')?.text.replace(/\s/g, '') === '[]';
  }
  // `String args[]`: the dimensions sit on the declarator.
  return STRING_TYPES.has(type.text) && p.namedChildren.some((c) => c.type === 'dimensions' && c.text.replace(/\s/g, '') === '[]');
}

/** @param {{ root: object, symbols: Array<object> }} args */
export function detectJavaMain({ root, symbols }) {
  const out = [];
  for (const method of descendantsOfType(root, METHOD)) {
    if (method.childForFieldName('name')?.text !== 'main') continue;
    if (method.childForFieldName('type')?.type !== 'void_type') continue;
    const mods = modifierWords(method);
    if (!mods.has('public') || !mods.has('static')) continue;
    if (!takesStringArray(method)) continue;
    const index = symbolIndexForNode(symbols, method, 'method', 'main');
    const name = index === null ? 'main' : symbols[index].qualifiedName;
    out.push(mainEntry({ rule: 'java_main', label: name, handlerSymbolIndex: index, handlerText: name, line: method.startPosition.row + 1 }));
  }
  return out;
}
