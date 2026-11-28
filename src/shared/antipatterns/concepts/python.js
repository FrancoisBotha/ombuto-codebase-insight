// Concept adapter for Python (epic 41 §3.2). Reads the tree-sitter tree
// Extract files already parsed and builds the same language-neutral records
// as the JS-family adapter; every Python quirk lives here, never in a rule:
//
// - `for` / `async for` / `while` and list, set, dict and generator
//   comprehensions are Loops (one comprehension record per `for` clause).
// - `async def` sets Function.isAsync; `@property` / `@x.setter` set the
//   accessor; a `yield` makes a generator.
// - Comments beside an except block belong to the Handler: tree-sitter puts a
//   comment between `except X:` and its block, or one between two except
//   clauses, outside the block, so both are looked for.
// - Handlers record value-error-only types, optional-import try bodies, the
//   with-blocks inside the protected code and around the handler, and treat
//   `__exit__` / `__aexit__` / `__del__` as cleanup.
// - A call's position says whether its result is discarded; `await` is
//   looked through and a `with` item is the `context` position.
// - Callees are resolved only through this file's module-level imports, and
//   only when the name is bound once at module level and no enclosing
//   function rebinds it. Receivers such as `self.x` or parameters stay
//   `name`-resolved: the adapter does not infer types. A resolved call's
//   `resolvedName` is the module and member path (`time.sleep` for
//   `import time` or `from time import sleep`). A call does record
//   whether its callee is a same-file coroutine function (`calleeAsync`,
//   including `self.m()` within the class), its `api` (`module:member`) and
//   the calls or decorators its enclosing function is registered with
//   (`handlerOf`).
// - `inAsyncFunction`: the innermost function around a call is an
//   `async def` (a nested `def` or a `lambda` is not).
//
// Anything the adapter cannot determine is left null and its field named in
// the record's `unresolved` list, so rules can stay silent (§3.1).

import { recordHead, span, namedChildrenOf, hasCommentWithin, commentsWithin, commentKinds, normalise as normaliseWith } from './common.js';
import * as shared from './securityShared.js';

const FUNCTION_TYPES = new Set(['function_definition', 'lambda']);
const CLASS_TYPES = new Set(['class_definition']);
const SCOPE_TYPES = new Set([...FUNCTION_TYPES, ...CLASS_TYPES]);

const GRAMMAR = {
  functionTypes: SCOPE_TYPES,
  parenTypes: new Set(['parenthesized_expression']),
  quoteTokens: new Set(['string_start', 'string_end']),
};
const normalise = (node) => normaliseWith(node, GRAMMAR);
const CHAIN_GRAMMAR = { ...GRAMMAR, opaqueFunctions: true, stringTypes: new Set(['string', 'concatenated_string']) };

const IMPURE = new Set(['call', 'await', 'yield', 'named_expression', 'assignment', 'augmented_assignment']);
const COMPARE_OPERATORS = new Set(['==', '!=', '<>', '<', '>', '<=', '>=', 'is', 'is not']);
const COMPREHENSIONS = new Map([
  ['list_comprehension', 'list'],
  ['set_comprehension', 'set'],
  ['dictionary_comprehension', 'dict'],
  ['generator_expression', 'generator'],
]);
const LITERAL_TYPES = new Set(['string', 'concatenated_string', 'integer', 'float', 'true', 'false', 'none', 'ellipsis']);
const PATTERN_TYPES = new Set(['pattern_list', 'tuple_pattern', 'list_pattern', 'tuple', 'list', 'list_splat_pattern', 'expression_list']);
const IMPORT_TYPES = new Set(['import_statement', 'import_from_statement', 'future_import_statement']);
const DYNAMIC_IMPORTS = new Set(['__import__', 'import_module']);
// Errors that only mean "this input value was malformed or absent" (XLAP-001 v3).
const VALUE_ERRORS = new Set(['ValueError', 'JSONDecodeError', 'KeyError', 'IndexError', 'LookupError', 'UnicodeError', 'UnicodeDecodeError', 'UnicodeEncodeError', 'InvalidOperation']);
// Types that catch every ordinary error: a handler naming one is a catch-all.
const CATCH_ALL_TYPES = new Set(['Exception', 'BaseException', 'builtins.Exception', 'builtins.BaseException']);
const CLEANUP_METHODS = new Set(['__exit__', '__aexit__', '__del__']);
const GETTER_DECORATORS = new Set(['property', 'cached_property', 'functools.cached_property']);
const DEFAULT_VALUES = new Set(['None', 'False', '[]', '{}', '()', '""', "''", '0', '-1']);

const same = (a, b) => a != null && b != null && a.id === b.id;
const tokenChild = (node, type) => node.children.some((c) => !c.isNamed && c.type === type);

function fieldChildren(node, field) {
  const out = [];
  for (let i = 0; i < node.childCount; i++) if (node.fieldNameForChild(i) === field) out.push(node.child(i));
  return out;
}

/** Descendants of `types` inside `node`, not entering nested functions or classes. */
function inScope(node, types, out = []) {
  for (const c of namedChildrenOf(node)) {
    if (types.has(c.type)) out.push(c);
    if (!SCOPE_TYPES.has(c.type)) inScope(c, types, out);
  }
  return out;
}

export function createContext(root) {
  return { root, qualified: new Map(), bindings: new Map(), imports: null };
}

// --- functions, classes and scope --------------------------------------------

function nearestAncestor(node, types) {
  for (let p = node.parent; p; p = p.parent) if (types.has(p.type)) return p;
  return null;
}

/** The name a function or class goes by, or null when it is anonymous. */
function declaredName(node) {
  const own = node.childForFieldName('name');
  if (own) return own.text;
  let c = node;
  let p = node.parent;
  while (p?.type === 'parenthesized_expression') {
    c = p;
    p = p.parent;
  }
  if (p?.type === 'assignment' && same(p.childForFieldName('right'), c)) {
    const left = p.childForFieldName('left');
    if (left?.type === 'identifier') return left.text;
  }
  return null;
}

function qualifiedName(node, ctx) {
  if (ctx.qualified.has(node.id)) return ctx.qualified.get(node.id);
  const parent = nearestAncestor(node, SCOPE_TYPES);
  const own = declaredName(node) ?? '<anonymous>';
  const q = parent ? `${qualifiedName(parent, ctx)}.${own}` : own;
  ctx.qualified.set(node.id, q);
  return q;
}

function enclosingFunctionName(node, ctx) {
  const fn = nearestAncestor(node, FUNCTION_TYPES);
  return fn ? qualifiedName(fn, ctx) : null;
}

/** Decorator names (`property`, `size.setter`, `app.route()`), call arguments left out. */
function decoratorsOf(fn) {
  const p = fn.parent;
  if (fn.type !== 'function_definition' || p?.type !== 'decorated_definition') return [];
  const out = [];
  for (const d of namedChildrenOf(p)) {
    if (d.type !== 'decorator') continue;
    const parts = nameParts(namedChildrenOf(d)[0]);
    if (parts) out.push(parts.join('.'));
  }
  return out;
}

function accessorOf(fn) {
  if (fn?.type !== 'function_definition') return null;
  const decorators = decoratorsOf(fn);
  if (decorators.some((d) => d.endsWith('.setter'))) return 'set';
  if (decorators.some((d) => GETTER_DECORATORS.has(d))) return 'get';
  return null;
}

/** Identifiers a binding target introduces (attributes and subscripts bind nothing). */
function patternNames(n, out = []) {
  if (!n) return out;
  if (n.type === 'identifier') out.push(n.text);
  else if (n.type !== 'attribute' && n.type !== 'subscript') for (const c of namedChildrenOf(n)) patternNames(c, out);
  return out;
}

function paramRecord(p) {
  switch (p.type) {
    case 'identifier':
      return { name: p.text, rest: false, optional: false, hasDefault: false };
    case 'default_parameter':
    case 'typed_default_parameter': {
      const n = p.childForFieldName('name');
      return { name: n?.type === 'identifier' ? n.text : null, rest: false, optional: false, hasDefault: true };
    }
    case 'typed_parameter': {
      const inner = namedChildrenOf(p).find((c) => c.type !== 'type');
      return inner ? paramRecord(inner) : { name: null, rest: false, optional: false, hasDefault: false };
    }
    case 'list_splat_pattern':
    case 'dictionary_splat_pattern': {
      const inner = namedChildrenOf(p)[0];
      return { name: inner?.type === 'identifier' ? inner.text : null, rest: true, optional: false, hasDefault: false };
    }
    case 'keyword_separator':
    case 'positional_separator':
      return null; // bare `*` and `/` are markers, not parameters
    default:
      return { name: null, rest: false, optional: false, hasDefault: false };
  }
}

const parameterNodes = (fn) => namedChildrenOf(fn.childForFieldName('parameters'));

/** Names an import statement binds: local name → { module, imported }. */
function importBindings(stmt) {
  const out = [];
  if (stmt.type === 'import_statement') {
    for (const n of fieldChildren(stmt, 'name')) {
      if (n.type === 'aliased_import') {
        const alias = n.childForFieldName('alias');
        const name = n.childForFieldName('name');
        if (alias && name) out.push([alias.text, { module: name.text, imported: '*' }]);
      } else {
        const first = n.type === 'dotted_name' ? namedChildrenOf(n)[0] : n;
        if (first) out.push([first.text, { module: first.text, imported: '*' }]); // `import a.b` binds `a`
      }
    }
  } else if (stmt.type === 'import_from_statement') {
    const module = stmt.childForFieldName('module_name')?.text ?? null;
    if (module == null) return out;
    for (const n of fieldChildren(stmt, 'name')) {
      if (n.type === 'aliased_import') {
        const alias = n.childForFieldName('alias');
        const name = n.childForFieldName('name');
        if (alias && name) out.push([alias.text, { module, imported: name.text }]);
      } else out.push([n.text, { module, imported: n.text }]);
    }
  }
  return out;
}

/** Names bound by one statement-level node (not imports), for scope tracking. */
function boundNames(n) {
  switch (n.type) {
    case 'assignment':
    case 'augmented_assignment':
      return patternNames(n.childForFieldName('left'));
    case 'named_expression':
      return patternNames(n.childForFieldName('name'));
    case 'for_statement':
    case 'for_in_clause':
      return patternNames(n.childForFieldName('left'));
    case 'as_pattern_target':
      return patternNames(n);
    case 'function_definition':
    case 'class_definition': {
      const own = n.childForFieldName('name');
      return own ? [own.text] : [];
    }
    default:
      return [];
  }
}

/** Names bound inside one function (params, targets, local imports), nested scopes excluded. */
function localBindings(fn, ctx) {
  if (ctx.bindings.has(fn.id)) return ctx.bindings.get(fn.id);
  const names = new Set();
  for (const p of parameterNodes(fn).map(paramRecord)) if (p?.name) names.add(p.name);
  const visit = (n) => {
    for (const x of boundNames(n)) names.add(x);
    for (const [x] of importBindings(n)) names.add(x);
    if (SCOPE_TYPES.has(n.type)) return; // a nested scope's own bindings don't reach this one
    for (const c of namedChildrenOf(n)) visit(c);
  };
  const body = fn.childForFieldName('body');
  if (body) visit(body);
  ctx.bindings.set(fn.id, names);
  return names;
}

function shadowed(name, node, ctx) {
  for (let fn = nearestAncestor(node, FUNCTION_TYPES); fn; fn = nearestAncestor(fn, FUNCTION_TYPES)) {
    if (localBindings(fn, ctx).has(name)) return true;
  }
  return false;
}

/**
 * Module-level import bindings: local name → { module, imported }. A name
 * imported from two places (the `try: import ujson as json / except: import
 * json` idiom) or also assigned at module level is ambiguous and left out.
 */
function imports(ctx) {
  if (ctx.imports) return ctx.imports;
  const bound = new Map();
  const other = new Set();
  const visit = (n) => {
    for (const [name, b] of importBindings(n)) {
      const prev = bound.get(name);
      if (prev === undefined) bound.set(name, b);
      else if (prev && (prev.module !== b.module || prev.imported !== b.imported)) bound.set(name, null);
    }
    for (const x of boundNames(n)) other.add(x);
    if (SCOPE_TYPES.has(n.type)) return;
    for (const c of namedChildrenOf(n)) visit(c);
  };
  for (const c of namedChildrenOf(ctx.root)) visit(c);
  const map = new Map();
  for (const [name, b] of bound) if (b && !other.has(name)) map.set(name, b);
  ctx.imports = map;
  return map;
}

// --- async-ness of callees (XLAP-012) -----------------------------------------------
//
// `calleeAsync` is true / false only when the callee is a `def` in this file
// that the call certainly reaches: the only binding of the name in the
// nearest scope that binds it, or the only member of that name in the
// enclosing class called through the method's own `self` / `cls`. A
// decorator other than staticmethod / classmethod / abstractmethod may wrap
// the function, so it makes the answer null; so do parameters, rebinding,
// imports and nested functions' own `self`. Async generators are false.

const TRANSPARENT_DECORATORS = new Set(['staticmethod', 'classmethod', 'abstractmethod', 'abc.abstractmethod', 'override', 'typing.override']);

function pyAsyncOf(fn) {
  if (isGenerator(fn)) return false;
  if (decoratorsOf(fn).some((d) => !TRANSPARENT_DECORATORS.has(d))) return null;
  return tokenChild(fn, 'async');
}

/** One scope's `def`s by name, plus names bound any other way (params, targets, imports, classes). */
function scopeDeclarations(scope, ctx) {
  ctx.declarations ??= new Map();
  if (ctx.declarations.has(scope.id)) return ctx.declarations.get(scope.id);
  const fns = new Map();
  const other = new Set();
  const visit = (n) => {
    if (n.type === 'function_definition') {
      const own = n.childForFieldName('name');
      if (own) fns.set(own.text, [...(fns.get(own.text) ?? []), n]);
      return;
    }
    for (const x of boundNames(n)) other.add(x);
    for (const [x] of importBindings(n)) other.add(x);
    if (SCOPE_TYPES.has(n.type)) return;
    for (const c of namedChildrenOf(n)) visit(c);
  };
  if (scope.type === 'module') {
    for (const c of namedChildrenOf(scope)) visit(c);
  } else {
    for (const p of parameterNodes(scope).map(paramRecord)) if (p?.name) other.add(p.name);
    const body = scope.childForFieldName('body');
    if (body) visit(body);
  }
  const out = { fns, other };
  ctx.declarations.set(scope.id, out);
  return out;
}

function declaredAsync(d, name) {
  const list = d.fns.get(name);
  if (d.other.has(name) || !list || list.length !== 1) return null;
  return pyAsyncOf(list[0]);
}

/** The async-ness of a bare-name callee declared in this file, or null. */
function nameAsync(name, call, ctx) {
  for (let fn = nearestAncestor(call, FUNCTION_TYPES); fn; fn = nearestAncestor(fn, FUNCTION_TYPES)) {
    if (localBindings(fn, ctx).has(name)) return declaredAsync(scopeDeclarations(fn, ctx), name);
  }
  if (imports(ctx).has(name)) return null;
  return declaredAsync(scopeDeclarations(ctx.root, ctx), name);
}

/** The class whose method `fn` is, or null. */
function classOfMethod(fn) {
  const holder = fn.parent?.type === 'decorated_definition' ? fn.parent : fn;
  const block = holder.parent;
  return block?.type === 'block' && block.parent?.type === 'class_definition' ? block.parent : null;
}

/** The async-ness of `self.<name>()` / `cls.<name>()` when the enclosing class has exactly one such member. */
function selfMethodAsync(receiver, name, call, ctx) {
  let fn = nearestAncestor(call, FUNCTION_TYPES);
  while (fn?.type === 'lambda') {
    if (parameterNodes(fn).map(paramRecord).some((p) => p?.name === receiver)) return null;
    fn = nearestAncestor(fn, FUNCTION_TYPES);
  }
  const cls = fn && classOfMethod(fn);
  if (!cls || decoratorsOf(fn).includes('staticmethod')) return null;
  const first = parameterNodes(fn).map(paramRecord).filter(Boolean)[0];
  if (first?.name !== receiver || first.rest) return null;
  const d = scopeDeclarations(cls, ctx);
  return declaredAsync(d, name);
}

function calleeAsyncOf(parts, call, ctx) {
  if (!parts) return null;
  if (parts.length === 1) return nameAsync(parts[0], call, ctx);
  if (parts.length === 2) return selfMethodAsync(parts[0], parts[1], call, ctx);
  return null;
}

/** The simple name a call is made by (`a.b.connect(...)` → `connect`), or null. */
function callNameOf(call) {
  const target = call.childForFieldName('function');
  const parts = nameParts(target);
  if (parts) return parts[parts.length - 1].replace(/\(\)$/, '');
  return target?.type === 'attribute' ? (target.childForFieldName('attribute')?.text ?? null) : null;
}

/** Callback references passed to calls: `f` / `self.f` → call names. */
function callbackReferences(ctx) {
  if (ctx.callbacks) return ctx.callbacks;
  const map = new Map();
  for (const call of ctx.root.descendantsOfType('call')) {
    const name = callNameOf(call);
    const args = call.childForFieldName('arguments');
    if (!name || args?.type !== 'argument_list') continue;
    for (const a of namedChildrenOf(args)) {
      const ref = a.type === 'keyword_argument' ? a.childForFieldName('value') : a;
      const parts = ref?.type === 'identifier' || ref?.type === 'attribute' ? nameParts(ref) : null;
      if (!parts || parts.length > 2) continue;
      const key = parts.length === 2 ? `self.${parts[1]}` : parts[0];
      if (parts.length === 2 && parts[0] !== 'self' && parts[0] !== 'cls') continue;
      map.set(key, [...(map.get(key) ?? []), name]);
    }
  }
  ctx.callbacks = map;
  return map;
}

/**
 * Names of the calls or decorators the call's enclosing function is
 * registered with: a lambda passed inline, a `def` passed by name (or as
 * `self.f`), or a decorator (`@app.on_event("startup")` → `on_event`).
 */
function handlerOfCall(call, ctx) {
  const fn = nearestAncestor(call, FUNCTION_TYPES);
  if (!fn) return [];
  const out = new Set();
  let p = fn.parent;
  while (p?.type === 'parenthesized_expression') p = p.parent;
  if (p?.type === 'keyword_argument') p = p.parent;
  if (p?.type === 'argument_list' && p.parent?.type === 'call') {
    const name = callNameOf(p.parent);
    if (name) out.add(name);
  }
  for (const d of decoratorsOf(fn)) out.add(d.split('.').pop().replace(/\(\)$/, ''));
  const own = declaredName(fn);
  if (own) {
    const key = fn.type === 'function_definition' && classOfMethod(fn) ? `self.${own}` : own;
    for (const n of callbackReferences(ctx).get(key) ?? []) out.add(n);
  }
  return [...out];
}

/** `module:member` for an imported callee (`import asyncio` → `asyncio:sleep`), else null. */
function apiOf(resolved, module, importedName) {
  return resolved ? `${module}:${importedName.replace(/^\*\./, '')}` : null;
}

// --- with-blocks -------------------------------------------------------------------

/** Normalised context expressions of one with-statement's items (`as` targets left out). */
function withItems(withStmt) {
  const out = [];
  const clause = namedChildrenOf(withStmt).find((c) => c.type === 'with_clause');
  for (const item of namedChildrenOf(clause).filter((c) => c.type === 'with_item')) {
    let v = item.childForFieldName('value');
    if (v?.type === 'as_pattern') v = namedChildrenOf(v)[0];
    if (v) out.push(normalise(v));
  }
  return out;
}

/** Context expressions of the with-blocks whose body holds `node`, outermost first, within its function. */
function withContexts(node) {
  const out = [];
  let c = node;
  for (let p = node.parent; p && !SCOPE_TYPES.has(p.type); c = p, p = p.parent) {
    if (p.type === 'with_statement' && same(p.childForFieldName('body'), c)) out.unshift(...withItems(p));
  }
  return out;
}

// --- Function ---------------------------------------------------------------------

function isGenerator(fn) {
  const body = fn.childForFieldName('body');
  if (!body) return false;
  if (body.type === 'yield') return true;
  return inScope(body, new Set(['yield'])).length > 0;
}

function buildFunctions(root, language, ctx) {
  const out = [];
  for (const fn of root.descendantsOfType([...FUNCTION_TYPES])) {
    const body = fn.childForFieldName('body');
    if (!body) continue;
    const rec = recordHead('Function', language, fn);
    const name = declaredName(fn);
    const params = parameterNodes(fn).map(paramRecord).filter(Boolean);
    const cls = nearestAncestor(fn, CLASS_TYPES);
    Object.assign(rec, {
      name,
      qualifiedName: qualifiedName(fn, ctx),
      isAsync: tokenChild(fn, 'async'),
      isGenerator: isGenerator(fn),
      accessor: accessorOf(fn),
      decorators: decoratorsOf(fn),
      params,
      body: span(body),
      enclosingClass: cls ? declaredName(cls) : null,
      enclosingFunction: enclosingFunctionName(fn, ctx),
    });
    if (name === null) rec.unresolved.push('name');
    if (params.some((p) => p.name === null)) rec.unresolved.push('params');
    out.push(rec);
  }
  return out;
}

// --- Handler ------------------------------------------------------------------------

function identifierUsed(node, name) {
  if (!name) return false;
  if (node.type === 'identifier' && node.text === name) return true;
  for (let i = 0; i < node.namedChildCount; i++) if (identifierUsed(node.namedChild(i), name)) return true;
  return false;
}

function simpleCalleeName(call) {
  const fn = call.childForFieldName('function');
  if (fn?.type === 'identifier') return fn.text;
  if (fn?.type === 'attribute') return fn.childForFieldName('attribute')?.text ?? null;
  return null;
}

/** Simple callee names of calls in `node`, not descending into nested functions. */
function calleeNames(node) {
  return inScope(node, new Set(['call'])).map(simpleCalleeName).filter(Boolean);
}

function statementKind(s) {
  const t = s.type;
  if (t === 'pass_statement') return 'pass';
  if (t === 'expression_statement' && namedChildrenOf(s).length === 1 && namedChildrenOf(s)[0].type === 'ellipsis') return 'pass';
  if (t === 'continue_statement') return 'continue';
  if (t === 'break_statement') return 'break';
  if (t === 'return_statement') {
    const v = namedChildrenOf(s)[0];
    if (!v || DEFAULT_VALUES.has(v.text.replace(/\s+/g, ''))) return 'return-default';
  }
  return 'other';
}

/** `import x`, `from x import y`, or a statement that only calls `__import__` / `importlib.import_module`. */
function isImport(s) {
  if (IMPORT_TYPES.has(s.type)) return true;
  if (s.type !== 'expression_statement') return false;
  let v = namedChildrenOf(s)[0];
  if (v?.type === 'assignment') v = v.childForFieldName('right');
  return v?.type === 'call' && DYNAMIC_IMPORTS.has(simpleCalleeName(v));
}

/** `HAS_X = True`: a flag set beside an optional import. */
function isFlagAssign(s) {
  const a = s.type === 'expression_statement' ? namedChildrenOf(s)[0] : null;
  return a?.type === 'assignment' && a.childForFieldName('left')?.type === 'identifier' && LITERAL_TYPES.has(a.childForFieldName('right')?.type);
}

function protectedBodyInfo(tryNode) {
  const body = tryNode?.childForFieldName('body');
  if (!body) return { tryCalls: [], tryStatementCount: 0, tryImportsOnly: false, optionalImport: false, tryWith: [], tryBody: null };
  const stmts = namedChildrenOf(body);
  return {
    tryCalls: calleeNames(body),
    tryStatementCount: stmts.length,
    tryImportsOnly: stmts.length > 0 && stmts.every(isImport),
    optionalImport: stmts.some(isImport) && stmts.every((s) => isImport(s) || isFlagAssign(s)),
    tryWith: inScope(body, new Set(['with_statement'])).flatMap(withItems),
    tryBody: span(body),
  };
}

/** A comment next to the clause inside the try statement: between two except clauses, or before the first. */
function commentBeside(clause) {
  return commentsBeside(clause).length > 0;
}

/** The comment nodes directly before and after the clause inside the try statement. */
function commentsBeside(clause) {
  if (clause.parent?.type !== 'try_statement') return [];
  return [clause.previousSibling, clause.nextSibling].filter((n) => n?.type === 'comment');
}

function inCleanup(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'finally_clause') return true;
    if (SCOPE_TYPES.has(p.type)) break;
  }
  const fn = nearestAncestor(node, new Set(['function_definition']));
  return !!fn && CLEANUP_METHODS.has(fn.childForFieldName('name')?.text);
}

function caught(clause, block) {
  let v = clause.childForFieldName('value') ?? namedChildrenOf(clause).find((n) => n.type !== 'block' && !same(n, block)) ?? null;
  let alias = clause.childForFieldName('alias');
  if (v?.type === 'as_pattern') {
    alias = v.childForFieldName('alias');
    v = namedChildrenOf(v)[0] ?? null;
  }
  if (alias?.type === 'as_pattern_target') alias = namedChildrenOf(alias)[0] ?? null;
  const list = !v ? [] : v.type === 'tuple' || v.type === 'parenthesized_expression' ? namedChildrenOf(v) : [v];
  return { types: list.map(normalise), hasAlias: !!alias, binding: alias?.type === 'identifier' ? alias.text : null };
}

function buildHandlers(root, language, ctx) {
  const out = [];
  for (const c of root.descendantsOfType(['except_clause', 'except_group_clause'])) {
    const block = namedChildrenOf(c).find((n) => n.type === 'block') ?? null;
    const { types, hasAlias, binding } = caught(c, block);
    const rec = recordHead('Handler', language, c);
    Object.assign(rec, {
      caughtTypes: types,
      bareCatchAll: types.length === 0,
      catchAll: types.length === 0 || types.some((t) => CATCH_ALL_TYPES.has(t)),
      exceptGroup: c.type === 'except_group_clause' || tokenChild(c, '*'),
      valueErrorOnly: types.length > 0 && types.every((t) => VALUE_ERRORS.has(t.split('.').pop())),
      binding,
      optionalBinding: false, // Python has no binding-less catch idiom
      statements: namedChildrenOf(block).map(statementKind),
      hasComment: hasCommentWithin(c) || commentBeside(c),
      commentKinds: commentKinds([...commentsWithin(c), ...commentsBeside(c)]),
      bindingUsed: block ? identifierUsed(block, binding) : false,
      ...protectedBodyInfo(c.parent),
      withContexts: withContexts(c),
      inCleanup: inCleanup(c),
      enclosingFunction: enclosingFunctionName(c, ctx),
    });
    if (hasAlias && binding === null) rec.unresolved.push('binding');
    out.push(rec);
  }
  return out;
}

// --- Call --------------------------------------------------------------------------

function stringValue(n) {
  if (n?.type !== 'string' || n.descendantsOfType('interpolation').length) return null;
  return namedChildrenOf(n).filter((c) => c.type === 'string_content').map((c) => c.text).join('');
}

/** Name parts of a callee or receiver expression (`a.b().c` → ['a', 'b()', 'c']), or null. */
function nameParts(n) {
  switch (n?.type) {
    case 'identifier':
      return [n.text];
    case 'attribute': {
      const obj = nameParts(n.childForFieldName('object'));
      const attr = n.childForFieldName('attribute');
      return obj && attr ? [...obj, attr.text] : null;
    }
    case 'subscript': {
      const obj = nameParts(n.childForFieldName('value'));
      const key = stringValue(n.childForFieldName('subscript'));
      return obj && key != null ? [...obj, key] : null;
    }
    case 'call': {
      const parts = nameParts(n.childForFieldName('function'));
      return parts ? [...parts.slice(0, -1), `${parts[parts.length - 1]}()`] : null;
    }
    default:
      return null;
  }
}

function argumentRecord(a) {
  switch (a.type) {
    case 'keyword_argument': {
      const value = a.childForFieldName('value');
      return { ...(value ? argumentRecord(value) : { kind: 'expression' }), keyword: a.childForFieldName('name')?.text ?? null };
    }
    case 'identifier':
      return { kind: 'identifier', name: a.text };
    case 'string':
    case 'concatenated_string':
      return a.descendantsOfType('interpolation').length ? { kind: 'template' } : { kind: 'literal' };
    case 'lambda':
      return { kind: 'function' };
    case 'dictionary':
      return { kind: 'object' };
    case 'list':
    case 'tuple':
    case 'set':
      return { kind: 'array' };
    case 'list_splat':
    case 'dictionary_splat': {
      const inner = namedChildrenOf(a)[0];
      return inner?.type === 'identifier' ? { kind: 'spread', name: inner.text } : { kind: 'spread' };
    }
    case 'attribute': {
      const parts = nameParts(a);
      return parts ? { kind: 'member', name: parts.join('.') } : { kind: 'member' };
    }
    case 'call':
      return { kind: 'call' };
    case 'await':
      return { kind: 'await' };
    default:
      return LITERAL_TYPES.has(a.type) ? { kind: 'literal' } : { kind: 'expression' };
  }
}

function callArguments(call) {
  const args = call.childForFieldName('arguments');
  if (!args) return [];
  if (args.type !== 'argument_list') return [argumentRecord(args)]; // `f(x for x in xs)`
  return namedChildrenOf(args).map(argumentRecord);
}

/** Where the call's value goes, looking through parentheses and `await`. */
function callPosition(call) {
  let c = call;
  let awaited = false;
  let p = c.parent;
  while (p && (p.type === 'parenthesized_expression' || p.type === 'await')) {
    if (p.type === 'await') awaited = true;
    c = p;
    p = p.parent;
  }
  let position = 'used';
  if (!p) position = 'used';
  else if (p.type === 'expression_statement') position = 'statement';
  else if (p.type === 'return_statement') position = 'returned';
  else if (p.type === 'lambda' && same(p.childForFieldName('body'), c)) position = 'returned';
  else if ((p.type === 'assignment' || p.type === 'augmented_assignment') && same(p.childForFieldName('right'), c)) position = 'assigned';
  else if (p.type === 'named_expression' && same(p.childForFieldName('value'), c)) position = 'assigned';
  else if (p.type === 'argument_list' || (p.type === 'keyword_argument' && same(p.childForFieldName('value'), c))) position = 'argument';
  else if (p.type === 'attribute' && same(p.childForFieldName('object'), c)) position = 'receiver';
  else if (p.type === 'subscript' && same(p.childForFieldName('value'), c)) position = 'receiver';
  else if (p.type === 'with_item' && same(p.childForFieldName('value'), c)) position = 'context';
  else if (p.type === 'as_pattern' && p.parent?.type === 'with_item' && same(namedChildrenOf(p)[0], c)) position = 'context';
  return { position, awaited };
}

/** The call whose callee is an attribute of `c`'s value (`c.filter(…)`), or null. */
function chainedOn(c) {
  const a = c.parent;
  if (a?.type !== 'attribute' || !same(a.childForFieldName('object'), c)) return null;
  const next = a.parent;
  return next?.type === 'call' && same(next.childForFieldName('function'), a) ? next : null;
}

/** The call `c` is chained on (`q.filter(x)` in `q.filter(x).first()`), or null. */
function receiverCall(c) {
  const f = c.childForFieldName('function');
  const o = f?.type === 'attribute' ? f.childForFieldName('object') : null;
  return o?.type === 'call' ? o : null;
}

/**
 * Normalised argument lists of every call in `call`'s chain, first call
 * first (`M.objects.filter(a=1).first()` → `(a=1)()`), never collapsed to a
 * hash; nested functions are a bare `ƒ`. Searched by rules (e.g. for `__in`),
 * never stored.
 */
function chainArgs(call) {
  let top = call;
  for (let n = chainedOn(top); n; n = chainedOn(top)) top = n;
  const out = [];
  for (let c = top; c; c = receiverCall(c)) {
    const args = c.childForFieldName('arguments');
    if (args) out.push(normaliseWith(args, CHAIN_GRAMMAR, Infinity));
  }
  return out.reverse().join('');
}

function buildCalls(root, language, ctx) {
  const out = [];
  const imp = imports(ctx);
  for (const call of root.descendantsOfType('call')) {
    const target = call.childForFieldName('function');
    const parts = nameParts(target);
    let calleeName = parts ? parts[parts.length - 1] : null;
    let receiver = parts ? parts.slice(0, -1) : null;
    if (!parts && target?.type === 'attribute') {
      calleeName = target.childForFieldName('attribute')?.text ?? null;
      receiver = null;
    } else if (!parts && target?.type === 'subscript') {
      receiver = nameParts(target.childForFieldName('value'));
    }
    const rec = recordHead('Call', language, call);
    const { position, awaited } = callPosition(call);
    let resolution = parts ? 'name' : 'unresolved';
    let module = null;
    let importedName = null;
    let resolvedName = null;
    const bound = parts && imp.get(parts[0]);
    const isResolved = Boolean(bound && !shadowed(parts[0], call, ctx));
    if (isResolved) {
      resolution = 'resolved';
      module = bound.module;
      importedName = [bound.imported, ...parts.slice(1)].join('.');
      resolvedName = [bound.module, ...(bound.imported === '*' ? [] : [bound.imported]), ...parts.slice(1)].join('.');
    }
    const fn = nearestAncestor(call, FUNCTION_TYPES);
    Object.assign(rec, {
      callee: parts ? parts.join('.') : null,
      calleeName,
      receiver,
      optional: false, // Python has no optional chaining
      isNew: false, // constructors are plain calls in Python
      args: callArguments(call),
      chainArgs: chainArgs(call),
      position,
      discarded: position === 'statement',
      awaited,
      resolution,
      module,
      importedName,
      calleeAsync: isResolved ? null : calleeAsyncOf(parts, call, ctx),
      // Not modelled for Python yet (labelling round 1 saw no Python finding): never excuses.
      calleeHandlesErrors: null,
      calleeAwaits: null,
      awaitedImports: null,
      combinedCalls: null,
      api: apiOf(isResolved, module, importedName),
      handlerOf: handlerOfCall(call, ctx),
      resolvedName,
      inAsyncFunction: fn ? tokenChild(fn, 'async') : false,
      withContexts: withContexts(call),
      enclosingFunction: enclosingFunctionName(call, ctx),
    });
    if (!parts) rec.unresolved.push('callee');
    if (calleeName === null) rec.unresolved.push('calleeName');
    if (receiver === null) rec.unresolved.push('receiver');
    out.push(rec);
  }
  return out;
}

// --- Loop ----------------------------------------------------------------------------

const singleName = (n) => (n?.type === 'identifier' ? n.text : null);

function loopRecord(language, node, ctx, fields) {
  const rec = recordHead('Loop', language, node);
  Object.assign(rec, { iterable: null, variable: null, condition: null, awaitEach: false, comprehension: null, ...fields, enclosingFunction: enclosingFunctionName(node, ctx) });
  return rec;
}

function buildLoops(root, language, ctx) {
  const out = [];
  for (const n of root.descendantsOfType(['for_statement', 'while_statement', ...COMPREHENSIONS.keys()])) {
    const body = n.childForFieldName('body');
    if (n.type === 'for_statement') {
      const variable = singleName(n.childForFieldName('left'));
      const rec = loopRecord(language, n, ctx, {
        loopKind: 'for',
        iterable: normalise(n.childForFieldName('right')),
        variable,
        awaitEach: tokenChild(n, 'async'),
        body: body ? span(body) : null,
      });
      if (variable === null) rec.unresolved.push('variable');
      out.push(rec);
    } else if (n.type === 'while_statement') {
      out.push(loopRecord(language, n, ctx, {
        loopKind: 'while',
        condition: normalise(n.childForFieldName('condition')),
        body: body ? span(body) : null,
      }));
    } else {
      for (const clause of namedChildrenOf(n).filter((c) => c.type === 'for_in_clause')) {
        const variable = singleName(clause.childForFieldName('left'));
        const rec = loopRecord(language, n, ctx, {
          loopKind: 'comprehension',
          comprehension: COMPREHENSIONS.get(n.type),
          iterable: normalise(clause.childForFieldName('right')),
          variable,
          awaitEach: tokenChild(clause, 'async'),
          body: body ? span(body) : null,
        });
        if (variable === null) rec.unresolved.push('variable');
        out.push(rec);
      }
    }
  }
  return out;
}

// --- Branch ---------------------------------------------------------------------------

function isImpure(n) {
  if (IMPURE.has(n.type)) return true;
  if (SCOPE_TYPES.has(n.type)) return false;
  for (let i = 0; i < n.namedChildCount; i++) if (isImpure(n.namedChild(i))) return true;
  return false;
}

const chainEntry = (cond, at = cond) => ({ condition: normalise(cond), pure: !isImpure(cond), startLine: at.startPosition.row + 1, endLine: at.endPosition.row + 1 });

/** `case _:` or a bare capture `case x:` matches anything. */
function irrefutable(pattern) {
  const inner = namedChildrenOf(pattern);
  if (inner.length === 0) return pattern.text === '_';
  return inner.length === 1 && inner[0].type === 'dotted_name' && namedChildrenOf(inner[0]).length === 1;
}

function buildBranches(root, language, ctx) {
  const out = [];
  for (const n of root.descendantsOfType(['if_statement', 'match_statement'])) {
    const rec = recordHead('Branch', language, n);
    if (n.type === 'if_statement') {
      const chain = [chainEntry(n.childForFieldName('condition'))];
      let elseNode = null;
      for (const alt of fieldChildren(n, 'alternative')) {
        if (alt.type === 'elif_clause') chain.push(chainEntry(alt.childForFieldName('condition'), alt));
        else if (alt.type === 'else_clause') elseNode = alt.childForFieldName('body');
      }
      const then = n.childForFieldName('consequence');
      Object.assign(rec, { branchKind: 'if', condition: chain[0].condition, chain, then: then ? span(then) : null, else: elseNode ? span(elseNode) : null, hasDefault: !!elseNode });
    } else {
      const subjects = fieldChildren(n, 'subject');
      const chain = [];
      let hasDefault = false;
      for (const c of namedChildrenOf(n.childForFieldName('body')).filter((x) => x.type === 'case_clause')) {
        const patterns = namedChildrenOf(c).filter((x) => x.type === 'case_pattern');
        const guardClause = c.childForFieldName('guard');
        const guard = guardClause ? namedChildrenOf(guardClause)[0] : null;
        if (!guard && patterns.length === 1 && irrefutable(patterns[0])) {
          hasDefault = true;
          continue;
        }
        const pattern = patterns.map(normalise).join(',');
        chain.push({
          condition: guard ? `${pattern} if ${normalise(guard)}` : pattern,
          pure: guard ? !isImpure(guard) : true,
          startLine: c.startPosition.row + 1,
          endLine: (c.childForFieldName('consequence') ?? c).startPosition.row + 1,
        });
      }
      Object.assign(rec, { branchKind: 'match', condition: subjects.map(normalise).join(','), chain, then: null, else: null, hasDefault });
      if (subjects.some(isImpure)) rec.unresolved.push('condition');
    }
    if (rec.chain.some((c) => !c.pure) && !rec.unresolved.includes('condition')) rec.unresolved.push('condition');
    rec.enclosingFunction = enclosingFunctionName(n, ctx);
    out.push(rec);
  }
  return out;
}

// --- Assign and Compare -------------------------------------------------------------------

const ACCESSOR_DECORATOR = /(?:^|\.)(?:property|cached_property|setter|getter|deleter)$/;

/** Definitions directly in a class body (decorated ones unwrapped). */
function classMembers(cls) {
  return namedChildrenOf(cls.childForFieldName('body')).map((c) => (c.type === 'decorated_definition' ? c.childForFieldName('definition') ?? c : c));
}

/** The class whose instance `obj` names at `node` (the first parameter of an enclosing method), or null. */
function instanceClass(node, obj) {
  const fn = nearestAncestor(node, new Set(['function_definition']));
  if (!fn) return null;
  const cls = nearestAncestor(fn, SCOPE_TYPES);
  if (cls?.type !== 'class_definition') return null;
  const first = namedChildrenOf(fn.childForFieldName('parameters'))[0];
  const firstName = first?.type === 'identifier' ? first.text : (first?.type === 'typed_parameter' ? namedChildrenOf(first)[0]?.text : null);
  return firstName === obj ? cls : null;
}

/** A base other than `object` (or a metaclass keyword) may bring descriptors. */
function hasBases(cls) {
  return namedChildrenOf(cls.childForFieldName('superclasses')).some((c) => c.text !== 'object');
}

/**
 * Does assigning to `left` run a property setter or descriptor? true / false,
 * or null when it can't be ruled out: an attribute of anything but the
 * method's own instance, a class with bases or `__setattr__`, a subscript of
 * the instance.
 */
function propertySetterOf(left) {
  const obj = left.type === 'attribute' || left.type === 'subscript' ? left.childForFieldName(left.type === 'attribute' ? 'object' : 'value') : null;
  if (left.type === 'subscript') return obj?.type === 'identifier' && instanceClass(left, obj.text) ? null : false;
  if (left.type !== 'attribute') return false;
  const cls = obj?.type === 'identifier' ? instanceClass(left, obj.text) : null;
  if (!cls || hasBases(cls)) return null;
  const name = left.childForFieldName('attribute')?.text;
  let setter = false;
  for (const m of classMembers(cls)) {
    if (m.type === 'function_definition') {
      const own = m.childForFieldName('name')?.text;
      if (own === '__setattr__') return null;
      if (own === name && decoratorsOf(m).some((d) => ACCESSOR_DECORATOR.test(d))) setter = true;
    } else if (m.type === 'expression_statement') {
      // `name = SomeDescriptor(...)` / `name = property(...)` at class level
      const a = namedChildrenOf(m)[0];
      if (a?.type === 'assignment' && a.childForFieldName('left')?.text === name && a.childForFieldName('right')?.type === 'call') setter = true;
    }
  }
  return setter;
}

function buildAssigns(root, language, ctx) {
  const out = [];
  for (const n of root.descendantsOfType(['assignment', 'augmented_assignment', 'named_expression'])) {
    let leftNode;
    let rightNode;
    let operator = '=';
    let declaration = null;
    if (n.type === 'named_expression') {
      leftNode = n.childForFieldName('name');
      rightNode = n.childForFieldName('value');
      operator = ':=';
    } else {
      leftNode = n.childForFieldName('left');
      rightNode = n.childForFieldName('right');
      if (!rightNode) continue; // `x: int` assigns nothing
      while (rightNode.type === 'assignment' && rightNode.childForFieldName('right')) rightNode = rightNode.childForFieldName('right'); // a = b = c
      if (n.type === 'augmented_assignment') operator = n.childForFieldName('operator')?.text ?? null;
      else if (n.childForFieldName('type')) declaration = 'annotated';
    }
    const pattern = !leftNode || PATTERN_TYPES.has(leftNode.type);
    const fn = nearestAncestor(n, FUNCTION_TYPES);
    const setter = pattern ? false : propertySetterOf(leftNode);
    const rec = recordHead('Assign', language, n);
    Object.assign(rec, {
      operator,
      declaration,
      left: pattern ? null : normalise(leftNode),
      right: normalise(rightNode),
      inSetter: accessorOf(fn) === 'set',
      propertySetter: setter ?? false,
      inClassBody: nearestAncestor(n, SCOPE_TYPES)?.type === 'class_definition',
      enclosingFunction: fn ? qualifiedName(fn, ctx) : null,
    });
    if (pattern || isImpure(leftNode)) rec.unresolved.push('left');
    if (rightNode && isImpure(rightNode)) rec.unresolved.push('right');
    if (setter === null) rec.unresolved.push('propertySetter');
    out.push(rec);
  }
  return out;
}

function buildCompares(root, language, ctx) {
  const out = [];
  for (const n of root.descendantsOfType('comparison_operator')) {
    const operands = [];
    const operators = [];
    for (let i = 0; i < n.childCount; i++) {
      const c = n.child(i);
      if (n.fieldNameForChild(i) === 'operators') operators.push(c.type);
      else if (c.isNamed && c.type !== 'comment') operands.push(c);
    }
    // `a < b <= c` is two comparisons: (a < b) and (b <= c).
    for (let i = 0; i < operators.length && i + 1 < operands.length; i++) {
      const operator = operators[i];
      if (!COMPARE_OPERATORS.has(operator)) continue; // membership (`in`, `not in`) is not a comparison of values
      const left = operands[i];
      const right = operands[i + 1];
      const rec = {
        kind: 'Compare',
        language,
        startLine: left.startPosition.row + 1,
        endLine: right.endPosition.row + 1,
        start: left.startIndex,
        end: right.endIndex,
        unresolved: [],
        operator,
        left: normalise(left),
        right: normalise(right),
        enclosingFunction: enclosingFunctionName(n, ctx),
      };
      if (isImpure(left)) rec.unresolved.push('left');
      if (isImpure(right)) rec.unresolved.push('right');
      out.push(rec);
    }
  }
  return out;
}

// --- security matcher helpers (XLAP-031) ------------------------------------------
//
// The Python half of src/shared/security/matcher.js: what a call calls, its
// arguments and keyword arguments, an argument's literal kind, and the parts
// of a function scope (parameters, route parameters, assignments). The
// matcher keeps the rule logic (sources, sanitisers, catalogues).

const SECURITY_NODES = Object.freeze({
  calls: new Set(['call']),
  functions: new Set(['function_definition', 'lambda']),
  member: 'attribute',
  memberObject: 'object',
  memberName: 'attribute',
  statementStop: new Set(['expression_statement', 'block', 'module', 'if_statement', 'for_statement', 'while_statement']),
});
const SECURITY_LITERALS = new Set(['integer', 'float', 'true', 'false', 'none']);

/** What a call calls: `name`, `receiver` (node or null), `calleeText`, `args` (argument list node), `fn` (callee node). */
function securityCallTarget(call) {
  const args = call.childForFieldName('arguments');
  const fn = call.childForFieldName('function');
  if (!fn) return null;
  if (fn.type === SECURITY_NODES.member) {
    return { name: fn.childForFieldName('attribute')?.text ?? null, receiver: fn.childForFieldName('object'), calleeText: fn.text, args, fn };
  }
  return { name: fn.text, receiver: null, calleeText: fn.text, args, fn };
}

/** Callee name and normalised receiver text, for a bare or attribute callee only. */
function securityCalleeParts(call) {
  const fn = call.childForFieldName('function');
  if (!fn) return null;
  if (fn.type === 'identifier') return { name: fn.text, receiver: null };
  if (fn.type === SECURITY_NODES.member) {
    const name = fn.childForFieldName('attribute');
    const obj = fn.childForFieldName('object');
    if (!name || !obj) return null;
    return { name: name.text, receiver: shared.normaliseText(obj.text) };
  }
  return null;
}

function securityCalleeText(call) {
  const target = securityCallTarget(call);
  return target ? shared.normaliseText(shared.withoutTypeArguments(target.calleeText)) : null;
}

/** Keyword arguments → value node. */
function securityCallOptions(args) {
  const out = new Map();
  for (const a of args) if (a.type === 'keyword_argument') out.set(a.childForFieldName('name').text, a.childForFieldName('value'));
  return out;
}

const securityPositional = (args) => args.filter((a) => a.type !== 'keyword_argument');

function securityIsStringy(node) {
  return Boolean(node) && (node.type === 'string' || node.type === 'concatenated_string');
}

function securityStringInterpolated(node) {
  if (node.type === 'concatenated_string') return node.namedChildren.some(securityStringInterpolated);
  return node.namedChildren.some((c) => c.type === 'interpolation');
}

/** `'…'.format(x)`, `'…'.join(xs)`: interpolated; other calls nonliteral. */
function securityFormatCallKind(node) {
  const fn = node.childForFieldName('function');
  if (!fn || fn.type !== SECURITY_NODES.member) return 'nonliteral';
  const name = fn.childForFieldName('attribute')?.text;
  const obj = fn.childForFieldName('object');
  return (name === 'format' || name === 'join') && obj && securityIsStringy(obj) ? 'interpolated' : 'nonliteral';
}

/**
 * literal | interpolated | nonliteral, ignoring sources. A name the scope
 * only ever assigns constants counts as a constant, and so does
 * `a if c else b` when both branches are.
 */
function securityLiteralKind(node, scope = null) {
  if (!node) return 'nonliteral';
  const t = node.type;
  const kindOf = (n) => securityLiteralKind(n, scope);
  if (t === 'parenthesized_expression') return kindOf(node.namedChildren[0]);
  if (t === 'identifier') return scope?.literalNames.has(node.text) ? 'literal' : 'nonliteral';
  if (t === 'ternary_expression' || t === 'conditional_expression') {
    const [a, , c] = node.namedChildren;
    return shared.branchKinds([a, c].map(kindOf));
  }
  if (SECURITY_LITERALS.has(t)) return 'literal';
  if (t === 'string') return securityStringInterpolated(node) && !shared.substitutionsAllLiteral(node, kindOf) ? 'interpolated' : 'literal';
  if (t === 'concatenated_string') return node.namedChildren.every((c) => kindOf(c) === 'literal') ? 'literal' : 'interpolated';
  if (t === 'binary_operator') {
    const op = node.childForFieldName('operator')?.type;
    if (op === '+' || op === '%') return shared.combineKinds(node.childForFieldName('left'), node.childForFieldName('right'), kindOf, securityIsStringy, op === '%');
    return 'nonliteral';
  }
  if (t === 'call') return securityFormatCallKind(node);
  return 'nonliteral';
}

/** A parameter's name. */
function securityParamName(p) {
  if (p.type === 'identifier') return p.text;
  const name = p.childForFieldName('name') ?? p.namedChildren.find((c) => c.type === 'identifier');
  return name?.type === 'identifier' ? name.text : null;
}

/**
 * Parameters that hold request values: every parameter of a function whose
 * decorator matches a routeParameter source (FastAPI / Flask routes), except
 * listed names and call defaults (`Depends(get_db)`, injected by the
 * framework), plus any parameter whose default is a parameterDefault call
 * (`Query()`).
 *
 * @param {object} fn  a function_definition or lambda node
 * @param {{routeSources: Array<{decoratorRe: RegExp, except: Set<string>}>, defaultCallRe: RegExp|null}} catalogue
 */
function securitySourceParameters(fn, catalogue) {
  const out = new Set();
  const params = fn.childForFieldName('parameters')?.namedChildren ?? [];
  if (catalogue.routeSources.length > 0 && fn.parent?.type === 'decorated_definition') {
    const decorators = fn.parent.namedChildren.filter((c) => c.type === 'decorator').map((d) => {
      const expr = d.namedChildren[0];
      return shared.normaliseText(expr?.type === 'call' ? expr.childForFieldName('function').text : expr?.text ?? '');
    });
    for (const src of catalogue.routeSources) {
      if (!decorators.some((d) => src.decoratorRe.test(d))) continue;
      for (const p of params) {
        const name = securityParamName(p);
        if (!name || src.except.has(name)) continue;
        const value = p.childForFieldName('value');
        if (value && value.type === 'call') continue;
        out.add(name);
      }
    }
  }
  if (catalogue.defaultCallRe) {
    for (const p of params) {
      const name = securityParamName(p);
      if (name && p.type !== 'identifier' && catalogue.defaultCallRe.test(p.text)) out.add(name);
    }
  }
  return out;
}

/** [target, value] pairs a function (or, with `isModule`, the module) assigns. */
function securityScopeAssignments(fn, isModule) {
  return shared.collectAssignments(isModule ? fn : fn.childForFieldName('body'), SECURITY_NODES.functions);
}

/** The security matcher's Python helpers (XLAP-031). */
const security = Object.freeze({
  nodes: SECURITY_NODES,
  callTarget: securityCallTarget,
  calleeParts: securityCalleeParts,
  calleeText: securityCalleeText,
  callArguments: shared.plainArguments,
  callOptions: securityCallOptions,
  positionalArguments: securityPositional,
  isStringy: securityIsStringy,
  literalKind: securityLiteralKind,
  enclosingFunction: (node) => shared.enclosingOfType(node, SECURITY_NODES.functions),
  scopeParameters: shared.parameterIdentifiers,
  sourceParameters: securitySourceParameters,
  scopeAssignments: securityScopeAssignments,
  boundNames: shared.boundNames,
});

/**
 * The Python builders, one per concept kind. Kept as a plain mutable object
 * so `concepts()` looks each builder up when asked (and tests can observe that
 * only the requested kind is built).
 */
export const python = {
  languages: Object.freeze(['python']),
  createContext,
  Function: buildFunctions,
  Handler: buildHandlers,
  Call: buildCalls,
  Loop: buildLoops,
  Branch: buildBranches,
  Assign: buildAssigns,
  Compare: buildCompares,
  security,
};
