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
//   new Worker('w.js')              dynamic    NULL   (DEADC-011: also SharedWorker,
//   new Worker(new URL('./w.js', import.meta.url))    navigator.serviceWorker.register,
//   new Worker(path.join(__dirname, 'w.js'))          and a const holding a new URL /
//                                                     path.join form; 'w.js' → './w.js')
// A specifier that is not a literal string (import(name), require(a + b),
// new Worker(url)) is not recorded: it cannot be resolved statically.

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

/** Named, non-comment arguments of a call / new expression. */
function argumentsOf(node) {
  const args = node.childForFieldName('arguments');
  return args ? args.namedChildren.filter((c) => c.type !== 'comment') : [];
}

/**
 * A worker script URL as a module specifier: a relative URL without a leading
 * `./` (`'w.js'`) is relative to the starting file, so it gets one. Absolute
 * paths (`/sw.js`), `../` paths and URLs with a scheme are kept as written.
 */
function workerSpecifier(text) {
  if (!text) return null;
  if (text.startsWith('.') || text.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(text)) return text;
  return `./${text}`;
}

/** True for `import.meta.url`. */
function isImportMetaUrl(node) {
  if (node?.type !== 'member_expression') return false;
  return node.childForFieldName('object')?.type === 'meta_property' && node.childForFieldName('property')?.text === 'url';
}

/** True for `path.join` / `path.resolve` (any object name) and bare `join` / `resolve`. */
function isPathJoin(fn) {
  if (fn?.type === 'identifier') return fn.text === 'join' || fn.text === 'resolve';
  if (fn?.type !== 'member_expression') return false;
  const prop = fn.childForFieldName('property')?.text;
  return prop === 'join' || prop === 'resolve';
}

/**
 * The script a worker argument names, or null when it is computed:
 *   'lit'                                  string or substitution-free template
 *   new URL(lit, import.meta.url)
 *   path.join(__dirname, lit, ...)         every part after __dirname literal
 *   NAME                                   a binding in `held` (one of the above)
 */
function workerScript(node, held) {
  if (!node) return null;
  if (node.type === 'string' || node.type === 'template_string') return workerSpecifier(literalText(node));
  if (node.type === 'identifier') return held.get(node.text) ?? null;
  if (node.type === 'new_expression') {
    const ctor = node.childForFieldName('constructor');
    if (ctor?.type !== 'identifier' || ctor.text !== 'URL') return null;
    const [href, base] = argumentsOf(node);
    if (!isImportMetaUrl(base)) return null;
    return workerSpecifier(literalText(href));
  }
  if (node.type === 'call_expression') {
    if (!isPathJoin(node.childForFieldName('function'))) return null;
    const [dir, ...parts] = argumentsOf(node);
    if (dir?.type !== 'identifier' || dir.text !== '__dirname' || parts.length === 0) return null;
    const texts = parts.map(literalText);
    if (texts.some((t) => !t)) return null;
    return workerSpecifier(texts.join('/').replace(/\/{2,}/g, '/'));
  }
  return null;
}

/** `new Worker(x)` / `new SharedWorker(x)` (also `wt.Worker`): a dynamic import of the script. */
function fromNewExpression(node, held) {
  const ctor = node.childForFieldName('constructor');
  const name = ctor?.type === 'identifier' ? ctor.text : ctor?.type === 'member_expression' ? ctor.childForFieldName('property')?.text : null;
  if (name !== 'Worker' && name !== 'SharedWorker') return null;
  const specifier = workerScript(argumentsOf(node)[0], held);
  if (specifier === null) return null;
  return { specifier, kind: 'dynamic', importedNames: null, line: node.startPosition.row + 1 };
}

/** True for `….serviceWorker.register`. */
function isServiceWorkerRegister(fn) {
  if (fn?.type !== 'member_expression' || fn.childForFieldName('property')?.text !== 'register') return false;
  const obj = fn.childForFieldName('object');
  if (obj?.type === 'identifier') return obj.text === 'serviceWorker';
  return obj?.type === 'member_expression' && obj.childForFieldName('property')?.text === 'serviceWorker';
}

/**
 * Bindings `const NAME = new URL(lit, import.meta.url)` (or a `path.join`
 * form) anywhere in the file, so `new Worker(NAME)` can be recorded. A name
 * bound more than once is dropped: which binding the worker sees is unknown.
 */
function heldWorkerScripts(root) {
  const held = new Map();
  const dropped = new Set();
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node.type === 'variable_declarator') {
      const name = node.childForFieldName('name');
      const value = node.childForFieldName('value');
      if (name?.type === 'identifier' && (value?.type === 'new_expression' || value?.type === 'call_expression')) {
        const specifier = workerScript(value, new Map());
        if (specifier !== null) {
          if (held.has(name.text)) dropped.add(name.text);
          else held.set(name.text, specifier);
        }
      }
    }
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  for (const name of dropped) held.delete(name);
  return held;
}

function fromCallExpression(node, held) {
  const fn = node.childForFieldName('function');
  if (!fn) return null;
  if (isServiceWorkerRegister(fn)) {
    const specifier = workerScript(argumentsOf(node)[0], held);
    return specifier === null ? null : { specifier, kind: 'dynamic', importedNames: null, line: node.startPosition.row + 1 };
  }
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
  const held = heldWorkerScripts(root);
  // Iterative walk: deep expression trees must not overflow the stack.
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    let row = null;
    if (node.type === 'import_statement') row = fromImportStatement(node);
    else if (node.type === 'export_statement') row = fromExportStatement(node);
    else if (node.type === 'call_expression') row = fromCallExpression(node, held);
    else if (node.type === 'new_expression') row = fromNewExpression(node, held);
    if (row) out.push(row);
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out;
}
