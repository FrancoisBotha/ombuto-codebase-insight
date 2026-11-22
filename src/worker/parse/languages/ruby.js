// Extraction spec for Ruby (tree-sitter-ruby 0.23) (RUBY-002, FR-179).
// See src/worker/parse/extractSymbols.js for how the walker calls these hooks.
//
// Symbols (raw_symbol.kind) and qualified names. Ruby's own notation:
// `::` for namespaces and constants, `#` for instance methods, `.` for
// singleton (class) methods. A class reopened in several files (or twice in
// one file) gives one symbol per definition; they share the qualified name by
// design (Inventory counts Ruby classes and modules by qualified name,
// src/main/queries/symbolQueries.js).
//   module     `module M` (`module A::B` is named B, qualified A::B)
//   class      `class C` (`class Admin::Users` likewise), and `class << self`
//              (named `class << self`, qualified `#<Class:Owner>`, as Ruby
//              prints a singleton class)
//   method     `def x` in a class, module or constant's block → Owner#x;
//              `def self.x` / `def Owner.x` → Owner.x; `def x` inside
//              `class << self` → Owner.x; `define_method(:x) { }` /
//              `define_method("x") do … end` with a literal name and a block
//              → Owner#x (Owner.x for define_singleton_method)
//   function   a top-level `def x` (or one nested in a method); a constant
//              assigned a lambda or proc (`H = ->(x) { … }`, `lambda do … end`,
//              `proc { }`, `Proc.new { }`), its metrics from the lambda / block
//   variable   any other constant assignment `FOO = …` / `Foo::BAR = …` in a
//              class, module or file body → Owner::FOO
//   field      each literal name of a receiverless `attr_reader` /
//              `attr_writer` / `attr_accessor` in a class, module or constant's
//              block → Owner#name (Owner.name inside `class << self`),
//              RUBY-005. One field per name and owner (`attr_reader :x` after
//              `attr_accessor :x` is not a second one); type_text is null (Ruby
//              declares no types); visibility as for instance methods
//              (sections, `private attr_reader :x`); exported when public.
//   Not recorded: other blocks (their code counts towards the enclosing
//   method), local variables, instance variables, define_method with a
//   computed name or without a literal block.
//
// Type references (raw_type_ref, RUBY-005, FR-181) on a class, module or
// `class << self` symbol, target the constant path as written (`Base`,
// `Billing::Base`, `::Base`), each kind and target once:
//   extends    the superclass of `class X < Base`
//   mixin      each constant argument of a receiverless `include` / `extend` /
//              `prepend` statement in the body (also in the modifier forms
//              `include X if y` / `unless`), paren-less or not
//   Not recorded: a superclass or mixin that is not a constant (`Struct.new(…)`,
//   `extend self`, `include Module.new`), mixins inside blocks or methods
//   (`included do … end` is Rails, epic 31). Transform maps extends to an
//   extends edge and mixin to an implements edge (src/worker/transform/typeEdges.js).
//
// visibility (methods only; null elsewhere). Instance methods (including
// methods in `class << self` and define_method) follow, in order of
// precedence: a later `private :x, "y"` / `protected` / `public` call in the
// same body; the `private def x` argument form; the nearest earlier bare
// `private` / `protected` / `public` section in the same class body;
// otherwise public. `initialize`, `initialize_copy`, `initialize_clone`,
// `initialize_dup` and `respond_to_missing?` are always private, as in Ruby.
// Singleton methods (`def self.x`) ignore sections (Ruby does too) and are
// private only through `private_class_method :x` or
// `private_class_method def self.x`. `module_function` is not modelled.
//
// is_exported: Ruby has no export keyword, so public methods and top-level
// classes and modules (not `class << self`). Constants, functions and nested
// classes are not exported.
// has_doc: a contiguous block of `#` comment lines (YARD tags included)
// directly above the definition, or an `=begin … =end` block ending on the
// line above. Magic comments (`# frozen_string_literal: true`, encoding,
// `# rubocop:` directives, a shebang) alone are not documentation; a blank
// line or code between the comment and the definition breaks the block.
// param_count: every parameter (`a, b = 1, *c, d:, **e, &f` is 6); a block's
// or lambda's parameters for define_method and constant lambdas.
//
// CALL SITES (raw_call, RUBY-004 FR-181; the caller rules are in
// src/worker/parse/extractSymbols.js: calls in class bodies and at the top
// level have no caller and are skipped; calls in blocks belong to the method):
//   call     a receiverless call, with or without parentheses or arguments
//            (`apply(a)`, `apply a`, `log "x" if v`). A bare name (`discount`)
//            is a call unless it is a local variable of the enclosing method
//            (or class body / file): a parameter (its own, a block's or a
//            lambda's), an assignment target, a rescue `=> e` or `for`
//            variable, or a pattern binding anywhere in it (order-insensitive,
//            so a variable is never read as a call). A default value
//            (`def m(a = dflt)`) and string interpolation are calls too.
//            `super`, `super(...)` and `super()` are a call named `super`
//            (callEdges.js resolves it to the caller's own name on the
//            ancestors).
//   method   a call with a receiver as written (`self`, `@items`, `item`,
//            `Pricing`, `Shop::Pricing.new`, `super` for a call on super's
//            result); safe navigation `a&.b` is the same as `a.b`. A setter
//            (`self.count = 1`) is `count=`; `self.count += 1` is `count`.
//   new      `Foo.new`, `Foo::Bar.new`, `::Foo.new`, `self.new` and a bare
//            `new`: callee `initialize`, receiver the constant (`self` / none).
//            `new` on any other receiver (`klass.new`) is a plain method call.
//   send / public_send / __send__ with a literal symbol or string first
//   argument record that name as the callee (`send(:apply, 1)` → call apply,
//   `h.send(:volume=)` → method volume= on h); a computed name stays `send`.
//   Not recorded: operators, `[]`, `yield`, `a.()` (no method name).
//
// CONSTANT REFERENCES (RAILS-001, epic 31 FR-184): rubyConstantRefs below
// records every constant read (bare `User`, scoped `Admin::UsersController`,
// top-level `::Foo`, superclasses and include / extend / prepend mixins) with
// the lexical nesting it appears in. src/worker/parse/imports/ruby.js writes
// them to raw_import with kind = 'constant' (the nesting in imported_names);
// the Zeitwerk resolver (epic 31) turns them into edges inside detected Rails
// apps only.
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1), one per node:
//   if, elsif, unless, while, until, for, and the modifier forms if_modifier,
//   unless_modifier, while_modifier, until_modifier
//   when (case arms), in_clause (case-in arms)
//   conditional (ternary), rescue, rescue_modifier
//   binary with && / || / and / or
//
// NESTING (max_nesting, nesting_weight): the bodies of if / unless / loops,
// case, rescue, modifiers and ternaries nest one level deeper; a structure's
// condition (and a case subject, patterns, rescue exception list) stays at
// its level; elsif, else, blocks and lambdas do not add a control level.
//
// COGNITIVE COMPLEXITY (SonarSource "Cognitive Complexity", v1.5), computed
// per method including everything nested in it:
//   +1 + nesting   if, unless, while, until, for, the four modifier forms,
//                  ternary, rescue clause, rescue modifier, case and case-in
//                  (once, not per when / in)
//   +1 flat        elsif; else on if / unless / elsif; each direct recursive
//                  call (`m(...)` or `self.m(...)` in m)
//   +1 per run     of the same boolean operator; `and` counts as `&&` and
//                  `or` as `||`; parentheses do not break a run, `!` / `not`
//                  or a different operator does
//   nesting only   blocks (`do … end` / `{ }` passed to a call) and lambdas
//                  add a nesting level but no increment, as JS callbacks do
//   not counted    when / in arms, case else, rescue's else, ensure, retry,
//                  redo, next, break, in-pattern guards, `||=` / `&&=`.

import { lineOfNode, uniqueRefs } from './typeRefs.js';

const STRUCTURAL = new Set([
  'if',
  'unless',
  'while',
  'until',
  'for',
  'if_modifier',
  'unless_modifier',
  'while_modifier',
  'until_modifier',
  'conditional',
  'rescue',
  'rescue_modifier',
]);
/** Boolean operators, normalised so `and` / `or` continue a `&&` / `||` run. */
const BOOLEAN_OPERATORS = new Map([
  ['&&', '&&'],
  ['and', '&&'],
  ['||', '||'],
  ['or', '||'],
]);
const ELSE_OWNERS = new Set(['if', 'unless', 'elsif']);
const FUNCTION_NODES = new Set(['lambda', 'method', 'singleton_method']);
const BLOCK_NODES = new Set(['block', 'do_block']);
const TYPE_NODES = new Set(['class', 'module', 'singleton_class']);
/** Symbol kinds whose body holds methods: classes, modules and constants (`Point = Struct.new do … end`). */
const METHOD_OWNERS = new Set(['class', 'module', 'variable']);
const VISIBILITIES = new Set(['private', 'protected', 'public']);
const CLASS_VISIBILITIES = new Map([
  ['private_class_method', 'private'],
  ['public_class_method', 'public'],
]);
const ALWAYS_PRIVATE = new Set(['initialize', 'initialize_copy', 'initialize_clone', 'initialize_dup', 'respond_to_missing?']);
const LAMBDA_CALLS = new Set(['lambda', 'proc']);
const ATTR_CALLS = new Set(['attr_reader', 'attr_writer', 'attr_accessor']);
const MIXIN_CALLS = new Set(['include', 'extend', 'prepend']);
const CONSTANT_NODES = new Set(['constant', 'scope_resolution']);
const MODIFIER_NODES = new Set(['if_modifier', 'unless_modifier']);
const DIRECTIVE = /^#\s*(?:!|-\*-|(?:frozen_string_literal|encoding|coding|warn_indent|shareable_constant_value|typed)\s*:|rubocop:)/i;
const SINGLETON_Q = /^#<Class:(.*)>$/;

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze([
    'if',
    'elsif',
    'unless',
    'while',
    'until',
    'for',
    'if_modifier',
    'unless_modifier',
    'while_modifier',
    'until_modifier',
    'when',
    'in_clause',
    'conditional',
    'rescue',
    'rescue_modifier',
    'binary',
  ]),
  binaryOperators: Object.freeze([...BOOLEAN_OPERATORS.keys()]),
});

// --- per-tree caches -----------------------------------------------------------
// Visibility sections and doc comments need a look at siblings or the source
// lines; both are computed once per tree (web-tree-sitter hands out one Tree
// object per parse, shared by all its nodes) instead of once per method.

/** Tree → source lines. */
const linesCache = new WeakMap();
/** Tree → Map<body node id, visibility index of that class body>. */
const bodyCache = new WeakMap();

function sourceLines(node) {
  const tree = node.tree;
  let lines = linesCache.get(tree);
  if (!lines) {
    lines = tree.rootNode.text.split('\n');
    linesCache.set(tree, lines);
  }
  return lines;
}

/** A literal symbol or string's text (`:x`, `:"x"`, `"x"`, `'x'`), or null when it is not literal. */
function literalName(node) {
  if (!node) return null;
  if (node.type === 'simple_symbol') return node.text.slice(1) || null;
  if (node.type === 'string' || node.type === 'delimited_symbol' || node.type === 'bare_symbol' || node.type === 'bare_string') {
    const parts = node.namedChildren;
    if (parts.some((c) => c.type !== 'string_content')) return null;
    const text = parts.map((c) => c.text).join('');
    return text || null;
  }
  return null;
}

/** The method name of a receiverless (or `self.`) call, or null. */
function selfCallName(call) {
  const receiver = call.childForFieldName('receiver');
  if (receiver && receiver.type !== 'self') return null;
  const method = call.childForFieldName('method');
  return method?.type === 'identifier' ? method.text : null;
}

/**
 * Visibility index of one class / module / singleton-class body:
 *   sections  [{ at, vis }] bare `private` / `protected` / `public` markers in order
 *   named     name → [{ at, vis, singleton }] `private :x` style calls in order
 */
function bodyIndex(body) {
  const tree = body.tree;
  let perTree = bodyCache.get(tree);
  if (!perTree) {
    perTree = new Map();
    bodyCache.set(tree, perTree);
  }
  let index = perTree.get(body.id);
  if (index) return index;
  index = { sections: [], named: new Map() };
  for (const stmt of body.namedChildren) {
    const at = stmt.startIndex;
    if (stmt.type === 'identifier' && VISIBILITIES.has(stmt.text)) {
      index.sections.push({ at, vis: stmt.text });
      continue;
    }
    if (stmt.type !== 'call') continue;
    const name = selfCallName(stmt);
    if (!name) continue;
    const instanceVis = VISIBILITIES.has(name) ? name : null;
    const classVis = CLASS_VISIBILITIES.get(name) ?? null;
    if (!instanceVis && !classVis) continue;
    const args = stmt.childForFieldName('arguments');
    if (!args || args.namedChildCount === 0) {
      if (instanceVis) index.sections.push({ at, vis: instanceVis });
      continue;
    }
    for (const arg of args.namedChildren) {
      const target = literalName(arg);
      if (!target) continue;
      const list = index.named.get(target) ?? [];
      list.push({ at, vis: instanceVis ?? classVis, singleton: Boolean(classVis) });
      index.named.set(target, list);
    }
  }
  perTree.set(body.id, index);
  return index;
}

/**
 * Visibility of a method-like declaration at `node` (a method, singleton_method
 * or define_method call) named `name`.
 */
function methodVisibility(node, name, singleton) {
  let stmt = node;
  let explicit = null;
  const args = node.parent;
  if (args?.type === 'argument_list' && args.parent?.type === 'call') {
    const wrapper = selfCallName(args.parent);
    const vis = singleton ? CLASS_VISIBILITIES.get(wrapper) : VISIBILITIES.has(wrapper) ? wrapper : null;
    if (vis) {
      explicit = vis;
      stmt = args.parent;
    }
  }
  let vis = explicit;
  const body = stmt.parent;
  if (body?.type === 'body_statement' && TYPE_NODES.has(body.parent?.type)) {
    const index = bodyIndex(body);
    if (!vis && !singleton) {
      for (const s of index.sections) {
        if (s.at >= stmt.startIndex) break;
        vis = s.vis;
      }
    }
    for (const n of index.named.get(name) ?? []) {
      if (n.at > stmt.startIndex && n.singleton === singleton) vis = n.vis;
    }
  }
  if (!singleton && ALWAYS_PRIVATE.has(name)) return 'private';
  return vis ?? 'public';
}

// --- qualified names ------------------------------------------------------------

/** For a symbol inside `class << X`, the qualified name of X; otherwise null. */
function singletonBase(sym) {
  const m = sym?.qualifiedName ? SINGLETON_Q.exec(sym.qualifiedName) : null;
  return m ? m[1] : null;
}

/** A namespace path (`A::B`, `::Top`) nested under the parent's qualified name. */
function nested(parentSym, path) {
  if (path.startsWith('::')) return path.slice(2);
  return parentSym?.qualifiedName ? `${parentSym.qualifiedName}::${path}` : path;
}

/** The class a singleton-method receiver (`self`, `Foo`, `obj`) refers to, as a qualified name. */
function receiverBase(object, parentSym) {
  const owner = singletonBase(parentSym) ?? parentSym?.qualifiedName ?? null;
  if (!object || object.type === 'self') return owner ?? 'main';
  const text = object.text;
  if (owner && (owner === text || owner.endsWith(`::${text}`))) return owner;
  return text;
}

/** Qualified name and kind of an instance method `name` declared under `parentSym`. */
function instanceMethod(parentSym, name) {
  const base = singletonBase(parentSym);
  if (base !== null) return { kind: 'method', qualifiedName: `${base}.${name}` };
  if (parentSym && METHOD_OWNERS.has(parentSym.kind)) return { kind: 'method', qualifiedName: `${parentSym.qualifiedName}#${name}` };
  return { kind: 'function', qualifiedName: parentSym?.qualifiedName ? `${parentSym.qualifiedName}.${name}` : name };
}

/** The last segment and full text of a class / module / constant name node (`A::B` → B, A::B). */
function constantName(nameNode) {
  if (!nameNode) return null;
  if (nameNode.type === 'constant') return { name: nameNode.text, path: nameNode.text };
  if (nameNode.type === 'scope_resolution') {
    const last = nameNode.childForFieldName('name');
    if (last?.type !== 'constant') return null;
    return { name: last.text, path: nameNode.text };
  }
  return null;
}

/** The function-like node of a constant's value: a lambda, or the block of lambda / proc / Proc.new. */
function lambdaNode(value) {
  if (!value) return null;
  if (value.type === 'lambda') return value;
  if (value.type !== 'call') return null;
  const block = value.childForFieldName('block');
  if (!block) return null;
  const method = value.childForFieldName('method')?.text;
  const receiver = value.childForFieldName('receiver');
  if (!receiver && LAMBDA_CALLS.has(method)) return block;
  if (receiver?.type === 'constant' && receiver.text === 'Proc' && method === 'new') return block;
  return null;
}

// --- class members and type references (RUBY-005) ------------------------------

/** A constant path as written (`Base`, `A::B`, `::Top`), or null for any other expression. */
function constantPath(node) {
  return node && CONSTANT_NODES.has(node.type) ? node.text : null;
}

/** The statements of a class / module / singleton-class body, with modifier forms (`include X if y`) unwrapped. */
function* bodyStatements(node) {
  const body = node.childForFieldName('body');
  if (!body) return;
  for (const stmt of body.namedChildren) {
    yield MODIFIER_NODES.has(stmt.type) ? (stmt.childForFieldName('body') ?? stmt) : stmt;
  }
}

/**
 * Type references of a class, module or `class << self`: the superclass
 * (extends) and every constant argument of a receiverless include / extend /
 * prepend in its body (mixin), in source order, each kind and target once.
 */
function rubyTypeRefs(node) {
  const out = [];
  const superclass = node.childForFieldName('superclass');
  const parent = superclass?.namedChildren[0] ?? null;
  const base = constantPath(parent);
  if (base) out.push({ kind: 'extends', target: base, line: lineOfNode(parent) });
  for (const stmt of bodyStatements(node)) {
    if (stmt.type !== 'call' || stmt.childForFieldName('receiver')) continue;
    if (!MIXIN_CALLS.has(stmt.childForFieldName('method')?.text)) continue;
    for (const arg of stmt.childForFieldName('arguments')?.namedChildren ?? []) {
      const target = constantPath(arg);
      if (target) out.push({ kind: 'mixin', target, line: lineOfNode(arg) });
    }
  }
  return uniqueRefs(out);
}

/**
 * A field for one literal name argument (`:x` / `"x"`) of a receiverless
 * attr_reader / attr_writer / attr_accessor call in a class, module or
 * `class << self` body. The call's visibility is the field's.
 */
function attrFieldDecl(node, parentSym) {
  const args = node.parent;
  const call = args?.parent;
  if (args?.type !== 'argument_list' || call?.type !== 'call' || call.childForFieldName('receiver')) return null;
  if (!ATTR_CALLS.has(call.childForFieldName('method')?.text)) return null;
  if (!parentSym || !(METHOD_OWNERS.has(parentSym.kind) || singletonBase(parentSym) !== null)) return null;
  const name = literalName(node);
  if (!name) return null;
  const { qualifiedName } = instanceMethod(parentSym, name);
  return { kind: 'field', name, fnNode: null, qualifiedName, visibility: methodVisibility(call, name, false) };
}

function defineMethodDecl(node, parentSym) {
  const call = selfCallName(node);
  if (call !== 'define_method' && call !== 'define_singleton_method') return null;
  const block = node.childForFieldName('block');
  const args = node.childForFieldName('arguments');
  if (!block || !args) return null;
  const name = literalName(args.namedChildren[0]);
  if (!name) return null;
  if (!parentSym || !(METHOD_OWNERS.has(parentSym.kind) || singletonBase(parentSym) !== null)) return null;
  if (call === 'define_singleton_method') {
    return { kind: 'method', name, fnNode: block, qualifiedName: `${receiverBase(null, parentSym)}.${name}`, visibility: 'public' };
  }
  const { qualifiedName } = instanceMethod(parentSym, name);
  return { kind: 'method', name, fnNode: block, qualifiedName, visibility: methodVisibility(node, name, false) };
}

// --- call sites (RUBY-004) --------------------------------------------------------

/** Nodes that start a new local-variable scope: their locals are not the enclosing method's. */
const SCOPE_GATES = new Set(['method', 'singleton_method', 'class', 'module', 'singleton_class', 'program']);
const PARAMETER_LISTS = new Set(['method_parameters', 'block_parameters', 'lambda_parameters']);
const ASSIGNMENTS = new Set(['assignment', 'operator_assignment']);
const SEND_METHODS = new Set(['send', 'public_send', '__send__']);
/** Tree → Map<scope node id, Set of local variable names>. */
const localsCache = new WeakMap();

/** Every identifier a binding position (parameters, assignment targets, patterns) binds, into `out`. */
function bindNames(node, out) {
  if (!node || node.type === 'call') return; // `self.a, b = …`: a is a setter call, not a local
  if (node.type === 'identifier') {
    out.add(node.text);
    return;
  }
  if (node.type === 'keyword_pattern') {
    // `in { r: }` binds r; `in { r: Integer => n }` binds n through its value.
    const value = node.childForFieldName('value');
    if (value) bindNames(value, out);
    else {
      const key = node.childForFieldName('key');
      if (key) out.add(key.text.replace(/:$/, ''));
    }
    return;
  }
  const name = node.childForFieldName('name');
  if (name && name.type === 'identifier') {
    // optional / keyword / splat / block parameters: the name, never the default value.
    out.add(name.text);
    return;
  }
  for (const c of node.namedChildren) bindNames(c, out);
}

/**
 * Local variable names of a scope (a method body, a class body, the file):
 * parameters (its own and its blocks' and lambdas'), assignment targets,
 * rescue variables, `for` variables and pattern bindings anywhere in it,
 * except inside nested scopes. Order-insensitive on purpose: a name assigned
 * anywhere in the method is never read as a call.
 */
function localsOf(scope) {
  const tree = scope.tree;
  let perTree = localsCache.get(tree);
  if (!perTree) {
    perTree = new Map();
    localsCache.set(tree, perTree);
  }
  let names = perTree.get(scope.id);
  if (names) return names;
  names = new Set();
  const visit = (node) => {
    for (const c of node.namedChildren) {
      if (SCOPE_GATES.has(c.type)) continue;
      if (PARAMETER_LISTS.has(c.type)) bindNames(c, names);
      else if (ASSIGNMENTS.has(c.type)) {
        const left = c.childForFieldName('left');
        if (left && left.type !== 'call') bindNames(left, names);
      } else if (c.type === 'exception_variable') bindNames(c, names);
      else if (c.type === 'for') bindNames(c.childForFieldName('pattern'), names);
      else if (c.type === 'in_clause') bindNames(c.childForFieldName('pattern'), names);
      visit(c);
    }
  };
  if (scope.type === 'method' || scope.type === 'singleton_method') bindNames(scope.childForFieldName('parameters'), names);
  visit(scope);
  perTree.set(scope.id, names);
  return names;
}

function scopeOf(node) {
  let p = node.parent;
  while (p && !SCOPE_GATES.has(p.type)) p = p.parent;
  return p;
}

const sameNode = (a, b) => Boolean(a && b) && a.startIndex === b.startIndex && a.endIndex === b.endIndex && a.type === b.type;

/** A bare identifier that reads as a receiverless, argument-less call (`discount`), or null for a local variable or a name in a non-value position. */
function bareCall(node) {
  const p = node.parent;
  if (!p) return null;
  switch (p.type) {
    case 'call':
      if (sameNode(p.childForFieldName('method'), node)) return null; // the call records itself
      break;
    case 'method':
    case 'singleton_method':
    case 'alias':
    case 'undef':
    case 'setter':
    case 'exception_variable':
      return null;
    default:
      if (PARAMETER_LISTS.has(p.type) || p.type.endsWith('_parameter')) {
        if (!sameNode(p.childForFieldName('value'), node)) return null;
      }
      if (ASSIGNMENTS.has(p.type) && sameNode(p.childForFieldName('left'), node)) return null;
  }
  const scope = scopeOf(node);
  if (!scope || localsOf(scope).has(node.text)) return null;
  if (node.text === 'new') return { calleeName: 'initialize', receiver: null, kind: 'new', nameNode: node };
  return { calleeName: node.text, receiver: null, kind: 'call', nameNode: node };
}

/**
 * The call site at `node` (RUBY-004, FR-181), or null. See CALL SITES in the
 * header for what is recorded.
 */
function callSite(node) {
  switch (node.type) {
    case 'identifier':
      return bareCall(node);
    case 'super': {
      const p = node.parent;
      if (p?.type === 'call' && sameNode(p.childForFieldName('method'), node)) return null; // `super(...)`: the call records it
      return { calleeName: 'super', receiver: null, kind: 'call', nameNode: node };
    }
    case 'call':
      break;
    default:
      return null;
  }
  const method = node.childForFieldName('method');
  if (!method) return null; // `a.()`
  const receiver = node.childForFieldName('receiver');
  if (method.type === 'super') return { calleeName: 'super', receiver: null, kind: 'call', nameNode: method };
  if (method.type !== 'identifier' && method.type !== 'constant') return null;
  const recv = receiver ? receiver.text : null;
  const name = method.text;
  if (name === 'new' && (!receiver || receiver.type === 'self' || receiver.type === 'constant' || receiver.type === 'scope_resolution')) {
    return { calleeName: 'initialize', receiver: recv, kind: 'new', nameNode: method };
  }
  if (SEND_METHODS.has(name)) {
    const target = literalName(node.childForFieldName('arguments')?.namedChildren[0]);
    if (target) return { calleeName: target, receiver: recv, kind: recv === null ? 'call' : 'method', nameNode: method };
  }
  const p = node.parent;
  const setter = p?.type === 'assignment' && sameNode(p.childForFieldName('left'), node);
  return { calleeName: setter ? `${name}=` : name, receiver: recv, kind: recv === null ? 'call' : 'method', nameNode: method };
}

// --- constant references (RAILS-001) ----------------------------------------------

/** Whether a constant / scope_resolution node is a plain constant path (`A`, `A::B`, `::A::B`). */
function isConstantPath(node) {
  if (node.type === 'constant') return true;
  if (node.type !== 'scope_resolution' || node.childForFieldName('name')?.type !== 'constant') return false;
  const scope = node.childForFieldName('scope');
  return !scope || isConstantPath(scope);
}

/** Whether a constant path at `node` is a reference rather than a name being defined or a method being called. */
function isConstantReference(node) {
  const p = node.parent;
  if (!p) return true;
  if (p.type === 'scope_resolution' && sameNode(p.childForFieldName('name'), node)) return false; // `obj.class::LIMIT`
  if ((p.type === 'class' || p.type === 'module') && sameNode(p.childForFieldName('name'), node)) return false;
  if (p.type === 'assignment' && sameNode(p.childForFieldName('left'), node)) return false;
  if (p.type === 'operator_assignment' && sameNode(p.childForFieldName('left'), node)) return false;
  if (p.type === 'call' && sameNode(p.childForFieldName('method'), node)) return false; // `Integer("3")`
  return true;
}

/** The lexical qualified name a class / module opens, given the enclosing nesting (innermost first). */
function lexicalName(nameNode, nesting) {
  const text = nameNode.text.replace(/\s+/g, '');
  if (text.startsWith('::')) return text.slice(2);
  return nesting.length > 0 ? `${nesting[0]}::${text}` : text;
}

/**
 * Constant references of a parsed Ruby file (RAILS-001, epic 31 FR-184), in
 * document order. Each is { specifier, nesting, line }:
 *   specifier  the constant path as written, whitespace removed: bare (`User`),
 *              scoped (`Admin::UsersController`, `Foo::BAR`) or top-level
 *              (`::Foo`); only the whole path, never its inner segments
 *   nesting    Ruby's Module.nesting at the reference, innermost first, as
 *              lexical qualified names: inside `module Admin; class Users`
 *              ['Admin::Users', 'Admin']; inside a compact `class Admin::Users`
 *              only ['Admin::Users'] (Admin is not searched, as in Ruby); a
 *              `class ::Top` name is absolute; [] at the top level. A
 *              superclass is evaluated outside its class (`module Admin; class
 *              X < Base` → Base in ['Admin']); mixins (`include` / `extend` /
 *              `prepend`) and everything in the body are inside it.
 *              `class << self` does not change the nesting.
 * Recorded wherever a constant is read: expressions, receivers (`User.find`),
 * superclasses, mixins, rescue lists, patterns, `class << Foo`, default values.
 * Not recorded: the name a class / module defines, a constant assignment's
 * target (`FOO = 1`, `Foo::BAR = 1`), a constant used as a method name
 * (`Integer("3")`), and a path whose base is not a constant
 * (`obj.class::LIMIT`). Each specifier and nesting pair is recorded once per
 * file, at its first line.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Array<{specifier: string, nesting: string[], line: number}>}
 */
export function rubyConstantRefs(root) {
  const out = [];
  const seen = new Set();
  const stack = [{ node: root, nesting: [] }];
  while (stack.length > 0) {
    const { node, nesting } = stack.pop();
    const push = (children, n) => {
      for (let i = children.length - 1; i >= 0; i--) if (children[i]) stack.push({ node: children[i], nesting: n });
    };
    if (node.type === 'class' || node.type === 'module') {
      const nameNode = node.childForFieldName('name');
      const inner = nameNode ? [lexicalName(nameNode, nesting), ...nesting] : nesting;
      // Children in order; the superclass (and anything before the body) stays in the outer nesting.
      const body = node.childForFieldName('body');
      const kids = node.namedChildren.filter((c) => !sameNode(c, nameNode));
      for (let i = kids.length - 1; i >= 0; i--) {
        stack.push({ node: kids[i], nesting: sameNode(kids[i], body) ? inner : nesting });
      }
      continue;
    }
    if (CONSTANT_NODES.has(node.type) && isConstantPath(node)) {
      if (isConstantReference(node)) {
        const specifier = node.text.replace(/\s+/g, '');
        const key = `${specifier}\0${nesting.join('\0')}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push({ specifier, nesting, line: node.startPosition.row + 1 });
        }
      }
      continue;
    }
    push(node.namedChildren, nesting);
  }
  return out;
}

export const rubySpec = Object.freeze({
  id: 'ruby',
  decisionPoints: DECISION_POINTS,
  conditionFields: new Set(['condition', 'value', 'pattern', 'guard', 'exceptions', 'variable']),
  parenTypes: new Set(['parenthesized_statements']),

  declaration(node, parentSym) {
    switch (node.type) {
      case 'method': {
        const name = node.childForFieldName('name')?.text;
        if (!name) return null;
        const { kind, qualifiedName } = instanceMethod(parentSym, name);
        return { kind, name, fnNode: node, qualifiedName, visibility: kind === 'method' ? methodVisibility(node, name, false) : null };
      }
      case 'singleton_method': {
        const name = node.childForFieldName('name')?.text;
        if (!name) return null;
        const base = receiverBase(node.childForFieldName('object'), parentSym);
        return { kind: 'method', name, fnNode: node, qualifiedName: `${base}.${name}`, visibility: methodVisibility(node, name, true) };
      }
      case 'class':
      case 'module': {
        const n = constantName(node.childForFieldName('name'));
        return n ? { kind: node.type, name: n.name, fnNode: null, qualifiedName: nested(parentSym, n.path), typeRefs: rubyTypeRefs(node) } : null;
      }
      case 'singleton_class': {
        const value = node.childForFieldName('value');
        if (!value) return null;
        return {
          kind: 'class',
          name: `class << ${value.text}`,
          fnNode: null,
          qualifiedName: `#<Class:${receiverBase(value, parentSym)}>`,
          singleton: true,
          typeRefs: rubyTypeRefs(node),
        };
      }
      case 'assignment': {
        if (parentSym && (parentSym.kind === 'method' || parentSym.kind === 'function')) return null;
        const n = constantName(node.childForFieldName('left'));
        if (!n) return null;
        const fnNode = lambdaNode(node.childForFieldName('right'));
        return { kind: fnNode ? 'function' : 'variable', name: n.name, fnNode, qualifiedName: nested(parentSym, n.path) };
      }
      case 'call':
        return defineMethodDecl(node, parentSym);
      case 'simple_symbol':
      case 'string':
        return attrFieldDecl(node, parentSym);
      default:
        return null;
    }
  },

  callSite,

  isExported(node, decl, owner) {
    if (decl.kind === 'method' || decl.kind === 'field') return decl.visibility === 'public';
    if (decl.kind === 'class' || decl.kind === 'module') return owner === null && !decl.singleton;
    return false;
  },

  hasDoc(node) {
    const lines = sourceLines(node);
    let row = node.startPosition.row - 1;
    if (row < 0) return false;
    if (lines[row].trim() === '=end') {
      for (let r = row - 1; r >= 0; r--) if (lines[r].startsWith('=begin')) return true;
      return false;
    }
    let doc = false;
    for (; row >= 0; row--) {
      const t = lines[row].trim();
      if (!t.startsWith('#')) break;
      if (!DIRECTIVE.test(t)) doc = true;
    }
    return doc;
  },

  paramCount(fnNode) {
    const params = fnNode.childForFieldName('parameters');
    if (!params) return 0;
    let n = 0;
    for (const c of params.namedChildren) if (c.type !== 'comment') n++;
    return n;
  },

  /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
  classify(node) {
    const type = node.type;
    if (STRUCTURAL.has(type)) return { decision: true, cognitive: 'structural' };
    switch (type) {
      case 'case':
      case 'case_match':
        return { decision: false, cognitive: 'structural' };
      case 'elsif':
        return { decision: true, cognitive: 'elseif' };
      case 'when':
      case 'in_clause':
        return { decision: true, cognitive: null };
      case 'else':
        return { decision: false, cognitive: ELSE_OWNERS.has(node.parent?.type) ? 'flat' : null };
      case 'binary': {
        const op = rubySpec.booleanOperator(node);
        return op ? { decision: true, cognitive: 'boolean', operator: op } : { decision: false, cognitive: null };
      }
      default:
        break;
    }
    if (FUNCTION_NODES.has(type)) return { decision: false, cognitive: 'function' };
    if (BLOCK_NODES.has(type) && node.parent?.type === 'call') return { decision: false, cognitive: 'function' };
    return { decision: false, cognitive: null };
  },

  booleanOperator(node) {
    if (node.type !== 'binary') return null;
    const op = node.childForFieldName('operator')?.type;
    return op ? (BOOLEAN_OPERATORS.get(op) ?? null) : null;
  },

  isRecursiveCall(node, { name, kind }) {
    if (node.type !== 'call' || (kind !== 'method' && kind !== 'function')) return false;
    return selfCallName(node) === name;
  },
});
