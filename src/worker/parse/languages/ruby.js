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
//   Not recorded: other blocks (their code counts towards the enclosing
//   method), local variables, attr_* (class members come with RUBY-005),
//   define_method with a computed name or without a literal block.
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
        return n ? { kind: node.type, name: n.name, fnNode: null, qualifiedName: nested(parentSym, n.path) } : null;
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
      default:
        return null;
    }
  },

  isExported(node, decl, owner) {
    if (decl.kind === 'method') return decl.visibility === 'public';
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
