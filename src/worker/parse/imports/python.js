// Import extraction for Python (MODST-001, FR-034). Import statements are
// recorded with raw_import.kind = 'static':
//
//   import a.b as c, d          one row per module: 'a.b', 'd'; names NULL
//   from x.y import z, w as v   'x.y'    ["z", "w"]   (imported names, not aliases)
//   from . import s             '.'      ["s"]
//   from ..p.q import r         '..p.q'  ["r"]
//   from m import *             'm'      NULL (whole module)
// Imports anywhere in the file count, including inside functions.
//
// Dynamic module loads with a plain string literal are kind 'dynamic', names
// NULL, specifier the literal (DEADC-010):
//
//   importlib.import_module("a.b")          'a.b'  (also through `import importlib as il`)
//   import_module("a.b")                    'a.b'  only after `from importlib import import_module [as x]`
//   __import__("a.b")                       'a.b'
//   import_module(".x", package=__name__)   '.x'   relative only with package __name__ or
//                                                  __package__ (keyword or 2nd positional)
// Non-literal, f-string, bytes and concatenated arguments are not recorded.

/** A module name as written to import_module: optional leading dots, then dotted identifiers. */
const MODULE_NAME = /^\.*[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;
const PACKAGE_NAMES = new Set(['__name__', '__package__']);

/** The imported name of a dotted_name / aliased_import child. */
function nameOf(node) {
  if (node.type === 'aliased_import') return node.childForFieldName('name')?.text ?? null;
  if (node.type === 'dotted_name') return node.text;
  return null;
}

/** The local name an import binds for a dotted_name / aliased_import child. */
function localOf(node) {
  if (node.type === 'aliased_import') return node.childForFieldName('alias')?.text ?? null;
  if (node.type === 'dotted_name') return node.text;
  return null;
}

/** Field children of `node` named `field`, in order. */
function fieldChildren(node, field) {
  const out = [];
  const count = node.childCount;
  for (let i = 0; i < count; i++) {
    if (node.fieldNameForChild(i) === field) {
      const c = node.child(i);
      if (c) out.push(c);
    }
  }
  return out;
}

/** The value of a plain (non-f, non-bytes) string literal without escapes or interpolation, or null. */
function literalOf(node) {
  if (node?.type !== 'string') return null;
  const m = /^([A-Za-z]*)('''|"""|'|")([\s\S]*)\2$/.exec(node.text);
  if (!m || /[fFbB]/.test(m[1]) || m[3].includes('\\')) return null;
  return m[3];
}

/**
 * The specifier of a literal dynamic load, or null. `call` is a call node whose
 * callee is already known to be import_module or __import__.
 */
function dynamicSpecifier(call, isImportModule) {
  const args = call.childForFieldName('arguments');
  if (args?.type !== 'argument_list') return null;
  const positional = args.namedChildren.filter((c) => c.type !== 'keyword_argument' && c.type !== 'comment');
  const spec = literalOf(positional[0]);
  if (spec === null || !MODULE_NAME.test(spec)) return null;
  if (!spec.startsWith('.')) return spec;
  if (!isImportModule) return null;
  const kw = args.namedChildren.find((c) => c.type === 'keyword_argument' && c.childForFieldName('name')?.text === 'package');
  const pkg = kw ? kw.childForFieldName('value') : positional[1];
  return pkg?.type === 'identifier' && PACKAGE_NAMES.has(pkg.text) ? spec : null;
}

/**
 * Imports of a parsed Python tree, in document order.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, kind: string, importedNames: string[]|null, line: number}>}
 */
export function extractPythonImports(root) {
  const rows = []; // { pos, row }
  const calls = [];
  const importlibNames = new Set(['importlib']); // locals bound to the importlib module
  const importModuleNames = new Set(); // locals bound to importlib.import_module
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    const line = node.startPosition.row + 1;
    const pos = node.startIndex;
    if (node.type === 'import_statement') {
      for (const n of fieldChildren(node, 'name')) {
        const specifier = nameOf(n);
        if (specifier) rows.push({ pos, row: { specifier, kind: 'static', importedNames: null, line } });
        if (specifier === 'importlib' && n.type === 'aliased_import') importlibNames.add(localOf(n));
      }
      continue;
    }
    if (node.type === 'import_from_statement') {
      const moduleName = node.childForFieldName('module_name');
      if (moduleName) {
        // relative_import text is the dots plus the optional dotted name ('..p.q').
        const specifier = moduleName.text.replace(/\s+/g, '');
        const isWildcard = node.namedChildren.some((c) => c.type === 'wildcard_import');
        const nameNodes = isWildcard ? [] : fieldChildren(node, 'name');
        const names = nameNodes.map(nameOf).filter(Boolean);
        rows.push({ pos, row: { specifier, kind: 'static', importedNames: names.length > 0 ? names : null, line } });
        if (specifier === 'importlib') {
          for (const n of nameNodes) if (nameOf(n) === 'import_module') importModuleNames.add(localOf(n));
        }
      }
      continue;
    }
    if (node.type === 'call') calls.push(node);
    const children = node.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }

  for (const call of calls) {
    const fn = call.childForFieldName('function');
    let isImportModule = false;
    if (fn?.type === 'attribute') {
      const obj = fn.childForFieldName('object');
      isImportModule = fn.childForFieldName('attribute')?.text === 'import_module' && obj?.type === 'identifier' && importlibNames.has(obj.text);
      if (!isImportModule) continue;
    } else if (fn?.type === 'identifier') {
      isImportModule = importModuleNames.has(fn.text);
      if (!isImportModule && fn.text !== '__import__') continue;
    } else continue;
    const specifier = dynamicSpecifier(call, isImportModule);
    if (specifier !== null) {
      rows.push({ pos: call.startIndex, row: { specifier, kind: 'dynamic', importedNames: null, line: call.startPosition.row + 1 } });
    }
  }
  // Stable: rows of one import statement share a position and keep their order.
  return rows.sort((a, b) => a.pos - b.pos).map((r) => r.row);
}
