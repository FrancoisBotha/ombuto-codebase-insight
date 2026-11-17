// Extraction spec for Python (tree-sitter-python 0.25) (FNCPX-001, FR-011).
// See src/worker/parse/extractSymbols.js for how the walker calls these hooks.
//
// Symbols (raw_symbol.kind):
//   function   function_definition at module level or nested in a function
//              (decorators are transparent; the symbol's lines are the def's)
//   method     function_definition directly inside a class body
//   class      class_definition
//   variable   module-level `name = value` assignment
//   type       type_alias_statement (`type X = ...`)
//   Not recorded: lambdas (they count towards the enclosing function's
//   metrics), imports, attribute or tuple assignments.
//
// is_exported: a module-level definition whose name does not start with `_`
// (methods are never exported themselves; `__all__` is not consulted).
// has_doc: the first statement of the body is a string (a docstring).
// param_count: named children of `parameters` except `*`, `/` separators;
// a method's leading `self` / `cls` is not counted.
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1), one per node:
//   if_statement, elif_clause
//   for_statement, while_statement
//   except_clause, except_group_clause
//   conditional_expression   (`a if c else b`)
//   boolean_operator         (`and`, `or`)
//   case_clause              (match statement arms)
//   for_in_clause, if_clause (comprehension loops and filters)
//
// NESTING (max_nesting, nesting_weight): if/elif, loops, match, except and
// conditional-expression bodies nest one level deeper; a structure's
// condition stays at its level; `else`, `elif` and nested functions/lambdas
// do not add a level. nesting_weight is the sum over decision points of
// (level + 1), so it equals decision_points for flat code.
//
// COGNITIVE COMPLEXITY (SonarSource "Cognitive Complexity", v1.5), computed
// per function including everything nested in it (lambdas and nested
// functions add a nesting level but no increment):
//   +1 + nesting   if, for, while, except, conditional expression, match
//                  (once, not per case)
//   +1 flat        elif, else (on if, for, while or try), each direct
//                  recursive call (f(...) in f, self.m(...) in method m)
//   +1 per run     of identical boolean operators `and` / `or` (`a and b
//                  and c` is one run; a different operator, a `not` or any
//                  other node between them starts a new run; parentheses
//                  do not)
//   not counted    comprehension clauses, case clauses, finally, assert,
//                  break/continue (Python has no labelled jumps).

const STRUCTURAL = new Set([
  'if_statement',
  'for_statement',
  'while_statement',
  'except_clause',
  'except_group_clause',
  'conditional_expression',
]);
const BOOLEAN_OPERATORS = new Set(['and', 'or']);
const PARAM_SEPARATORS = new Set(['keyword_separator', 'positional_separator', 'comment']);

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze([
    'if_statement',
    'elif_clause',
    'for_statement',
    'while_statement',
    'except_clause',
    'except_group_clause',
    'conditional_expression',
    'boolean_operator',
    'case_clause',
    'for_in_clause',
    'if_clause',
  ]),
  binaryOperators: Object.freeze([...BOOLEAN_OPERATORS]),
});

function isModuleLevel(node) {
  const p = node.parent;
  if (!p) return false;
  if (p.type === 'module') return true;
  if (p.type === 'decorated_definition' || p.type === 'expression_statement') return p.parent?.type === 'module';
  return false;
}

function operatorOf(node) {
  return node.childForFieldName('operator')?.type ?? null;
}

export const pythonSpec = Object.freeze({
  id: 'python',
  decisionPoints: DECISION_POINTS,
  conditionFields: new Set(['condition', 'subject', 'value', 'left', 'right', 'alias']),
  parenTypes: new Set(['parenthesized_expression']),

  declaration(node, parentSym) {
    switch (node.type) {
      case 'function_definition': {
        const name = node.childForFieldName('name')?.text;
        if (!name) return null;
        return { kind: parentSym?.kind === 'class' ? 'method' : 'function', name, fnNode: node };
      }
      case 'class_definition': {
        const name = node.childForFieldName('name')?.text;
        return name ? { kind: 'class', name, fnNode: null } : null;
      }
      case 'assignment': {
        if (!isModuleLevel(node)) return null;
        const left = node.childForFieldName('left');
        return left?.type === 'identifier' ? { kind: 'variable', name: left.text, fnNode: null } : null;
      }
      case 'type_alias_statement': {
        const name = node.childForFieldName('left')?.text;
        return name ? { kind: 'type', name, fnNode: null } : null;
      }
      default:
        return null;
    }
  },

  isExported(node, decl) {
    return isModuleLevel(node) && !decl.name.startsWith('_');
  },

  hasDoc(node) {
    const body = node.childForFieldName('body');
    const first = body?.firstNamedChild;
    return Boolean(first && first.type === 'expression_statement' && first.firstNamedChild?.type === 'string');
  },

  paramCount(fnNode, kind) {
    const params = fnNode.childForFieldName('parameters');
    if (!params) return 0;
    const named = params.namedChildren.filter((c) => !PARAM_SEPARATORS.has(c.type));
    if (kind === 'method' && named.length > 0 && named[0].type === 'identifier' && (named[0].text === 'self' || named[0].text === 'cls')) {
      named.shift();
    }
    return named.length;
  },

  /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
  classify(node) {
    const type = node.type;
    if (STRUCTURAL.has(type)) return { decision: true, cognitive: 'structural' };
    if (type === 'elif_clause') return { decision: true, cognitive: 'elseif' };
    if (type === 'else_clause') return { decision: false, cognitive: 'flat' };
    if (type === 'match_statement') return { decision: false, cognitive: 'structural' };
    if (type === 'case_clause' || type === 'for_in_clause' || type === 'if_clause') return { decision: true, cognitive: null };
    if (type === 'boolean_operator') {
      const op = operatorOf(node);
      return op && BOOLEAN_OPERATORS.has(op) ? { decision: true, cognitive: 'boolean', operator: op } : { decision: false, cognitive: null };
    }
    if (type === 'lambda' || type === 'function_definition') return { decision: false, cognitive: 'function' };
    return { decision: false, cognitive: null };
  },

  booleanOperator(node) {
    if (node.type !== 'boolean_operator') return null;
    const op = operatorOf(node);
    return op && BOOLEAN_OPERATORS.has(op) ? op : null;
  },

  isRecursiveCall(node, { name, kind }) {
    if (node.type !== 'call') return false;
    const callee = node.childForFieldName('function');
    if (!callee) return false;
    if (callee.type === 'identifier') return callee.text === name;
    if (kind === 'method' && callee.type === 'attribute') {
      const object = callee.childForFieldName('object')?.text;
      return (object === 'self' || object === 'cls') && callee.childForFieldName('attribute')?.text === name;
    }
    return false;
  },
});
