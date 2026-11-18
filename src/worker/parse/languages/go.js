// Extraction spec for Go (tree-sitter-go 0.25) (FNCPX-002, FR-011).
// See src/worker/parse/extractSymbols.js for how the walker calls these hooks.
//
// Symbols (raw_symbol.kind):
//   function   function_declaration
//   method     method_declaration; qualified as <ReceiverType>.<name>
//              (pointer and generic receivers are reduced to the base type)
//   struct     type_spec whose type is a struct_type
//   interface  type_spec whose type is an interface_type
//   type       any other type_spec, and type_alias (`type ID = int`)
//   variable   package-level const_spec / var_spec (the first name of a
//              multi-name spec such as `var y, z = 2, 3`)
//   Not recorded: interface method elements, struct fields, function
//   literals (they count towards the enclosing function's metrics), local
//   variables, imports.
//
// is_exported: the name starts with an upper-case letter (Go's rule).
// has_doc: a comment immediately precedes the declaration, or precedes a
// grouped `type ( ... )` / `var ( ... )` / `const ( ... )` block whose first
// spec this is. As in go/doc, the comment must end on the line directly above
// (no blank line in between) and must not trail code on its own line.
// param_count: one per declared name in parameter_list (`a, b int` is two;
// an unnamed `func(int, string)` parameter counts one per type).
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1), one per node:
//   if_statement            (an `else if` is an if_statement in the parent's
//                            `alternative` field)
//   for_statement           (all forms: three-clause, condition-only, range,
//                            infinite)
//   expression_case         `case` in a switch (`case 1, 2:` is one case)
//   type_case               `case` in a type switch
//   communication_case      `case` in a select
//                            (default_case is never counted)
//   binary_expression       with operator && ||
//
// NESTING (max_nesting, nesting_weight): if/else-if, for, switch, type switch
// and select bodies nest one level deeper; conditions, for clauses, range
// clauses and switch subjects stay at the structure's level; `else`, `else if`
// and function literals do not add a level. nesting_weight is the sum over
// decision points of (level + 1).
//
// COGNITIVE COMPLEXITY (SonarSource "Cognitive Complexity", v1.5), computed
// per function including everything nested in it (function literals add a
// nesting level but no increment):
//   +1 + nesting   if (not else-if), for (every form), switch, type switch,
//                  select (once each, not per case)
//   +1 flat        else, else if, labelled break/continue/goto, each direct
//                  recursive call (f(...) in f, r.m(...) in method m with
//                  receiver r)
//   +1 per run     of identical boolean operators && or || (`a && b && c` is
//                  one run; a different operator, a `!` or any other node
//                  between them starts a new run; parentheses do not)
//   not counted    cases, defer, go statements, unlabelled break/continue,
//                  fallthrough.
//   Known limit: a non-if statement used directly as an else branch is not
//   possible in Go (else bodies are blocks), so the else rule is exact here.
import { isFieldChildOf, countFieldChildren, operatorOf } from './treeUtils.js';

const SWITCHES = new Set(['expression_switch_statement', 'type_switch_statement', 'select_statement']);
const CASES = new Set(['expression_case', 'type_case', 'communication_case']);
const BOOLEAN_OPERATORS = new Set(['&&', '||']);
const SPEC_WRAPPERS = new Set(['type_declaration', 'var_declaration', 'const_declaration', 'var_spec_list', 'const_spec_list']);

/**
 * True when `comment` is a doc comment for `decl`: it ends on the line directly
 * above `decl` and is not a trailing comment after other code on its line.
 */
function isLeadingComment(comment, decl) {
  if (comment.endPosition.row !== decl.startPosition.row - 1) return false;
  const before = comment.previousSibling;
  return !before || before.endPosition.row < comment.startPosition.row;
}
const PARAM_NODES = new Set(['parameter_declaration', 'variadic_parameter_declaration']);
const JUMPS = new Set(['break_statement', 'continue_statement', 'goto_statement']);

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze([
    'if_statement',
    'for_statement',
    'expression_case',
    'type_case',
    'communication_case',
    'binary_expression',
  ]),
  binaryOperators: Object.freeze([...BOOLEAN_OPERATORS]),
});

const isElseBranch = (node) => isFieldChildOf(node, 'if_statement', 'alternative');

/** True when the spec sits at package level (directly or through a grouped declaration). */
function isPackageLevel(node) {
  let cur = node.parent;
  while (cur && SPEC_WRAPPERS.has(cur.type)) cur = cur.parent;
  return cur?.type === 'source_file';
}

/** Base type name of a receiver: `*Point` → Point, `List[T]` → List. */
function receiverTypeName(fnNode) {
  const recv = fnNode.childForFieldName('receiver')?.namedChildren.find((c) => c.type === 'parameter_declaration');
  let t = recv?.childForFieldName('type') ?? null;
  while (t && (t.type === 'pointer_type' || t.type === 'generic_type')) {
    t = t.type === 'pointer_type' ? t.firstNamedChild : t.childForFieldName('type');
  }
  return t ? t.text : null;
}

/** Name of the receiver variable (`p` in `func (p *Point) Scale`), or null. */
function receiverName(fnNode) {
  const recv = fnNode.childForFieldName('receiver')?.namedChildren.find((c) => c.type === 'parameter_declaration');
  return recv?.childForFieldName('name')?.text ?? null;
}

export const goSpec = Object.freeze({
  id: 'go',
  decisionPoints: DECISION_POINTS,
  conditionFields: new Set(['condition', 'initializer', 'value', 'alias', 'communication', 'parameters', 'result']),
  conditionTypes: new Set(['for_clause', 'range_clause']),
  parenTypes: new Set(['parenthesized_expression']),

  declaration(node) {
    switch (node.type) {
      case 'function_declaration': {
        const name = node.childForFieldName('name')?.text;
        return name ? { kind: 'function', name, fnNode: node } : null;
      }
      case 'method_declaration': {
        const name = node.childForFieldName('name')?.text;
        if (!name) return null;
        return { kind: 'method', name, fnNode: node, qualifier: receiverTypeName(node) };
      }
      case 'type_spec': {
        const name = node.childForFieldName('name')?.text;
        if (!name) return null;
        const t = node.childForFieldName('type')?.type;
        const kind = t === 'struct_type' ? 'struct' : t === 'interface_type' ? 'interface' : 'type';
        return { kind, name, fnNode: null };
      }
      case 'type_alias': {
        const name = node.childForFieldName('name')?.text;
        return name ? { kind: 'type', name, fnNode: null } : null;
      }
      case 'const_spec':
      case 'var_spec': {
        if (!isPackageLevel(node)) return null;
        const name = node.childForFieldName('name')?.text;
        return name ? { kind: 'variable', name, fnNode: null } : null;
      }
      default:
        return null;
    }
  },

  isExported(node, decl) {
    return /^\p{Lu}/u.test(decl.name);
  },

  hasDoc(node) {
    let cur = node;
    for (;;) {
      const prev = cur.previousNamedSibling;
      if (prev) return prev.type === 'comment' && isLeadingComment(prev, cur);
      const p = cur.parent;
      if (!p || !SPEC_WRAPPERS.has(p.type)) return false;
      cur = p;
    }
  },

  paramCount(fnNode) {
    const params = fnNode.childForFieldName('parameters');
    if (!params) return 0;
    let n = 0;
    for (const p of params.namedChildren) {
      if (!PARAM_NODES.has(p.type)) continue;
      n += Math.max(1, countFieldChildren(p, 'name'));
    }
    return n;
  },

  /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
  classify(node) {
    const type = node.type;
    if (type === 'if_statement') return { decision: true, cognitive: isElseBranch(node) ? 'elseif' : 'structural' };
    if (type === 'for_statement') return { decision: true, cognitive: 'structural' };
    if (SWITCHES.has(type)) return { decision: false, cognitive: 'structural' };
    if (CASES.has(type)) return { decision: true, cognitive: null };
    if (type === 'binary_expression') {
      const op = operatorOf(node);
      return op && BOOLEAN_OPERATORS.has(op) ? { decision: true, cognitive: 'boolean', operator: op } : { decision: false, cognitive: null };
    }
    if (JUMPS.has(type)) return { decision: false, cognitive: node.namedChildCount > 0 ? 'flat' : null };
    if (type === 'func_literal') return { decision: false, cognitive: 'function' };
    if (isElseBranch(node)) return { decision: false, cognitive: 'flat' };
    return { decision: false, cognitive: null };
  },

  booleanOperator(node) {
    if (node.type !== 'binary_expression') return null;
    const op = operatorOf(node);
    return op && BOOLEAN_OPERATORS.has(op) ? op : null;
  },

  isRecursiveCall(node, { name, kind, fnNode }) {
    if (node.type !== 'call_expression') return false;
    const callee = node.childForFieldName('function');
    if (!callee) return false;
    if (callee.type === 'identifier') return kind === 'function' && callee.text === name;
    if (kind === 'method' && callee.type === 'selector_expression' && fnNode) {
      const operand = callee.childForFieldName('operand');
      return callee.childForFieldName('field')?.text === name && operand?.type === 'identifier' && operand.text === receiverName(fnNode);
    }
    return false;
  },
});
