// Shared helpers for the per-framework route rules (CALLG-004, FR-130).
// The JS-specific helpers work on a TS / JS / TSX tree-sitter tree; the
// symbol and path helpers serve every language (CALLG-005). Rules return routes as
//   { framework, method, path, handlerSymbolIndex, handlerText, line }
// (see src/worker/parse/routes/index.js and raw_route in Schema.ddl).

/** Longest handler_text kept; longer handler source (big inline functions) is cut and ends in `…`. */
export const MAX_HANDLER_TEXT_LENGTH = 300;

/** Route registration methods shared by Express and Fastify (lower case as called); `all` is stored as ALL. */
export const HTTP_METHODS = new Set(['get', 'post', 'put', 'delete', 'patch', 'options', 'head', 'all']);

/** Symbol kinds a handler can resolve to. */
const HANDLER_KINDS = new Set(['function', 'method']);

const FUNCTION_NODE_TYPES = new Set(['arrow_function', 'function_expression', 'function', 'generator_function']);

/** True for an inline function node (arrow function or function expression). */
export function isFunctionNode(node) {
  return Boolean(node) && FUNCTION_NODE_TYPES.has(node.type);
}

/**
 * Joins route path parts into one path with a single leading slash, no doubled
 * slashes and no trailing slash (`'/api/', '/users'` → `/api/users`; nothing → `/`).
 *
 * @param {...string} parts
 * @returns {string}
 */
export function joinRoutePaths(...parts) {
  const segments = [];
  for (const part of parts) {
    for (const s of String(part ?? '').split('/')) if (s !== '') segments.push(s);
  }
  return `/${segments.join('/')}`;
}

/** Named children without comments. */
export function namedChildren(node) {
  return node ? node.namedChildren.filter((c) => c.type !== 'comment') : [];
}

/** The call's arguments (comments dropped). */
export function callArguments(call) {
  return namedChildren(call.childForFieldName('arguments'));
}

/**
 * A call through a member expression (`app.get(...)`) as { object, property, args },
 * or null for any other call.
 */
export function memberCall(node) {
  if (!node || node.type !== 'call_expression') return null;
  const fn = node.childForFieldName('function');
  if (!fn || fn.type !== 'member_expression') return null;
  const object = fn.childForFieldName('object');
  const property = fn.childForFieldName('property');
  if (!object || !property) return null;
  return { object, property, args: callArguments(node) };
}

/** Text of a string literal or a template string without substitutions; null for anything else. */
export function stringValue(node) {
  if (!node) return null;
  if (node.type === 'string') return node.text.slice(1, -1);
  if (node.type === 'template_string') {
    if (node.namedChildren.some((c) => c.type === 'template_substitution')) return null;
    return node.text.slice(1, -1);
  }
  return null;
}

/** A string literal as [s], an array of string literals as its strings; null for anything else. */
export function stringList(node) {
  const one = stringValue(node);
  if (one !== null) return [one];
  if (node?.type !== 'array') return null;
  const items = namedChildren(node).map(stringValue);
  return items.length > 0 && items.every((s) => s !== null) ? items : null;
}

/**
 * An object literal's properties as a Map of key → value node. Shorthand
 * properties (`{ handler }`) map to the identifier, methods (`handler() {}`)
 * to the method node.
 */
export function objectProperties(node) {
  const props = new Map();
  if (node?.type !== 'object') return props;
  for (const child of namedChildren(node)) {
    if (child.type === 'pair') {
      const key = child.childForFieldName('key');
      const value = child.childForFieldName('value');
      if (!key || !value) continue;
      props.set(stringValue(key) ?? key.text, value);
    } else if (child.type === 'shorthand_property_identifier') {
      props.set(child.text, child);
    } else if (child.type === 'method_definition') {
      const name = child.childForFieldName('name');
      if (name) props.set(name.text, child);
    }
  }
  return props;
}

/** Handler source text as written, capped at MAX_HANDLER_TEXT_LENGTH. */
export function handlerSourceText(text) {
  return text.length > MAX_HANDLER_TEXT_LENGTH ? `${text.slice(0, MAX_HANDLER_TEXT_LENGTH - 1)}…` : text;
}

/** Name of the class around `node`, or null. */
function enclosingClassName(node) {
  for (let n = node.parent; n; n = n.parent) {
    if (n.type === 'class_declaration' || n.type === 'abstract_class_declaration' || n.type === 'class') {
      return n.childForFieldName('name')?.text ?? null;
    }
  }
  return null;
}

/** Index of the single function / method symbol matching `pred`, preferring module-level ones; null when none or ambiguous. */
export function findHandlerSymbol(symbols, pred) {
  const hits = [];
  symbols.forEach((s, i) => {
    if (HANDLER_KINDS.has(s.kind) && pred(s)) hits.push(i);
  });
  if (hits.length === 1) return hits[0];
  const top = hits.filter((i) => symbols[i].parentIndex === null);
  return top.length === 1 ? top[0] : null;
}

/** Index of method `methodName` of class `className` in `symbols`, or null. */
export function methodSymbolIndex(symbols, className, methodName) {
  return findHandlerSymbol(symbols, (s) => {
    if (s.kind !== 'method' || s.name !== methodName || s.parentIndex === null) return false;
    return symbols[s.parentIndex].name === className;
  });
}

/**
 * The handler's symbol and source text. The symbol is set when the handler is
 * a named function or method declared in this file:
 *   - `name` → the function `name` (a declaration or a `const name = () => …`);
 *   - `Owner.method` → the method `method` of class / object `Owner`;
 *   - `this.method` → the method `method` of the enclosing class;
 *   - a named function expression that the symbol extractor recorded.
 * Anything else (an inline arrow, a wrapped call, a name imported from
 * another file) has no symbol; the text then holds the source as written.
 *
 * @param {object} node handler expression
 * @param {Array<object>} symbols the blob's symbols (extractFromTree output)
 * @returns {{ handlerSymbolIndex: number|null, handlerText: string }}
 */
export function resolveHandler(node, symbols) {
  const handlerText = handlerSourceText(node.text);
  let index = null;
  if (node.type === 'identifier' || node.type === 'shorthand_property_identifier') {
    index = findHandlerSymbol(symbols, (s) => s.name === node.text && s.qualifiedName === node.text);
    if (index === null) index = findHandlerSymbol(symbols, (s) => s.name === node.text && s.kind === 'function');
  } else if (node.type === 'member_expression') {
    const object = node.childForFieldName('object');
    const property = node.childForFieldName('property');
    const owner = object?.type === 'this' ? enclosingClassName(node) : object?.type === 'identifier' ? object.text : null;
    if (owner && property) index = findHandlerSymbol(symbols, (s) => s.qualifiedName === `${owner}.${property.text}`);
  } else if (isFunctionNode(node)) {
    const name = node.childForFieldName('name');
    const line = node.startPosition.row + 1;
    if (name) index = findHandlerSymbol(symbols, (s) => s.name === name.text && s.startLine === line);
  }
  return { handlerSymbolIndex: index, handlerText };
}

/** Pre-order walk over named nodes; `visit` returning false skips the node's children. */
export function walk(node, visit) {
  const stack = [node];
  while (stack.length > 0) {
    const n = stack.pop();
    if (visit(n) === false) continue;
    const children = n.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
}

/** Index of the function / method symbol named `name` declared on line `line`, or null. */
export function symbolAt(symbols, name, line) {
  return findHandlerSymbol(symbols, (s) => s.name === name && s.startLine === line);
}

/** Line (1-based) of a node. */
export function lineOf(node) {
  return node.startPosition.row + 1;
}
