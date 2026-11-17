// Extraction spec for C# (tree-sitter-c-sharp 0.23) (FNCPX-002, FR-011).
// See src/worker/parse/extractSymbols.js for how the walker calls these hooks.
//
// Symbols (raw_symbol.kind):
//   module     namespace_declaration (block form; nested declarations are
//              qualified under it) and file_scoped_namespace_declaration (a
//              symbol with no children, since its declarations are siblings)
//   class      class_declaration, record_declaration
//   struct     struct_declaration, record_struct_declaration
//   interface  interface_declaration
//   enum       enum_declaration
//   type       delegate_declaration
//   method     method_declaration with a body (block or expression body),
//              constructor_declaration, destructor_declaration,
//              operator_declaration (name "operator<op>")
//   function   local_function_statement (recorded under the enclosing method)
//   Not recorded: interface/abstract method signatures, fields, properties
//   and their accessors, events, indexers, conversion operators, lambdas and
//   anonymous methods (they count towards the enclosing method's metrics).
//
// is_exported: the declaration has the `public` modifier, or it is a member
// of an interface; namespaces are always exported.
// has_doc: a `///` or `/** */` comment immediately precedes the declaration
// (when an attribute list comes first the grammar puts the comment inside
// the declaration, before the modifiers; both places are checked).
// param_count: named children of parameter_list.
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1), one per node:
//   if_statement            (an `else if` is an if_statement in the parent's
//                            `alternative` field)
//   for_statement, foreach_statement, while_statement, do_statement
//   switch_section          `case ...:` sections of a switch statement
//                            (`default:` is not counted)
//   switch_expression_arm   arms of a switch expression, except a bare `_`
//                            discard arm without a `when` guard
//   when_clause             `when` guards on cases and arms (one more each)
//   catch_clause            (each clause, filtered or not)
//   catch_filter_clause     `catch (...) when (...)` (one more)
//   conditional_expression  ternary
//   binary_expression       with operator && || ??
//   assignment_expression   with operator ??=
//
// NESTING (max_nesting, nesting_weight): if/else-if, loops, switch
// (statement and expression), catch and ternary bodies nest one level
// deeper; conditions, for initialisers/updates, foreach ranges, catch
// declarations and filters stay at the structure's level; `else`, `else if`,
// lambdas and local functions do not add a level. nesting_weight is the sum
// over decision points of (level + 1).
//
// COGNITIVE COMPLEXITY (SonarSource "Cognitive Complexity", v1.5), computed
// per method including everything nested in it (lambdas, anonymous methods
// and local functions add a nesting level but no increment):
//   +1 + nesting   if (not else-if), for, foreach, while, do-while, switch
//                  statement or expression (once, not per section/arm), catch
//                  (each clause), ternary
//   +1 flat        else, else if, goto, each direct recursive call (F(...) or
//                  this.F(...) in method F)
//   +1 per run     of identical boolean operators && or || (`a && b && c` is
//                  one run; a different operator, a `!` or any other node
//                  between them starts a new run; parentheses do not)
//   not counted    ??, ??=, ?., `is` patterns, switch sections/arms and
//                  `when` guards, catch filters, try/finally, break/continue,
//                  using/lock/checked blocks.
//   Known limit: a non-if statement used directly as an else branch gets its
//   own structural increment but not the flat +1 for the else.
import { isFieldChildOf, hasChildOfType, operatorOf } from './treeUtils.js';

const STRUCTURAL = new Set([
  'for_statement',
  'foreach_statement',
  'while_statement',
  'do_statement',
  'catch_clause',
  'conditional_expression',
]);
const SWITCHES = new Set(['switch_statement', 'switch_expression']);
const FUNCTION_NODES = new Set([
  'lambda_expression',
  'anonymous_method_expression',
  'local_function_statement',
  'method_declaration',
  'constructor_declaration',
  'destructor_declaration',
  'operator_declaration',
]);
const BOOLEAN_OPERATORS = new Set(['&&', '||']);
const DECISION_BINARY_OPERATORS = new Set(['&&', '||', '??']);
const DOC_PREFIXES = ['///', '/**'];
const LEADING = new Set(['comment', 'attribute_list']);

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze([
    'if_statement',
    'for_statement',
    'foreach_statement',
    'while_statement',
    'do_statement',
    'switch_section',
    'switch_expression_arm',
    'when_clause',
    'catch_clause',
    'catch_filter_clause',
    'conditional_expression',
    'binary_expression',
    'assignment_expression',
  ]),
  binaryOperators: Object.freeze([...DECISION_BINARY_OPERATORS]),
  assignmentOperators: Object.freeze(['??=']),
});

const isElseBranch = (node) => isFieldChildOf(node, 'if_statement', 'alternative');
const isDocComment = (n) => Boolean(n) && n.type === 'comment' && DOC_PREFIXES.some((p) => n.text.startsWith(p));

function hasModifier(node, modifier) {
  return node.namedChildren.some((c) => c.type === 'modifier' && c.text === modifier);
}

/** A switch expression arm is a decision unless it is a bare `_` with no guard. */
function isDecisionArm(arm) {
  const first = arm.firstNamedChild;
  if (!first) return false;
  if (first.type !== 'discard') return true;
  return hasChildOfType(arm, 'when_clause');
}

export const csharpSpec = Object.freeze({
  id: 'c_sharp',
  decisionPoints: DECISION_POINTS,
  conditionFields: new Set(['condition', 'initializer', 'update', 'left', 'right', 'value', 'type', 'parameters', 'returns', 'name']),
  conditionTypes: new Set(['catch_declaration', 'catch_filter_clause']),
  parenTypes: new Set(['parenthesized_expression']),

  declaration(node) {
    const type = node.type;
    if (type === 'operator_declaration') {
      const op = node.childForFieldName('operator');
      return { kind: 'method', name: `operator${op ? op.text : ''}`, fnNode: node };
    }
    const name = node.childForFieldName('name')?.text;
    if (!name) return null;
    switch (type) {
      case 'namespace_declaration':
      case 'file_scoped_namespace_declaration':
        return { kind: 'module', name, fnNode: null };
      case 'class_declaration':
      case 'record_declaration':
        return { kind: 'class', name, fnNode: null };
      case 'struct_declaration':
      case 'record_struct_declaration':
        return { kind: 'struct', name, fnNode: null };
      case 'interface_declaration':
        return { kind: 'interface', name, fnNode: null };
      case 'enum_declaration':
        return { kind: 'enum', name, fnNode: null };
      case 'delegate_declaration':
        return { kind: 'type', name, fnNode: null };
      case 'method_declaration':
        return node.childForFieldName('body') ? { kind: 'method', name, fnNode: node } : null;
      case 'constructor_declaration':
      case 'destructor_declaration':
        return { kind: 'method', name, fnNode: node };
      case 'local_function_statement':
        return { kind: 'function', name, fnNode: node };
      default:
        return null;
    }
  },

  isExported(node, decl, parentSym) {
    if (decl.kind === 'module') return true;
    return hasModifier(node, 'public') || parentSym?.kind === 'interface';
  },

  hasDoc(node) {
    for (const c of node.namedChildren) {
      if (!LEADING.has(c.type)) break;
      if (isDocComment(c)) return true;
    }
    return isDocComment(node.previousNamedSibling);
  },

  paramCount(fnNode) {
    const params = fnNode.childForFieldName('parameters');
    return params ? params.namedChildren.filter((c) => c.type !== 'comment').length : 0;
  },

  /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
  classify(node) {
    const type = node.type;
    if (type === 'if_statement') return { decision: true, cognitive: isElseBranch(node) ? 'elseif' : 'structural' };
    if (STRUCTURAL.has(type)) return { decision: true, cognitive: 'structural' };
    if (SWITCHES.has(type)) return { decision: false, cognitive: 'structural' };
    if (type === 'switch_section') return { decision: node.child(0)?.type === 'case', cognitive: null };
    if (type === 'switch_expression_arm') return { decision: isDecisionArm(node), cognitive: null };
    if (type === 'when_clause' || type === 'catch_filter_clause') return { decision: true, cognitive: null };
    if (type === 'binary_expression') {
      const op = operatorOf(node);
      if (op && BOOLEAN_OPERATORS.has(op)) return { decision: true, cognitive: 'boolean', operator: op };
      return { decision: Boolean(op && DECISION_BINARY_OPERATORS.has(op)), cognitive: null };
    }
    if (type === 'assignment_expression') return { decision: operatorOf(node) === '??=', cognitive: null };
    if (type === 'goto_statement') return { decision: false, cognitive: 'flat' };
    if (FUNCTION_NODES.has(type)) return { decision: false, cognitive: 'function' };
    if (isElseBranch(node)) return { decision: false, cognitive: 'flat' };
    return { decision: false, cognitive: null };
  },

  booleanOperator(node) {
    if (node.type !== 'binary_expression') return null;
    const op = operatorOf(node);
    return op && BOOLEAN_OPERATORS.has(op) ? op : null;
  },

  isRecursiveCall(node, { name }) {
    if (node.type !== 'invocation_expression') return false;
    const callee = node.childForFieldName('function');
    if (!callee) return false;
    if (callee.type === 'identifier') return callee.text === name;
    if (callee.type === 'member_access_expression') {
      return callee.childForFieldName('expression')?.type === 'this' && callee.childForFieldName('name')?.text === name;
    }
    return false;
  },
});
