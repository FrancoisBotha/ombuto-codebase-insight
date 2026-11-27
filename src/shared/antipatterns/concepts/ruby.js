// Concept adapter for Ruby (epic 41 §3.2, XLAP-004). Reads the tree-sitter
// tree Extract files already parsed and builds the language-neutral records
// described in ./index.js. Every Ruby quirk lives here, never in a rule:
//
// - Block iterators (`each`, `map`, `times`, `each_with_index`, ...) are Loops.
// - `rescue` clauses and `x rescue y` modifiers are Handlers. A bare `rescue`
//   is the catch-all idiom (StandardError). A `raise` inside a rescue keeps
//   its cause: Ruby sets `cause` to the exception being handled, unless the
//   call passes `cause: nil`.
// - The last expression of a method or block is its value, so a call there is
//   `returned`, not discarded.
// - A bare identifier that is not a local variable at that point (Ruby's own
//   parse-time rule: assigned or bound earlier in the scope) is a method call.
//   It is recorded as a Call, and it makes a condition impure.
// - `case` / `when` is a `switch` Branch; `unless` is a negated `if`.
// - `X.new` is the `isNew` call.
//
// Resolution (Rails conventions, epic 31): a Call whose receiver chain starts
// with a constant records that constant with its lexical nesting
// (`receiverConstant`). When the caller passes `options.resolveModel` (epic
// 31's Zeitwerk resolution plus the ActiveRecord check) and it returns a path,
// the call is `resolved`, with `module` that path.
//
// Uncertainty boundary (§3.1): metaprogramming is not followed. `send`,
// `public_send` and `__send__` dispatch an unknown method (resolution
// `unresolved`); calls inside `define_method` / `*_eval` / `*_exec` blocks and
// `method_missing` bodies, and those calls themselves, are never `resolved`.
// Such records carry `dynamic` (the construct) and list `resolution` as
// unresolved.
//
// Fields beyond ./index.js: Function.dynamic; Handler.modifier and
// Handler.raises [{ startLine, reraise, keepsCause }]; Call.block
// (inline|reference|null), Call.receiverConstant ({ specifier, nesting } or
// null) and Call.dynamic; Loop.modifier; Branch.negated and Branch.modifier.

import { recordHead, span, namedChildrenOf, hasCommentWithin, commentsWithin, commentKinds, spanOfRange, normalise as normaliseWith } from './common.js';
import * as shared from './securityShared.js';

const FUNCTION_TYPES = new Set(['method', 'singleton_method', 'lambda']);
const CLASS_TYPES = new Set(['class', 'module']);
const BLOCK_TYPES = new Set(['block', 'do_block']);
const HARD_SCOPES = new Set(['program', 'method', 'singleton_method', 'class', 'module', 'singleton_class']);
const SOFT_SCOPES = new Set([...BLOCK_TYPES, 'lambda']);
const SCOPES = new Set([...HARD_SCOPES, ...SOFT_SCOPES]);
const DEFINITION_SCOPES = new Set([...FUNCTION_TYPES, ...CLASS_TYPES]);

const GRAMMAR = {
  functionTypes: new Set([...FUNCTION_TYPES, ...BLOCK_TYPES]),
  parenTypes: new Set(['parenthesized_statements']),
  quoteTokens: new Set(['"']),
};
const normalise = (node) => normaliseWith(node, GRAMMAR);
const CHAIN_GRAMMAR = { ...GRAMMAR, opaqueFunctions: true, stringTypes: new Set(['string', 'heredoc_body', 'delimited_symbol']) };

const COMPARE_OPERATORS = new Set(['==', '!=', '===', '<', '>', '<=', '>=']);
const DISPATCH = new Set(['send', 'public_send', '__send__']);
const DYNAMIC_BLOCKS = new Set(['define_method', 'define_singleton_method', 'class_eval', 'class_exec', 'module_eval', 'module_exec', 'instance_eval', 'instance_exec']);
const DYNAMIC_METHODS = new Set(['method_missing', 'respond_to_missing?']);
const LOOP_METHODS = new Set([
  'each', 'each_with_index', 'each_with_object', 'each_pair', 'each_key', 'each_value', 'each_slice', 'each_cons',
  'each_char', 'each_line', 'each_index', 'each_entry', 'reverse_each',
  'map', 'collect', 'flat_map', 'collect_concat', 'filter_map', 'map!', 'collect!',
  'select', 'filter', 'reject', 'select!', 'filter!', 'reject!', 'find', 'detect', 'find_all', 'find_index',
  'any?', 'all?', 'none?', 'count', 'sum', 'group_by', 'partition', 'sort_by', 'min_by', 'max_by', 'index_by', 'uniq',
  'find_each', 'find_in_batches', 'in_batches', 'times', 'upto', 'downto', 'step', 'loop',
]);
// Zero-argument, blockless readers treated as side-effect free in conditions
// (with any `?` predicate). Everything else a condition calls makes it impure.
const PURE_READERS = new Set(['length', 'size', 'class', 'to_s', 'to_i', 'to_f', 'to_sym', 'to_a', 'to_h', 'keys', 'values', 'first', 'last', 'abs']);
const LITERAL_TYPES = new Set(['integer', 'float', 'rational', 'complex', 'nil', 'true', 'false', 'simple_symbol', 'delimited_symbol', 'character', 'regex', 'heredoc_beginning']);
const DEFAULT_VALUES = new Set(['nil', 'false', '[]', '{}', '0', '-1', '""', "''"]);
const STATEMENT_CONTAINERS = new Set(['program', 'body_statement', 'block_body', 'then', 'else', 'begin', 'do', 'ensure', 'parenthesized_statements']);
const CLAUSES = new Set(['rescue', 'else', 'ensure']);
// Classes that rescue every ordinary error: a bare `rescue` means StandardError.
const CATCH_ALL_TYPES = new Set(['StandardError', 'Exception', 'Object']);
const IMPLICIT_BLOCK_PARAMS = /^(?:it|_[1-9])$/;

const field = (n, name) => n?.childForFieldName(name) ?? null;
const same = (a, b) => a != null && b != null && a.id === b.id;
const squash = (s) => s.replace(/\s+/g, '');

export function createContext(root, options = {}) {
  const resolveModel = typeof options?.resolveModel === 'function' ? options.resolveModel : null;
  return { root, resolveModel, qualified: new Map(), classNames: new Map(), decls: new Map() };
}

function nearestAncestor(node, types) {
  for (let p = node.parent; p; p = p.parent) if (types.has(p.type)) return p;
  return null;
}

/** Named descendants of the given types; Ruby keywords (`if`, `for`, `rescue`) share node type names. */
const namedDescendants = (root, types) => root.descendantsOfType(types).filter((n) => n.isNamed);

// --- classes, nesting and metaprogramming ---------------------------------------

/** The class / module whose body holds `node` (Ruby's lexical scope), or null. */
function lexicalOuter(node) {
  for (let c = node, p = node.parent; p; c = p, p = p.parent) {
    if (CLASS_TYPES.has(p.type) && same(field(p, 'body'), c)) return p;
  }
  return null;
}

/** Lexical qualified name of a class / module node (`module Admin; class Store` → Admin::Store). */
function className(cls, ctx) {
  if (ctx.classNames.has(cls.id)) return ctx.classNames.get(cls.id);
  const nameNode = field(cls, 'name');
  let name = null;
  if (nameNode) {
    const text = squash(nameNode.text);
    const outer = lexicalOuter(cls);
    const outerName = outer ? className(outer, ctx) : null;
    if (text.startsWith('::')) name = text.slice(2);
    else name = outerName ? `${outerName}::${text}` : text;
  }
  ctx.classNames.set(cls.id, name);
  return name;
}

/** Module.nesting at `node`, innermost first (as epic 31's rubyConstantRefs records it). */
function nestingOf(node, ctx) {
  const out = [];
  for (let c = lexicalOuter(node); c; c = lexicalOuter(c)) {
    const name = className(c, ctx);
    if (name) out.push(name);
  }
  return out;
}

function methodNameOf(call) {
  const m = field(call, 'method');
  return m ? m.text : null;
}

/** The metaprogramming construct `node` sits inside, or null. */
function dynamicContext(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (BLOCK_TYPES.has(p.type) && p.parent?.type === 'call' && same(field(p.parent, 'block'), p)) {
      const m = methodNameOf(p.parent);
      if (DYNAMIC_BLOCKS.has(m)) return m;
    }
    if (p.type === 'lambda' && p.parent?.type === 'argument_list' && p.parent.parent?.type === 'call') {
      const m = methodNameOf(p.parent.parent);
      if (DYNAMIC_BLOCKS.has(m)) return m;
    }
    if ((p.type === 'method' || p.type === 'singleton_method') && DYNAMIC_METHODS.has(functionName(p))) return 'method_missing';
  }
  return null;
}

// --- locals and method-call identifiers ----------------------------------------------

/** Identifiers a parameter list or assignment target binds. */
function boundNames(n, out = []) {
  if (!n) return out;
  if (n.type === 'identifier') {
    out.push(n);
    return out;
  }
  for (let i = 0; i < n.namedChildCount; i++) {
    const c = n.namedChild(i);
    // a default value is a reference, not a binding
    if ((n.type === 'optional_parameter' || n.type === 'keyword_parameter') && same(c, field(n, 'value'))) continue;
    boundNames(c, out);
  }
  return out;
}

const PARAMETER_LISTS = new Set(['method_parameters', 'block_parameters', 'lambda_parameters']);

/** Local names a scope binds, with the offset where each becomes visible; nested scopes excluded. */
function scopeDecls(scope, ctx) {
  if (ctx.decls.has(scope.id)) return ctx.decls.get(scope.id);
  const decls = [];
  const add = (nodes) => {
    for (const id of nodes) decls.push({ name: id.text, at: id.startIndex });
  };
  const visit = (n) => {
    if (n !== scope && SCOPES.has(n.type)) return;
    if (PARAMETER_LISTS.has(n.type) || n.type === 'exception_variable') add(boundNames(n));
    else if (n.type === 'assignment' || n.type === 'operator_assignment') add(boundNames(field(n, 'left')).filter((id) => id.parent?.type !== 'call'));
    else if (n.type === 'for') add(boundNames(field(n, 'pattern')));
    for (let i = 0; i < n.namedChildCount; i++) visit(n.namedChild(i));
  };
  visit(scope);
  ctx.decls.set(scope.id, decls);
  return decls;
}

function isLocal(ident, ctx) {
  const name = ident.text;
  const at = ident.startIndex;
  for (let scope = nearestAncestor(ident, SCOPES); scope; scope = nearestAncestor(scope, SCOPES)) {
    if (scopeDecls(scope, ctx).some((d) => d.name === name && d.at <= at)) return true;
    if (BLOCK_TYPES.has(scope.type) && IMPLICIT_BLOCK_PARAMS.test(name)) return true;
    if (HARD_SCOPES.has(scope.type)) return false;
  }
  return false;
}

const BINDING_PARENTS = new Set([
  'method_parameters', 'block_parameters', 'lambda_parameters', 'splat_parameter', 'hash_splat_parameter', 'block_parameter',
  'destructured_parameter', 'exception_variable', 'left_assignment_list', 'rest_assignment', 'destructured_left_assignment',
  'setter', 'alias', 'undef', 'forward_parameter',
]);

/** Is this identifier read as a value (a local or a method call), not a name being bound or defined? */
function isReference(ident) {
  const p = ident.parent;
  if (!p) return false;
  if (BINDING_PARENTS.has(p.type)) return false;
  if ((p.type === 'optional_parameter' || p.type === 'keyword_parameter') && !same(field(p, 'value'), ident)) return false;
  if (p.type === 'call' && same(field(p, 'method'), ident)) return false;
  if ((p.type === 'method' || p.type === 'singleton_method') && !same(field(p, 'body'), ident)) return false;
  if ((p.type === 'assignment' || p.type === 'operator_assignment') && same(field(p, 'left'), ident)) return false;
  if (p.type === 'for' && same(field(p, 'pattern'), ident)) return false;
  return true;
}

/** A bare identifier Ruby reads as a call to a method of self. */
function isMethodCallIdentifier(n, ctx) {
  return n.type === 'identifier' && isReference(n) && !isLocal(n, ctx);
}

// --- Function ----------------------------------------------------------------------

function functionName(fn) {
  if (fn.type === 'lambda') {
    let c = fn;
    while (c.parent?.type === 'parenthesized_statements') c = c.parent;
    const p = c.parent;
    if (p?.type === 'assignment' && same(field(p, 'right'), c)) {
      const left = field(p, 'left');
      if (left?.type === 'identifier' || left?.type === 'constant' || left?.type === 'instance_variable') return left.text;
    }
    return null;
  }
  const n = field(fn, 'name');
  if (!n) return null;
  if (n.type === 'setter') return `${field(n, 'name')?.text ?? ''}=`;
  return n.text;
}

const OPERATOR_NAMES = new Set(['==', '!=', '<=', '>=', '===']);
const accessorOf = (fn) => {
  if (!fn || fn.type === 'lambda') return null;
  const name = functionName(fn);
  return name && name.endsWith('=') && !OPERATOR_NAMES.has(name) ? 'set' : null;
};

/** Is `fn` a class-level method (`def self.x`, or any def inside `class << self`)? */
function singletonScope(fn) {
  if (fn.type === 'singleton_method') return field(fn, 'object')?.type === 'self' ? 'self' : 'object';
  for (let p = fn.parent; p; p = p.parent) {
    if (p.type === 'singleton_class') return 'self';
    if (FUNCTION_TYPES.has(p.type) || CLASS_TYPES.has(p.type)) return null;
  }
  return null;
}

/** Class / function the definition lives in, and whether metaprogramming hides its class. */
function definitionSite(fn) {
  const dynamic = dynamicContext(fn);
  const classHidden = dynamic !== null && dynamic !== 'method_missing';
  return { dynamic, classHidden };
}

function qualifiedName(fn, ctx) {
  if (ctx.qualified.has(fn.id)) return ctx.qualified.get(fn.id);
  const own = functionName(fn) ?? '<anonymous>';
  let q;
  if (definitionSite(fn).classHidden) q = own;
  else {
    const scope = nearestAncestor(fn, DEFINITION_SCOPES);
    const single = singletonScope(fn);
    if (scope && FUNCTION_TYPES.has(scope.type)) q = `${qualifiedName(scope, ctx)}.${own}`;
    else if (scope) {
      const cls = className(scope, ctx) ?? '<anonymous>';
      if (fn.type === 'singleton_method' && single === 'object') q = `${squash(field(fn, 'object').text)}.${own}`;
      else q = fn.type === 'lambda' || single ? `${cls}.${own}` : `${cls}#${own}`;
    } else if (fn.type === 'singleton_method' && single === 'object') q = `${squash(field(fn, 'object').text)}.${own}`;
    else q = own;
  }
  ctx.qualified.set(fn.id, q);
  return q;
}

function enclosingFunctionName(node, ctx) {
  const fn = nearestAncestor(node, FUNCTION_TYPES);
  return fn ? qualifiedName(fn, ctx) : null;
}

function enclosingClassName(node, ctx) {
  const cls = lexicalOuter(node);
  return cls ? className(cls, ctx) : null;
}

function paramRecord(p) {
  switch (p.type) {
    case 'identifier':
      return { name: p.text, rest: false, optional: false, hasDefault: false };
    case 'optional_parameter':
      return { name: field(p, 'name')?.text ?? null, rest: false, optional: true, hasDefault: true };
    case 'keyword_parameter': {
      const hasDefault = !!field(p, 'value');
      return { name: field(p, 'name')?.text ?? null, rest: false, optional: hasDefault, hasDefault };
    }
    case 'splat_parameter':
    case 'hash_splat_parameter':
      return { name: field(p, 'name')?.text ?? null, rest: true, optional: false, hasDefault: false };
    case 'block_parameter':
      return { name: field(p, 'name')?.text ?? null, rest: false, optional: true, hasDefault: false };
    case 'forward_parameter':
      return { name: null, rest: true, optional: false, hasDefault: false };
    case 'hash_splat_nil':
      return null; // `**nil`: accepts no keywords, binds nothing
    default:
      return { name: null, rest: false, optional: false, hasDefault: false }; // destructured
  }
}

const paramsOf = (fn) => namedChildrenOf(field(fn, 'parameters')).map(paramRecord).filter(Boolean);

function buildFunctions(root, language, ctx) {
  const out = [];
  for (const fn of namedDescendants(root, [...FUNCTION_TYPES])) {
    const rec = recordHead('Function', language, fn);
    const name = functionName(fn);
    const params = paramsOf(fn);
    const body = field(fn, 'body');
    const { dynamic, classHidden } = definitionSite(fn);
    const ownDynamic = fn.type !== 'lambda' && DYNAMIC_METHODS.has(name) ? 'method_missing' : dynamic;
    Object.assign(rec, {
      name,
      qualifiedName: qualifiedName(fn, ctx),
      isAsync: false,
      isGenerator: false,
      accessor: accessorOf(fn),
      params,
      body: body ? span(body) : null,
      enclosingClass: classHidden ? null : enclosingClassName(fn, ctx),
      enclosingFunction: enclosingFunctionName(fn, ctx),
      dynamic: ownDynamic,
    });
    if (name === null) rec.unresolved.push('name');
    if (params.some((p) => p.name === null)) rec.unresolved.push('params');
    if (classHidden) rec.unresolved.push('enclosingClass', 'qualifiedName');
    out.push(rec);
  }
  return out;
}

// --- Handler (rescue) -------------------------------------------------------------------

function identifierUsed(node, name) {
  if (!name) return false;
  if (node.type === 'identifier' && node.text === name) return true;
  for (let i = 0; i < node.namedChildCount; i++) if (identifierUsed(node.namedChild(i), name)) return true;
  return false;
}

const isRaiseName = (name) => name === 'raise' || name === 'fail';

/** A `raise` / `fail` call or bare identifier, or null. */
function raiseCall(n, ctx) {
  if (n.type === 'identifier' && isRaiseName(n.text) && isMethodCallIdentifier(n, ctx)) return { node: n, args: [] };
  if (n.type === 'call' && !field(n, 'receiver') && isRaiseName(methodNameOf(n))) return { node: n, args: namedChildrenOf(field(n, 'arguments')) };
  return null;
}

/** Simple callee names of calls in `node`, not descending into nested functions. */
function calleeNames(node, ctx, out = []) {
  if (FUNCTION_TYPES.has(node.type)) return out;
  if (node.type === 'call') {
    const m = methodNameOf(node);
    if (m) out.push(m);
  } else if (isMethodCallIdentifier(node, ctx)) out.push(node.text);
  for (let i = 0; i < node.namedChildCount; i++) calleeNames(node.namedChild(i), ctx, out);
  return out;
}

function inEnsure(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'ensure') return true;
    if (FUNCTION_TYPES.has(p.type)) return false;
  }
  return false;
}

function statementKind(s, ctx) {
  switch (s.type) {
    case 'nil':
      return 'pass';
    case 'next':
      return 'continue';
    case 'break':
      return 'break';
    case 'retry':
      return 'retry';
    case 'return': {
      const args = namedChildrenOf(namedChildrenOf(s)[0]);
      if (args.length === 0 || (args.length === 1 && DEFAULT_VALUES.has(squash(args[0].text)))) return 'return-default';
      return 'other';
    }
    default:
      return raiseCall(s, ctx) ? 'raise' : 'other';
  }
}

/** The raises in a handler body: whether each re-raises the handled error, and whether it keeps the cause. */
function raisesIn(body, binding, ctx) {
  const out = [];
  const visit = (n) => {
    if (FUNCTION_TYPES.has(n.type)) return;
    const r = raiseCall(n, ctx);
    if (r) {
      const positional = r.args.filter((a) => a.type !== 'pair');
      const reraise = positional.length === 0 || (positional.length === 1 && positional[0].type === 'identifier' && positional[0].text === binding);
      const dropsCause = r.args.some((a) => a.type === 'pair' && squash(field(a, 'key')?.text ?? '').replace(/:$/, '') === 'cause' && field(a, 'value')?.type === 'nil');
      out.push({ startLine: r.node.startPosition.row + 1, reraise, keepsCause: !dropsCause });
    }
    for (let i = 0; i < n.namedChildCount; i++) visit(n.namedChild(i));
  };
  if (body) visit(body);
  return out;
}

/** Statements a rescue clause protects: its begin / body's statements before the first clause. */
function protectedStatements(container) {
  const out = [];
  for (const c of namedChildrenOf(container)) {
    if (CLAUSES.has(c.type)) break;
    out.push(c);
  }
  return out;
}

const REQUIRES = new Set(['require', 'require_relative', 'autoload', 'load']);

function protectedInfo(stmts, ctx) {
  const tryCalls = [];
  for (const s of stmts) calleeNames(s, ctx, tryCalls);
  const isRequire = (s) => s.type === 'call' && !field(s, 'receiver') && REQUIRES.has(methodNameOf(s));
  return {
    tryCalls,
    tryStatementCount: stmts.length,
    tryImportsOnly: stmts.length > 0 && stmts.every(isRequire),
    tryBody: spanOfRange(stmts[0], stmts[stmts.length - 1]),
  };
}

/** True when the handler rescues every ordinary error; unresolved (null) when its classes can't be read. */
function catchAllOf(bare, types, rec) {
  if (bare || types.some((t) => CATCH_ALL_TYPES.has(t))) return true;
  if (rec.unresolved.includes('caughtTypes')) {
    rec.unresolved.push('catchAll');
    return null;
  }
  return false;
}

function caughtTypesOf(rescue, rec) {
  const list = field(rescue, 'exceptions');
  const types = [];
  for (const e of namedChildrenOf(list)) {
    if (e.type === 'constant' || e.type === 'scope_resolution') types.push(squash(e.text).replace(/^::/, ''));
    else if (!rec.unresolved.includes('caughtTypes')) rec.unresolved.push('caughtTypes'); // `rescue *ERRORS`, `rescue error_class`
  }
  return { types, written: namedChildrenOf(list).length > 0 };
}

function buildHandlers(root, language, ctx) {
  const out = [];
  for (const r of namedDescendants(root, ['rescue', 'rescue_modifier'])) {
    const rec = recordHead('Handler', language, r);
    if (r.type === 'rescue_modifier') {
      const handler = field(r, 'handler');
      const kind = !handler ? 'pass' : DEFAULT_VALUES.has(squash(handler.text)) ? 'return-default' : raiseCall(handler, ctx) ? 'raise' : 'other';
      const protectedNode = field(r, 'body');
      Object.assign(rec, {
        caughtTypes: [],
        bareCatchAll: true,
        catchAll: true,
        binding: null,
        optionalBinding: true,
        statements: [kind],
        hasComment: false,
        commentKinds: [],
        bindingUsed: false,
        ...protectedInfo(protectedNode ? [protectedNode] : [], ctx),
        inCleanup: inEnsure(r),
        modifier: true,
        raises: handler ? raisesIn(handler, null, ctx) : [],
        enclosingFunction: enclosingFunctionName(r, ctx),
      });
      out.push(rec);
      continue;
    }
    const variable = field(r, 'variable');
    const bound = namedChildrenOf(variable)[0] ?? null;
    const binding = bound?.type === 'identifier' ? bound.text : null;
    const body = field(r, 'body');
    const { types, written } = caughtTypesOf(r, rec);
    Object.assign(rec, {
      caughtTypes: types,
      bareCatchAll: !written,
      catchAll: catchAllOf(!written, types, rec),
      binding,
      optionalBinding: !variable,
      statements: namedChildrenOf(body).map((s) => statementKind(s, ctx)),
      hasComment: hasCommentWithin(r),
      commentKinds: commentKinds(commentsWithin(r)),
      bindingUsed: body ? identifierUsed(body, binding) : false,
      ...protectedInfo(r.parent ? protectedStatements(r.parent) : [], ctx),
      inCleanup: inEnsure(r),
      modifier: false,
      raises: raisesIn(body, binding, ctx),
      enclosingFunction: enclosingFunctionName(r, ctx),
    });
    if (variable && binding === null) rec.unresolved.push('binding'); // `rescue => @error`
    out.push(rec);
  }
  return out;
}

// --- Call ---------------------------------------------------------------------------------

/** Name parts of a receiver expression (`a.b(1).c` → ['a', 'b()', 'c']), or null. */
function nameParts(n) {
  switch (n?.type) {
    case 'identifier':
    case 'constant':
    case 'self':
    case 'instance_variable':
    case 'class_variable':
    case 'global_variable':
      return [n.text];
    case 'scope_resolution':
      return [squash(n.text)];
    case 'call': {
      const m = methodNameOf(n);
      const recv = field(n, 'receiver');
      const head = recv ? nameParts(recv) : [];
      return head && m ? [...head, `${m}()`] : null;
    }
    default:
      return null;
  }
}

/** The constant a receiver chain starts with (`User.where(x)` → User), or null. */
function headConstant(receiver) {
  let r = receiver;
  while (r?.type === 'call' && field(r, 'receiver')) r = field(r, 'receiver');
  if (r?.type === 'constant') return r;
  if (r?.type === 'scope_resolution' && /^(?:::)?[A-Z]\w*(?:::[A-Z]\w*)*$/.test(squash(r.text))) return r;
  return null;
}

function argumentRecord(a, ctx) {
  switch (a.type) {
    case 'identifier':
      return isLocal(a, ctx) ? { kind: 'identifier', name: a.text } : { kind: 'call' };
    case 'constant':
    case 'scope_resolution':
      return { kind: 'constant', name: squash(a.text) };
    case 'instance_variable':
    case 'class_variable':
    case 'global_variable':
      return { kind: 'identifier', name: a.text };
    case 'string':
    case 'symbol':
      return a.descendantsOfType('interpolation').length ? { kind: 'template' } : { kind: 'literal' };
    case 'lambda':
    case 'block_argument':
      return { kind: 'function' };
    case 'hash':
    case 'pair':
      return { kind: 'object' };
    case 'array':
      return { kind: 'array' };
    case 'splat_argument':
    case 'hash_splat_argument': {
      const inner = namedChildrenOf(a)[0];
      return inner?.type === 'identifier' ? { kind: 'spread', name: inner.text } : { kind: 'spread' };
    }
    case 'call':
      return { kind: 'call' };
    default:
      return LITERAL_TYPES.has(a.type) ? { kind: 'literal' } : { kind: 'expression' };
  }
}

function callArguments(call, ctx) {
  const out = [];
  let prev = null;
  for (const a of namedChildrenOf(field(call, 'arguments'))) {
    // `f(a, k: 1, j: 2)`: consecutive keyword pairs are one hash argument
    if (!(a.type === 'pair' && prev?.type === 'pair')) out.push(argumentRecord(a, ctx));
    prev = a;
  }
  return out;
}

/** Statements whose value is the container's value: all but rescue / else / ensure clauses. */
function valueStatements(container) {
  if (container.type === 'body_statement' || container.type === 'begin') return protectedStatements(container);
  return namedChildrenOf(container);
}

/** The construct whose value a `then` / `else` clause provides. */
function clauseOwner(clause) {
  let p = clause.parent;
  while (p?.type === 'elsif') p = p.parent;
  if (p?.type === 'when') p = p.parent;
  if (p?.type === 'rescue') p = p.parent;
  return p;
}

/** Where a statement container's value goes. */
function containerPosition(container) {
  const p = container.parent;
  switch (container.type) {
    case 'program':
    case 'ensure':
    case 'do':
      return 'statement';
    case 'block_body':
      return 'returned';
    case 'body_statement':
      if (!p) return 'used';
      if (FUNCTION_TYPES.has(p.type) || BLOCK_TYPES.has(p.type)) return 'returned';
      if (CLASS_TYPES.has(p.type) || p.type === 'singleton_class') return 'statement';
      return 'used';
    case 'then':
    case 'else': {
      const owner = clauseOwner(container);
      if (!owner) return 'used';
      if (STATEMENT_CONTAINERS.has(owner.type) && owner.type !== 'begin') return containerPosition(owner);
      return valuePosition(owner);
    }
    default:
      return valuePosition(container); // begin, parenthesized_statements
  }
}

/** Where an expression's value goes: statement (discarded) | returned | assigned | argument | receiver | used. */
function valuePosition(node) {
  const p = node.parent;
  if (!p) return 'used';
  if (STATEMENT_CONTAINERS.has(p.type)) {
    const stmts = valueStatements(p);
    if (!same(stmts[stmts.length - 1], node)) return 'statement';
    return containerPosition(p);
  }
  if (FUNCTION_TYPES.has(p.type) && same(field(p, 'body'), node)) return 'returned'; // endless `def x = expr`
  switch (p.type) {
    case 'return':
      return 'returned';
    case 'argument_list':
      return p.parent?.type === 'return' || p.parent?.type === 'next' || p.parent?.type === 'break' ? 'returned' : 'argument';
    case 'pair':
      return p.parent?.type === 'argument_list' ? 'argument' : 'used';
    case 'assignment':
    case 'operator_assignment':
      return same(field(p, 'right'), node) ? 'assigned' : 'used';
    case 'right_assignment_list':
      return 'assigned';
    case 'call':
      return same(field(p, 'receiver'), node) ? 'receiver' : 'used';
    case 'rescue_modifier':
    case 'if_modifier':
    case 'unless_modifier':
      return same(field(p, 'condition'), node) ? 'used' : valuePosition(p);
    case 'while_modifier':
    case 'until_modifier':
      return same(field(p, 'body'), node) ? 'statement' : 'used';
    default:
      return 'used';
  }
}

/**
 * Normalised argument lists (blocks left out) of every call in `node`'s
 * chain, first call first (`User.where(a: 1).first` → `(a:1)`), never
 * collapsed to a hash. Searched by rules (e.g. for an `IN (?)` list), never
 * stored.
 */
function chainArgs(node) {
  if (node.type !== 'call') return '';
  let top = node;
  while (top.parent?.type === 'call' && same(field(top.parent, 'receiver'), top)) top = top.parent;
  const out = [];
  for (let c = top; c?.type === 'call'; c = field(c, 'receiver')) {
    const args = field(c, 'arguments');
    if (args) out.push(normaliseWith(args, CHAIN_GRAMMAR, Infinity));
  }
  return out.reverse().join('');
}

function callRecord(node, language, ctx) {
  const isIdent = node.type === 'identifier';
  const m = isIdent ? node.text : methodNameOf(node);
  const recvNode = isIdent ? null : field(node, 'receiver');
  const receiver = recvNode ? nameParts(recvNode) : [];
  const parts = receiver && m ? [...receiver, m] : null;
  const position = valuePosition(node);
  const constant = headConstant(recvNode);
  const receiverConstant = constant ? { specifier: squash(constant.text), nesting: nestingOf(node, ctx) } : null;
  const dynamic = DISPATCH.has(m) ? 'send' : DYNAMIC_BLOCKS.has(m) ? m : DYNAMIC_METHODS.has(m) ? 'method_missing' : dynamicContext(node);
  const block = isIdent ? null : field(node, 'block');
  const blockArg = namedChildrenOf(field(node, 'arguments')).some((a) => a.type === 'block_argument');

  const rec = recordHead('Call', language, node);
  let resolution = parts ? 'name' : 'unresolved';
  let module = null;
  let importedName = null;
  if (dynamic === 'send') resolution = 'unresolved';
  else if (!dynamic && parts && receiverConstant && ctx.resolveModel) {
    const path = ctx.resolveModel(receiverConstant.specifier, receiverConstant.nesting);
    if (typeof path === 'string' && path !== '') {
      resolution = 'resolved';
      module = path;
      importedName = parts.join('.');
    }
  }
  Object.assign(rec, {
    callee: parts ? parts.join('.') : null,
    calleeName: m,
    receiver,
    optional: field(node, 'operator')?.type === '&.',
    isNew: m === 'new',
    args: isIdent ? [] : callArguments(node, ctx),
    chainArgs: chainArgs(node),
    block: block ? 'inline' : blockArg ? 'reference' : null,
    position,
    discarded: position === 'statement',
    awaited: false,
    resolution,
    module,
    importedName,
    receiverConstant,
    dynamic,
    enclosingFunction: enclosingFunctionName(node, ctx),
  });
  if (!parts || dynamic === 'send') rec.unresolved.push('callee');
  if (m === null) rec.unresolved.push('calleeName');
  if (receiver === null) rec.unresolved.push('receiver');
  if (dynamic) rec.unresolved.push('resolution');
  return rec;
}

function buildCalls(root, language, ctx) {
  const out = [];
  for (const n of namedDescendants(root, ['call', 'identifier'])) {
    if (n.type === 'identifier' && !isMethodCallIdentifier(n, ctx)) continue;
    out.push(callRecord(n, language, ctx));
  }
  return out;
}

// --- Loop -------------------------------------------------------------------------------------

function loopRecord(language, node, ctx, fields) {
  const rec = recordHead('Loop', language, node);
  Object.assign(rec, { iterable: null, variable: null, condition: null, awaitEach: false, modifier: false, ...fields, enclosingFunction: enclosingFunctionName(node, ctx) });
  return rec;
}

function buildLoops(root, language, ctx) {
  const out = [];
  for (const n of namedDescendants(root, ['for', 'while', 'until', 'while_modifier', 'until_modifier', 'call'])) {
    if (n.type === 'for') {
      const pattern = field(n, 'pattern');
      const variable = pattern?.type === 'identifier' ? pattern.text : null;
      const body = field(n, 'body');
      const rec = loopRecord(language, n, ctx, { loopKind: 'for', iterable: normalise(namedChildrenOf(field(n, 'value'))[0] ?? null), variable, body: body ? span(body) : null });
      if (variable === null) rec.unresolved.push('variable');
      out.push(rec);
    } else if (n.type !== 'call') {
      const body = field(n, 'body');
      out.push(loopRecord(language, n, ctx, {
        loopKind: n.type.startsWith('while') ? 'while' : 'until',
        condition: normalise(field(n, 'condition')),
        modifier: n.type.endsWith('_modifier'),
        body: body ? span(body) : null,
      }));
    } else {
      const method = methodNameOf(n);
      if (!LOOP_METHODS.has(method)) continue;
      const block = field(n, 'block');
      const blockArg = namedChildrenOf(field(n, 'arguments')).find((a) => a.type === 'block_argument');
      if (!block && !blockArg) continue; // without a block it's a plain call (`list.count`, `x.select`)
      const recv = field(n, 'receiver');
      const first = block ? namedChildrenOf(field(block, 'parameters'))[0] ?? null : null;
      const variable = first?.type === 'identifier' ? first.text : null;
      const blockBody = block ? field(block, 'body') : null;
      const rec = loopRecord(language, n, ctx, {
        loopKind: method,
        iterable: recv ? normalise(recv) : null,
        variable,
        body: block ? span(blockBody ?? block) : null,
      });
      if (!block) rec.unresolved.push('body');
      if (variable === null && method !== 'loop') rec.unresolved.push('variable');
      if (!recv && method !== 'loop') rec.unresolved.push('iterable');
      out.push(rec);
    }
  }
  return out;
}

// --- Branch ---------------------------------------------------------------------------------------

function isPureReader(call) {
  const m = methodNameOf(call);
  if (!m || field(call, 'block')) return false;
  if (namedChildrenOf(field(call, 'arguments')).length > 0) return false;
  if (!field(call, 'receiver')) return false;
  return m.endsWith('?') || PURE_READERS.has(m);
}

function isImpure(n, ctx) {
  if (FUNCTION_TYPES.has(n.type) || BLOCK_TYPES.has(n.type)) return false;
  switch (n.type) {
    case 'call':
      if (!isPureReader(n)) return true;
      return isImpure(field(n, 'receiver'), ctx);
    case 'identifier':
      return isMethodCallIdentifier(n, ctx);
    case 'assignment':
    case 'operator_assignment':
    case 'yield':
    case 'super':
    case 'rescue_modifier':
      return true;
    default:
      for (let i = 0; i < n.namedChildCount; i++) if (isImpure(n.namedChild(i), ctx)) return true;
      return false;
  }
}

const chainEntry = (cond, ctx) => ({ condition: normalise(cond), pure: !cond || !isImpure(cond, ctx), startLine: cond.startPosition.row + 1, endLine: cond.endPosition.row + 1 });

function buildBranches(root, language, ctx) {
  const out = [];
  for (const n of namedDescendants(root, ['if', 'unless', 'if_modifier', 'unless_modifier', 'case'])) {
    const rec = recordHead('Branch', language, n);
    if (n.type === 'case') {
      const value = field(n, 'value');
      const whens = namedChildrenOf(n).filter((c) => c.type === 'when');
      const chain = [];
      for (const w of whens) for (const c of namedChildrenOf(w)) if (c.type === 'pattern') chain.push(chainEntry(c, ctx));
      Object.assign(rec, { branchKind: 'switch', condition: normalise(value), chain, then: null, else: null, hasDefault: namedChildrenOf(n).some((c) => c.type === 'else'), negated: false, modifier: false });
      if (value && isImpure(value, ctx)) rec.unresolved.push('condition');
    } else if (n.type.endsWith('_modifier')) {
      const body = field(n, 'body');
      const chain = [chainEntry(field(n, 'condition'), ctx)];
      Object.assign(rec, { branchKind: 'if', condition: chain[0].condition, chain, then: body ? span(body) : null, else: null, hasDefault: false, negated: n.type === 'unless_modifier', modifier: true });
    } else {
      const chain = [];
      let cur = n;
      let elseNode = null;
      while (cur) {
        chain.push(chainEntry(field(cur, 'condition'), ctx));
        const alt = field(cur, 'alternative');
        if (alt?.type === 'elsif') cur = alt;
        else {
          elseNode = alt;
          cur = null;
        }
      }
      const then = field(n, 'consequence');
      Object.assign(rec, { branchKind: 'if', condition: chain[0].condition, chain, then: then ? span(then) : null, else: elseNode ? span(elseNode) : null, hasDefault: !!elseNode, negated: n.type === 'unless', modifier: false });
    }
    if (rec.chain.some((c) => !c.pure) && !rec.unresolved.includes('condition')) rec.unresolved.push('condition');
    rec.enclosingFunction = enclosingFunctionName(n, ctx);
    out.push(rec);
  }
  return out;
}

// --- Assign and Compare ------------------------------------------------------------------------------

/**
 * Does assigning to `left` call a writer method? `recv.x = …` always does
 * (`attr_writer`, `attr_accessor` or `def x=`); `self[k] = …` may (`[]=`,
 * null); locals, instance / class / global variables and constants don't.
 */
function propertySetterOf(left) {
  if (left.type === 'call') return true;
  if (left.type === 'element_reference') return field(left, 'object')?.type === 'self' ? null : false;
  return false;
}

const BODY_SCOPES = new Set([...DEFINITION_SCOPES, ...BLOCK_TYPES, 'singleton_class']);

function buildAssigns(root, language, ctx) {
  const out = [];
  for (const n of namedDescendants(root, ['assignment', 'operator_assignment'])) {
    const leftNode = field(n, 'left');
    const rightNode = field(n, 'right');
    const pattern = !leftNode || leftNode.type === 'left_assignment_list';
    const fn = nearestAncestor(n, FUNCTION_TYPES);
    const setter = pattern ? false : propertySetterOf(leftNode);
    const rec = recordHead('Assign', language, n);
    Object.assign(rec, {
      operator: n.type === 'operator_assignment' ? (field(n, 'operator')?.text ?? null) : '=',
      declaration: null, // Ruby has no declarations; a first assignment creates the local
      left: pattern ? null : normalise(leftNode),
      right: normalise(rightNode),
      inSetter: accessorOf(fn) === 'set',
      propertySetter: setter ?? false,
      inClassBody: CLASS_TYPES.has(nearestAncestor(n, BODY_SCOPES)?.type),
      enclosingFunction: fn ? qualifiedName(fn, ctx) : null,
    });
    if (pattern || isImpure(leftNode, ctx)) rec.unresolved.push('left');
    if (rightNode && isImpure(rightNode, ctx)) rec.unresolved.push('right');
    if (setter === null) rec.unresolved.push('propertySetter');
    out.push(rec);
  }
  return out;
}

function buildCompares(root, language, ctx) {
  const out = [];
  for (const n of namedDescendants(root, 'binary')) {
    const operator = field(n, 'operator')?.type;
    if (!COMPARE_OPERATORS.has(operator)) continue;
    const left = field(n, 'left');
    const right = field(n, 'right');
    const rec = recordHead('Compare', language, n);
    Object.assign(rec, { operator, left: normalise(left), right: normalise(right), enclosingFunction: enclosingFunctionName(n, ctx) });
    if (!left || isImpure(left, ctx)) rec.unresolved.push('left');
    if (!right || isImpure(right, ctx)) rec.unresolved.push('right');
    out.push(rec);
  }
  return out;
}

// --- security matcher helpers (XLAP-031) ------------------------------------------
//
// The Ruby half of src/shared/security/matcher.js. A `call` node is both a
// method call and member access (`request.referer`); hash arguments
// (`render inline: x`) are the call's options; `"…#{x}"`, backticks, `%x()`,
// `+` and `%` build strings. Blocks are not scopes: they share their method's
// local variables. The matcher keeps the rule logic (sources, sanitisers).

const SECURITY_NODES = Object.freeze({
  calls: new Set(['call']),
  functions: new Set(['method', 'singleton_method', 'lambda']),
  member: 'call',
  memberObject: 'receiver',
  memberName: 'method',
  statementStop: new Set(['body_statement', 'program', 'block_body', 'then', 'else', 'do_block', 'block', 'begin', 'if', 'unless', 'while', 'until']),
});
const SECURITY_LITERALS = new Set([
  'integer', 'float', 'rational', 'complex', 'true', 'false', 'nil', 'simple_symbol', 'hash_key_symbol', 'character',
  'string_array', 'symbol_array', 'regex', 'constant',
]);
/** Ruby calls that keep a value's kind (`"x".freeze`, `x.to_s`). */
const SECURITY_CONVERSIONS = new Set(['freeze', 'to_s', 'to_str', 'to_sym', 'dup', 'strip', 'downcase', 'upcase']);

/** What a call calls: `name` (the method), `receiver` (node or null), `calleeText`, `args` (argument list node). */
function securityCallTarget(call) {
  const method = call.childForFieldName('method');
  if (!method) return null;
  const receiver = call.childForFieldName('receiver');
  return { name: method.text, receiver, calleeText: receiver ? `${receiver.text}.${method.text}` : method.text, args: call.childForFieldName('arguments') };
}

/** Method name and normalised receiver text. */
function securityCalleeParts(call) {
  const method = call.childForFieldName('method');
  if (!method) return null;
  const recv = call.childForFieldName('receiver');
  return { name: method.text, receiver: recv ? shared.normaliseText(recv.text) : null };
}

/** Normalised callee text (`ERB::Util.html_escape`, `params[:id].to_i`), or null. */
function securityCalleeText(call) {
  const m = call.childForFieldName('method');
  if (!m) return null;
  const r = call.childForFieldName('receiver');
  return shared.normaliseText(r ? `${r.text}.${m.text}` : m.text);
}

/** Hash arguments → value node: `inline: x`, `:inline => x`, `"inline" => x`. */
function securityCallOptions(args) {
  const out = new Map();
  for (const a of args) {
    if (a.type !== 'pair') continue;
    const key = a.childForFieldName('key');
    if (key) out.set(shared.stripQuotes(key.text).replace(/^:|:$/g, ''), a.childForFieldName('value'));
  }
  return out;
}

const securityPositional = (args) => args.filter((a) => a.type !== 'keyword_argument' && a.type !== 'pair' && a.type !== 'block_argument');

function securityIsStringy(node) {
  return Boolean(node) && (node.type === 'string' || node.type === 'subshell' || node.type === 'chained_string');
}

/**
 * literal | interpolated | nonliteral, ignoring sources. A name the scope
 * only ever assigns constants counts as a constant, and so does a
 * conditional whose branches both are.
 */
function securityLiteralKind(node, scope = null) {
  if (!node) return 'nonliteral';
  const t = node.type;
  const kindOf = (n) => securityLiteralKind(n, scope);
  if (t === 'parenthesized_expression') return kindOf(node.namedChildren[0]);
  if (t === 'identifier') return scope?.literalNames.has(node.text) ? 'literal' : 'nonliteral';
  if (t === 'ternary_expression' || t === 'conditional_expression') {
    const [, b, c] = node.namedChildren;
    return shared.branchKinds([b, c].map(kindOf));
  }
  return securityRubyKind(node, scope);
}

function securityRubyKind(node, scope) {
  const t = node.type;
  const kindOf = (n) => securityLiteralKind(n, scope);
  if (SECURITY_LITERALS.has(t)) return 'literal';
  if (t === 'string' || t === 'subshell' || t === 'delimited_symbol') return shared.substitutionsAllLiteral(node, kindOf) ? 'literal' : 'interpolated';
  if (t === 'chained_string') return node.namedChildren.every((c) => securityRubyKind(c, scope) === 'literal') ? 'literal' : 'interpolated';
  if (t === 'parenthesized_statements') return node.namedChildren.length === 1 ? kindOf(node.namedChildren[0]) : 'nonliteral';
  if (t === 'conditional') return shared.branchKinds([node.childForFieldName('consequence'), node.childForFieldName('alternative')].map(kindOf));
  if (t === 'binary') {
    const op = node.childForFieldName('operator')?.type;
    if (op === '+' || op === '%') return shared.combineKinds(node.childForFieldName('left'), node.childForFieldName('right'), kindOf, securityIsStringy, op === '%');
    return 'nonliteral';
  }
  if (t === 'array') return shared.branchKinds(node.namedChildren.map(kindOf));
  if (t === 'call') {
    const method = node.childForFieldName('method')?.text;
    const recv = node.childForFieldName('receiver');
    const args = node.childForFieldName('arguments')?.namedChildren ?? [];
    if (recv && SECURITY_CONVERSIONS.has(method) && args.length === 0) return kindOf(recv);
    // `format("…%s", x)`, `sprintf(…)`: interpolated unless every argument is constant.
    if (!recv && (method === 'format' || method === 'sprintf') && args[0] && securityIsStringy(args[0])) return shared.partsKind(args, kindOf);
    // `[a, b].join(" ")`: interpolated unless every part is constant.
    if (recv?.type === 'array' && method === 'join') return kindOf(recv) === 'literal' ? 'literal' : 'interpolated';
  }
  return 'nonliteral';
}

/** [target, value] pairs a method (or, with `isModule`, the file) assigns; a body-less method is its own body. */
function securityScopeAssignments(fn, isModule) {
  return shared.collectAssignments(isModule ? fn : fn.childForFieldName('body') ?? fn, SECURITY_NODES.functions);
}

/** The security matcher's Ruby helpers (XLAP-031). */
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
  sourceParameters: () => new Set(),
  scopeAssignments: securityScopeAssignments,
  boundNames: shared.boundNames,
});

/**
 * The Ruby builders, one per concept kind. A plain mutable object so
 * `concepts()` looks each builder up when asked (and tests can observe that
 * only the requested kind is built).
 */
export const ruby = {
  languages: Object.freeze(['ruby']),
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
