// Extraction spec for SQL (DerekStride/tree-sitter-sql 0.3.13) (FNCPX-002,
// FR-011). See src/worker/parse/extractSymbols.js for how the walker calls
// these hooks.
//
// The grammar is a generic, multi-dialect SQL grammar. It parses DDL (CREATE
// TABLE / VIEW / FUNCTION / PROCEDURE / TYPE / SCHEMA ...) and plain-SQL
// routine bodies (`LANGUAGE sql`), but NOT procedural bodies or
// dialect-only statements: PL/pgSQL or T-SQL `BEGIN ... IF ... END IF ... END`
// blocks and SQLite's `PRAGMA` produce ERROR nodes, so a file containing them
// is marked parse_status = error with the line of the first error (FR-011)
// and yields no symbols (this project's own Schema.ddl is such a file). SQL
// complexity is of limited value (epic 2 §10); the symbols are the main
// output here.
//
// Symbols (raw_symbol.kind):
//   table      create_table
//   view       create_view, create_materialized_view
//   function   create_function and create_procedure (both carry raw_function
//              metrics; a procedure is a routine without a return value)
//   type       create_type
//   module     create_schema
//   Not recorded: indexes, sequences, triggers, policies, ALTER/DROP
//   statements, CTE names, column definitions.
// Names are the bare object name without schema (`s.t` → t), with quoting
// (`"Q"`, `[Q]`, `` `Q` ``) stripped.
//
// is_exported: always true (schema objects are visible to every caller).
// has_doc: a `--` or `/* */` comment immediately precedes the statement.
// param_count: function_argument children of function_arguments.
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1), one per node:
//   keyword_when            each WHEN arm of a CASE expression (ELSE is not
//                            counted)
//   while_statement         procedural WHILE, where the grammar parses it
//   binary_expression       with operator AND / OR (keyword_and, keyword_or)
//
// NESTING (max_nesting, nesting_weight): CASE and WHILE bodies nest one level
// deeper. nesting_weight is the sum over decision points of (level + 1).
//
// COGNITIVE COMPLEXITY (SonarSource spec, applied as the Sonar PL/SQL and
// T-SQL analyzers do for the constructs this grammar exposes):
//   +1 + nesting   CASE (once, not per WHEN), WHILE
//   +1 flat        ELSE of a CASE
//   +1 per run     of identical boolean operators AND / OR (`a AND b AND c`
//                  is one run; parentheses do not break a run)
//   not counted    WHEN arms, JOIN ... ON, WHERE itself, NOT, EXISTS/IN
//                  subqueries, COALESCE/NULLIF, recursion (not detected).
import { operatorOf } from './treeUtils.js';

const BOOLEAN_OPERATORS = new Set(['keyword_and', 'keyword_or']);
const KINDS = Object.freeze({
  create_table: 'table',
  create_view: 'view',
  create_materialized_view: 'view',
  create_function: 'function',
  create_procedure: 'function',
  create_type: 'type',
  create_schema: 'module',
});
const ROUTINES = new Set(['create_function', 'create_procedure']);

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze(['keyword_when', 'while_statement', 'binary_expression']),
  binaryOperators: Object.freeze([...BOOLEAN_OPERATORS]),
});

function stripQuotes(text) {
  return text.replace(/^["`[]|["`\]]$/g, '');
}

/** Object name of a CREATE statement: the `name` of its object_reference, else its first identifier. */
function objectName(node) {
  for (const c of node.namedChildren) {
    if (c.type === 'object_reference') {
      const n = c.childForFieldName('name') ?? c.namedChildren.at(-1);
      return n ? stripQuotes(n.text) : null;
    }
  }
  const named = node.childForFieldName('name') ?? node.namedChildren.find((c) => c.type === 'identifier');
  return named ? stripQuotes(named.text) : null;
}

export const sqlSpec = Object.freeze({
  id: 'sql',
  decisionPoints: DECISION_POINTS,
  conditionFields: new Set(['condition']),
  parenTypes: new Set(['parenthesized_expression']),

  declaration(node) {
    const kind = KINDS[node.type];
    if (!kind) return null;
    const name = objectName(node);
    if (!name) return null;
    return { kind, name, fnNode: ROUTINES.has(node.type) ? node : null };
  },

  isExported() {
    return true;
  },

  hasDoc(node) {
    // CREATE nodes sit inside a `statement`; the comment precedes the statement.
    const holder = node.parent?.type === 'statement' ? node.parent : node;
    const prev = holder.previousNamedSibling;
    return Boolean(prev && prev.type === 'comment');
  },

  paramCount(fnNode) {
    const args = fnNode.namedChildren.find((c) => c.type === 'function_arguments');
    return args ? args.namedChildren.filter((c) => c.type === 'function_argument').length : 0;
  },

  /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
  classify(node) {
    const type = node.type;
    if (type === 'case') return { decision: false, cognitive: 'structural' };
    if (type === 'keyword_when') return { decision: node.parent?.type === 'case', cognitive: null };
    if (type === 'keyword_else') return { decision: false, cognitive: node.parent?.type === 'case' ? 'flat' : null };
    if (type === 'while_statement') return { decision: true, cognitive: 'structural' };
    if (type === 'binary_expression') {
      const op = operatorOf(node);
      return op && BOOLEAN_OPERATORS.has(op) ? { decision: true, cognitive: 'boolean', operator: op } : { decision: false, cognitive: null };
    }
    return { decision: false, cognitive: null };
  },

  booleanOperator(node) {
    if (node.type !== 'binary_expression') return null;
    const op = operatorOf(node);
    return op && BOOLEAN_OPERATORS.has(op) ? op : null;
  },

  isRecursiveCall() {
    return false;
  },
});
