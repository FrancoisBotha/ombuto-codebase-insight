// Extraction spec for Rust (tree-sitter-rust 0.24) (FNCPX-002, FR-011).
// See src/worker/parse/extractSymbols.js for how the walker calls these hooks.
//
// Symbols (raw_symbol.kind):
//   function   function_item at module level or nested in a function
//   method     function_item inside an `impl` block (qualified as
//              <Type>.<name>; the impl block itself is not a symbol) or inside
//              a trait (a default method, qualified under the trait)
//   struct     struct_item, union_item
//   enum       enum_item
//   interface  trait_item
//   type       type_item (`type Id = u32;`)
//   variable   const_item, static_item
//   module     mod_item (inline `mod x { }` and `mod x;`)
//   field      a named field of a struct or union (CDIAG-004)
//   Not recorded: trait method signatures (function_signature_item), enum
//   variants and their fields, tuple-struct fields (`struct M(pub f64)`, no
//   names), closures (they count towards the enclosing function's metrics),
//   macro definitions and invocations, `extern` blocks.
//
// visibility (struct fields, methods and functions (DEADC-006); null for types):
// plain `pub` is public; a restricted `pub(crate)` / `pub(super)` /
// `pub(in path)` is package; none is private. Methods of a trait or of an
// `impl Trait for Type` block are public (through the trait).
// type_text, as written: a field's type; a function's or method's return
// type (null when it returns `()` implicitly).
// Type references (raw_type_ref), owned by the symbol (CDIAG-004, FR-109):
//   implements   `impl Trait for Type`, on Type's symbol when Type is declared
//                in the same file and scope (impl blocks are not symbols; see
//                ownerRefs in extractSymbols.js); otherwise not recorded
//   extends      each supertrait of a trait (`trait A: B + fmt::Debug`)
//   field_type   every named type inside a field's type
//   return_type  every named type inside a function's or method's return type
// Trait targets are written without type arguments (`From<T>` → From) and
// keep their path (`fmt::Display`). Primitives, Self, common std types
// (RUST_BUILTIN_TYPES: String, Vec, Option, Result, Box, HashMap, ...) and
// type parameters in scope are not references.
//
// CALL SITES (raw_call, CALLG-002 FR-128; the caller rules are in
// src/worker/parse/extractSymbols.js: const / static initialisers have no
// caller and are skipped, closures belong to the enclosing function, a nested
// fn item is its own caller):
//   call         call_expression on an identifier (`f()`, also tuple-struct
//                and enum-variant constructors such as `Point(1, 2)`,
//                `Some(x)`; nothing is guessed from the name); no receiver
//   method       call_expression on a field expression (`self.repo.find()`):
//                callee the field, receiver the value as written (`self`,
//                `self.repo`, `items.iter()`); and on a path (`Type::func`,
//                `Self::check`, `crate::config::load`): callee the last
//                segment, receiver the path before it (`Item`, `Self`,
//                `crate::config`, `Vec::<i32>`). Turbofish arguments on the
//                callee itself (`x.parse::<i32>()`) are dropped
//   new          Rust has no constructors: a struct expression (`Item { .. }`,
//                `Self { .. }`, `models::Point { .. }` → receiver models) is
//                recorded as `new`; `Item::new()` is a path call (method)
//   await        a call or method call that is the operand of `.await`; the
//                receiver is kept
//   Not recorded: macro invocations (`println!`, `vec!`; calls inside a
//   macro's token tree are not parsed), calls whose callee has no name
//   (`(self.cb)()`, `f()()` for the outer call).
//
// is_exported: the item has a plain `pub` visibility modifier (`pub(crate)`
// and `pub(super)` are not exported), or it is a trait member, or it is a
// method of an `impl Trait for Type` block (public through the trait).
// has_doc: an outer doc comment (`///` or `/** */`) immediately precedes the
// item, attributes (`#[...]`) in between are skipped.
// param_count: named children of `parameters` except `self`.
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1), one per node:
//   if_expression           (`if`, `if let`; an `else if` is an if_expression
//                            inside an else_clause)
//   while_expression        (`while`, `while let`)
//   for_expression, loop_expression
//   match_arm               each arm except a bare `_` with no guard
//   match_pattern           with an `if` guard (one more per guard)
//   try_expression          the `?` operator (an early-return branch)
//   binary_expression       with operator && ||
//
// NESTING (max_nesting, nesting_weight): if/else-if, loops, match and arm
// bodies nest one level deeper; conditions, `for` iterables, match subjects
// and patterns stay at the structure's level; `else`, `else if` and closures
// do not add a level. nesting_weight is the sum over decision points of
// (level + 1).
//
// COGNITIVE COMPLEXITY (SonarSource "Cognitive Complexity", v1.5), computed
// per function including everything nested in it (closures and nested fn
// items add a nesting level but no increment):
//   +1 + nesting   if / if let (not else-if), while / while let, for, loop,
//                  match (once, not per arm)
//   +1 flat        else, else if, labelled break/continue, each direct
//                  recursive call (f(...) in f, self.m(...) or Self::m(...) in
//                  method m)
//   +1 per run     of identical boolean operators && or || (`a && b && c` is
//                  one run; a different operator, a `!` or any other node
//                  between them starts a new run; parentheses do not)
//   not counted    `?` (decision point only), match arms and guards, `let
//                  else`, unlabelled break/continue, unsafe/async blocks,
//                  `return`.
import { previousNamedSiblingSkipping, hasChildOfType, operatorOf } from './treeUtils.js';
import { namedTypeRefs, heritageRef, uniqueRefs, typeParamsInScope } from './typeRefs.js';

const STRUCTURAL = new Set(['while_expression', 'for_expression', 'loop_expression']);
const BOOLEAN_OPERATORS = new Set(['&&', '||']);
const PARAM_SKIP = new Set(['self_parameter', 'attribute_item', 'comment']);
const DOC_SKIP = new Set(['attribute_item']);

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze([
    'if_expression',
    'while_expression',
    'for_expression',
    'loop_expression',
    'match_arm',
    'match_pattern',
    'try_expression',
    'binary_expression',
  ]),
  binaryOperators: Object.freeze([...BOOLEAN_OPERATORS]),
});

/** The impl_item holding a function_item (function → declaration_list → impl_item), or null. */
function enclosingImpl(node) {
  const list = node.parent;
  const impl = list?.type === 'declaration_list' ? list.parent : null;
  return impl?.type === 'impl_item' ? impl : null;
}

/** `Point` for `impl Point`, `impl Shape for Point`, `impl<T> Vec<T>`. */
function implTypeName(impl) {
  const t = impl.childForFieldName('type');
  if (!t) return null;
  if (t.type === 'generic_type') return t.childForFieldName('type')?.text ?? t.text;
  if (t.type === 'reference_type') return t.childForFieldName('type')?.text ?? t.text;
  return t.text;
}

function hasPub(node) {
  return node.namedChildren.some((c) => c.type === 'visibility_modifier' && c.text === 'pub');
}

// --- struct members and type references (CDIAG-004) --------------------------

/** Self and common std types: never repo types. */
export const RUST_BUILTIN_TYPES = new Set([
  'Self', 'String', 'str', 'Vec', 'VecDeque', 'Option', 'Result', 'Box', 'Rc', 'Arc', 'Weak', 'Cell', 'RefCell',
  'Mutex', 'RwLock', 'HashMap', 'HashSet', 'BTreeMap', 'BTreeSet', 'BinaryHeap', 'Cow', 'PhantomData', 'Pin',
  'Duration', 'PathBuf', 'Path', 'OsString',
]);
const TYPE_NAMES = new Set(['type_identifier', 'scoped_type_identifier']);
const RUST_TYPES = {
  names: TYPE_NAMES,
  generic: (n) => (n.type === 'generic_type'
    ? { head: n.childForFieldName('type'), args: n.namedChildren.filter((c) => c.type === 'type_arguments') }
    : null),
  builtins: RUST_BUILTIN_TYPES,
};

/** public (plain pub) | package (pub(crate) etc.) | private (none). */
function rustVisibility(node) {
  const vis = node.namedChildren.find((c) => c.type === 'visibility_modifier');
  if (!vis) return 'private';
  return vis.text === 'pub' ? 'public' : 'package';
}

/** Type parameter names declared on a node (`struct S<T>`, `impl<T>`, `fn f<T>`). */
function declaredTypeParams(n) {
  const params = n.childForFieldName('type_parameters');
  if (!params) return [];
  const names = [];
  for (const p of params.namedChildren) {
    if (p.type === 'type_identifier') names.push(p.text);
    else {
      const name = p.childForFieldName('name') ?? p.namedChildren.find((c) => c.type === 'type_identifier');
      if (name && name.type === 'type_identifier') names.push(name.text);
    }
  }
  return names;
}

const typeRefsOf = (typeNode, kind, at) => namedTypeRefs(typeNode, kind, RUST_TYPES, typeParamsInScope(at, declaredTypeParams));

/** extends references for a trait's supertraits. */
function supertraitRefs(trait) {
  const bounds = trait.childForFieldName('bounds');
  const refs = (bounds?.namedChildren ?? [])
    .filter((b) => TYPE_NAMES.has(b.type) || b.type === 'generic_type')
    .map((b) => heritageRef('extends', b, RUST_TYPES));
  return uniqueRefs(refs);
}

/** A named field of a struct or union. */
function fieldDecl(node, name) {
  const item = node.parent?.parent;
  if (node.parent?.type !== 'field_declaration_list' || (item?.type !== 'struct_item' && item?.type !== 'union_item')) return null;
  const type = node.childForFieldName('type');
  return {
    kind: 'field',
    name,
    fnNode: null,
    visibility: rustVisibility(node),
    typeText: type ? type.text : null,
    typeRefs: typeRefsOf(type, 'field_type', node),
  };
}

/** Return type text and references of a function_item. */
function returnOf(node) {
  const type = node.childForFieldName('return_type');
  return { typeText: type ? type.text : null, typeRefs: typeRefsOf(type, 'return_type', node) };
}

// --- call sites (CALLG-002) ----------------------------------------------------

/** { calleeName, receiver, nameNode } for a `path::name` node, or null. */
function pathCallee(n) {
  const name = n.childForFieldName('name');
  if (!name) return null;
  const path = n.childForFieldName('path');
  return { calleeName: name.text, receiver: path ? path.text : null, nameNode: name };
}

/** { calleeName, receiver, nameNode } for a called expression, or null when it has no name. */
function calledName(fn) {
  if (fn?.type === 'generic_function') fn = fn.childForFieldName('function');
  if (fn?.type === 'identifier') return { calleeName: fn.text, receiver: null, nameNode: fn };
  if (fn?.type === 'scoped_identifier') return pathCallee(fn);
  if (fn?.type === 'field_expression') {
    const field = fn.childForFieldName('field');
    const value = fn.childForFieldName('value');
    return field && value && field.type === 'field_identifier' ? { calleeName: field.text, receiver: value.text, nameNode: field } : null;
  }
  return null;
}

/** { calleeName, receiver, nameNode } for the name of a struct expression, or null. */
function structName(name) {
  if (name?.type === 'generic_type_with_turbofish' || name?.type === 'generic_type') name = name.childForFieldName('type');
  if (name?.type === 'type_identifier') return { calleeName: name.text, receiver: null, nameNode: name };
  if (name?.type === 'scoped_type_identifier') return pathCallee(name);
  return null;
}

/** The call site at `node`, or null. */
function callSite(node) {
  if (node.type === 'struct_expression') {
    const callee = structName(node.childForFieldName('name'));
    return callee ? { ...callee, kind: 'new' } : null;
  }
  if (node.type !== 'call_expression') return null;
  const callee = calledName(node.childForFieldName('function'));
  if (!callee) return null;
  const kind = node.parent?.type === 'await_expression' ? 'await' : callee.receiver === null ? 'call' : 'method';
  return { ...callee, kind };
}

export const rustSpec = Object.freeze({
  id: 'rust',
  decisionPoints: DECISION_POINTS,
  conditionFields: new Set(['condition', 'value', 'pattern', 'parameters', 'return_type', 'name', 'type']),
  parenTypes: new Set(['parenthesized_expression']),

  declaration(node, parentSym) {
    const name = node.childForFieldName('name')?.text;
    if (!name) return null;
    switch (node.type) {
      case 'function_item': {
        if (parentSym?.kind === 'interface') return { kind: 'method', name, fnNode: node, visibility: 'public', ...returnOf(node) };
        const impl = enclosingImpl(node);
        if (impl) {
          const visibility = impl.childForFieldName('trait') ? 'public' : rustVisibility(node);
          return { kind: 'method', name, fnNode: node, qualifier: implTypeName(impl), visibility, ...returnOf(node) };
        }
        return { kind: 'function', name, fnNode: node, visibility: rustVisibility(node), ...returnOf(node) };
      }
      case 'field_declaration':
        return fieldDecl(node, name);
      case 'struct_item':
      case 'union_item':
        return { kind: 'struct', name, fnNode: null };
      case 'enum_item':
        return { kind: 'enum', name, fnNode: null };
      case 'trait_item':
        return { kind: 'interface', name, fnNode: null, typeRefs: supertraitRefs(node) };
      case 'type_item':
        return { kind: 'type', name, fnNode: null };
      case 'const_item':
      case 'static_item':
        return { kind: 'variable', name, fnNode: null };
      case 'mod_item':
        return { kind: 'module', name, fnNode: null };
      default:
        return null;
    }
  },

  /** `impl Trait for Type` adds implements Trait to Type (the impl block is not a symbol). */
  ownerRefs(node) {
    if (node.type !== 'impl_item') return null;
    const trait = node.childForFieldName('trait');
    const owner = trait ? implTypeName(node) : null;
    if (!owner) return null;
    return { owner, refs: [{ ...heritageRef('implements', trait, RUST_TYPES), line: node.startPosition.row + 1 }] };
  },

  callSite,

  isExported(node, decl, parentSym) {
    if (hasPub(node)) return true;
    if (parentSym?.kind === 'interface') return true;
    const impl = decl.kind === 'method' ? enclosingImpl(node) : null;
    return Boolean(impl && impl.childForFieldName('trait'));
  },

  hasDoc(node) {
    const prev = previousNamedSiblingSkipping(node, DOC_SKIP);
    if (!prev || (prev.type !== 'line_comment' && prev.type !== 'block_comment')) return false;
    return Boolean(prev.childForFieldName('doc')) && !prev.childForFieldName('inner');
  },

  paramCount(fnNode) {
    const params = fnNode.childForFieldName('parameters');
    return params ? params.namedChildren.filter((c) => !PARAM_SKIP.has(c.type)).length : 0;
  },

  /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
  classify(node) {
    const type = node.type;
    if (type === 'if_expression') return { decision: true, cognitive: node.parent?.type === 'else_clause' ? 'elseif' : 'structural' };
    if (type === 'else_clause') return { decision: false, cognitive: node.firstNamedChild?.type === 'if_expression' ? null : 'flat' };
    if (STRUCTURAL.has(type)) return { decision: true, cognitive: 'structural' };
    if (type === 'match_expression') return { decision: false, cognitive: 'structural' };
    if (type === 'match_arm') {
      const pattern = node.childForFieldName('pattern');
      return { decision: Boolean(pattern && pattern.namedChildCount > 0), cognitive: null };
    }
    if (type === 'match_pattern') return { decision: Boolean(node.childForFieldName('condition')), cognitive: null };
    if (type === 'try_expression') return { decision: true, cognitive: null };
    if (type === 'binary_expression') {
      const op = operatorOf(node);
      return op && BOOLEAN_OPERATORS.has(op) ? { decision: true, cognitive: 'boolean', operator: op } : { decision: false, cognitive: null };
    }
    if (type === 'break_expression' || type === 'continue_expression') {
      return { decision: false, cognitive: hasChildOfType(node, 'label') ? 'flat' : null };
    }
    if (type === 'closure_expression' || type === 'function_item') return { decision: false, cognitive: 'function' };
    return { decision: false, cognitive: null };
  },

  booleanOperator(node) {
    if (node.type !== 'binary_expression') return null;
    const op = operatorOf(node);
    return op && BOOLEAN_OPERATORS.has(op) ? op : null;
  },

  isRecursiveCall(node, { name, kind }) {
    if (node.type !== 'call_expression') return false;
    const callee = node.childForFieldName('function');
    if (!callee) return false;
    if (callee.type === 'identifier') return callee.text === name;
    if (kind !== 'method') return false;
    if (callee.type === 'field_expression') {
      return callee.childForFieldName('value')?.type === 'self' && callee.childForFieldName('field')?.text === name;
    }
    if (callee.type === 'scoped_identifier') {
      return callee.childForFieldName('path')?.text === 'Self' && callee.childForFieldName('name')?.text === name;
    }
    return false;
  },
});
