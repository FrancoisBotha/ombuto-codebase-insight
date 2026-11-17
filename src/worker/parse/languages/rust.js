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
//   Not recorded: trait method signatures (function_signature_item), enum
//   variants, struct fields, closures (they count towards the enclosing
//   function's metrics), macro definitions and invocations, `extern` blocks.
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
        if (parentSym?.kind === 'interface') return { kind: 'method', name, fnNode: node };
        const impl = enclosingImpl(node);
        if (impl) return { kind: 'method', name, fnNode: node, qualifier: implTypeName(impl) };
        return { kind: 'function', name, fnNode: node };
      }
      case 'struct_item':
      case 'union_item':
        return { kind: 'struct', name, fnNode: null };
      case 'enum_item':
        return { kind: 'enum', name, fnNode: null };
      case 'trait_item':
        return { kind: 'interface', name, fnNode: null };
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
