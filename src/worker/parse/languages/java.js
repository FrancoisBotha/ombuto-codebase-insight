// Extraction spec for Java (tree-sitter-java 0.23) (FNCPX-002, FR-011).
// See src/worker/parse/extractSymbols.js for how the walker calls these hooks.
//
// Symbols (raw_symbol.kind):
//   class      class_declaration, record_declaration
//   interface  interface_declaration, annotation_type_declaration
//   enum       enum_declaration
//   method     method_declaration with a body, constructor_declaration,
//              compact_constructor_declaration (name = the class name). Methods
//              of anonymous classes are recorded under the enclosing method.
//   Not recorded: abstract/interface method signatures (no body), fields and
//   constants, enum constants, lambdas (they count towards the enclosing
//   method's metrics), local variables.
//
// is_exported: the declaration has the `public` modifier, or it is a member of
// an interface (implicitly public). Package-private and protected members are
// not exported.
// has_doc: the declaration is preceded by a `/** ... */` block comment, or by
// a `///` Markdown doc comment (JEP 467, Java 23) (annotations are part of the
// declaration's modifiers, so they never sit in between).
// param_count: named children of formal_parameters (spread parameters count,
// the explicit receiver parameter does not).
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1), one per node:
//   if_statement            (an `else if` is an if_statement in the parent's
//                            `alternative` field)
//   for_statement, enhanced_for_statement, while_statement, do_statement
//   switch_label            `case ...` labels of both statement and expression
//                            switches, colon or arrow form (`case 2, 3` is one
//                            label); `default` is not counted
//   catch_clause            (a multi-catch `catch (A | B e)` is one clause)
//   ternary_expression
//   binary_expression       with operator && ||
//
// NESTING (max_nesting, nesting_weight): if/else-if, loops, switch, catch and
// ternary bodies nest one level deeper; the condition (and a for's init and
// update) stays at the structure's level; `else`, `else if` and lambdas do
// not add a level. nesting_weight is the sum over decision points of
// (level + 1), so it equals decision_points for flat code.
//
// COGNITIVE COMPLEXITY (SonarSource "Cognitive Complexity", v1.5), computed
// per method including everything nested in it (lambdas and anonymous-class
// methods add a nesting level but no increment):
//   +1 + nesting   if (not else-if), for, for-each, while, do-while, switch
//                  (once, statement or expression form, not per case), catch
//                  (each clause), ternary
//   +1 flat        else, else if, labelled break/continue, each direct
//                  recursive call (f(...) or this.f(...) in method f)
//   +1 per run     of identical boolean operators && or || (`a && b && c` is
//                  one run; a different operator, a `!` or any other node
//                  between them starts a new run; parentheses do not)
//   not counted    switch cases and `yield`, try/finally, unlabelled
//                  break/continue, assert, synchronized.
//   Known limit: a non-if statement used directly as an else branch (`else
//   while (...)`) gets its own structural increment but not the flat +1 for
//   the else.
import { isFieldChildOf, hasChildOfType, operatorOf } from './treeUtils.js';

const STRUCTURAL = new Set([
  'for_statement',
  'enhanced_for_statement',
  'while_statement',
  'do_statement',
  'catch_clause',
  'ternary_expression',
]);
const FUNCTION_NODES = new Set(['lambda_expression', 'method_declaration', 'constructor_declaration', 'compact_constructor_declaration']);
const BOOLEAN_OPERATORS = new Set(['&&', '||']);
const PARAM_SKIP = new Set(['receiver_parameter', 'comment']);

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze([
    'if_statement',
    'for_statement',
    'enhanced_for_statement',
    'while_statement',
    'do_statement',
    'switch_label',
    'catch_clause',
    'ternary_expression',
    'binary_expression',
  ]),
  binaryOperators: Object.freeze([...BOOLEAN_OPERATORS]),
});

const isElseBranch = (node) => isFieldChildOf(node, 'if_statement', 'alternative');

function hasModifier(node, modifier) {
  const mods = node.namedChildren.find((c) => c.type === 'modifiers');
  return Boolean(mods) && hasChildOfType(mods, modifier);
}

export const javaSpec = Object.freeze({
  id: 'java',
  decisionPoints: DECISION_POINTS,
  conditionFields: new Set(['condition', 'init', 'update', 'value', 'parameters', 'type', 'name']),
  conditionTypes: new Set(['catch_formal_parameter']),
  parenTypes: new Set(['parenthesized_expression']),

  declaration(node) {
    const name = node.childForFieldName('name')?.text;
    if (!name) return null;
    switch (node.type) {
      case 'class_declaration':
      case 'record_declaration':
        return { kind: 'class', name, fnNode: null };
      case 'interface_declaration':
      case 'annotation_type_declaration':
        return { kind: 'interface', name, fnNode: null };
      case 'enum_declaration':
        return { kind: 'enum', name, fnNode: null };
      case 'method_declaration':
        return node.childForFieldName('body') ? { kind: 'method', name, fnNode: node } : null;
      case 'constructor_declaration':
      case 'compact_constructor_declaration':
        return { kind: 'method', name, fnNode: node };
      default:
        return null;
    }
  },

  isExported(node, decl, parentSym) {
    return hasModifier(node, 'public') || parentSym?.kind === 'interface';
  },

  hasDoc(node) {
    const prev = node.previousNamedSibling;
    if (!prev) return false;
    if (prev.type === 'block_comment') return prev.text.startsWith('/**');
    return prev.type === 'line_comment' && prev.text.startsWith('///');
  },

  paramCount(fnNode) {
    const params = fnNode.childForFieldName('parameters');
    return params ? params.namedChildren.filter((c) => !PARAM_SKIP.has(c.type)).length : 0;
  },

  /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
  classify(node) {
    const type = node.type;
    if (type === 'if_statement') return { decision: true, cognitive: isElseBranch(node) ? 'elseif' : 'structural' };
    if (STRUCTURAL.has(type)) return { decision: true, cognitive: 'structural' };
    if (type === 'switch_expression') return { decision: false, cognitive: 'structural' };
    if (type === 'switch_label') return { decision: node.child(0)?.type === 'case', cognitive: null };
    if (type === 'binary_expression') {
      const op = operatorOf(node);
      return op && BOOLEAN_OPERATORS.has(op) ? { decision: true, cognitive: 'boolean', operator: op } : { decision: false, cognitive: null };
    }
    if (type === 'break_statement' || type === 'continue_statement') {
      return { decision: false, cognitive: node.namedChildCount > 0 ? 'flat' : null };
    }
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
    if (node.type !== 'method_invocation') return false;
    if (node.childForFieldName('name')?.text !== name) return false;
    const object = node.childForFieldName('object');
    return !object || object.type === 'this';
  },
});
