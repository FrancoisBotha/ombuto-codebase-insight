// Extraction spec for JavaScript, TypeScript and TSX (FNCPX-001, FR-011).
//
// The three grammars (tree-sitter-javascript 0.25, tree-sitter-typescript
// 0.23 `typescript` and `tsx`) share node names for everything this spec
// looks at, so one spec serves all three; `createJavaScriptSpec(id)` just
// stamps the language id. See src/worker/parse/extractSymbols.js for how the
// walker calls these hooks.
//
// Symbols (raw_symbol.kind):
//   function   function_declaration, generator_function_declaration, a
//              variable_declarator whose value is a function/arrow/generator
//              expression, and `export default <anonymous function>` (name
//              "default")
//   class      class_declaration, abstract_class_declaration, a declarator
//              whose value is a class expression, `export default class {}`
//   method     method_definition (class or object literal), a class field or
//              object pair whose value is a function/arrow expression
//   interface  interface_declaration (TS)
//   type       type_alias_declaration (TS)
//   enum       enum_declaration (TS)
//   module     internal_module (`namespace X {}`) and module (`declare module 'x'`)
//   variable   top-level variable_declarator with a non-function value
//   Not recorded: anonymous callbacks (they count towards the enclosing
//   function's metrics), interface method signatures, overload signatures,
//   destructuring declarators.
//
// is_exported: the declaration (or the lexical declaration holding it) is the
// child of an export_statement. Class and object members are never exported
// themselves. `export { a as b }` re-exports and CommonJS `module.exports`
// are not detected.
// has_doc: the statement is preceded by a `/** ... */` comment (decorators in
// between are skipped).
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1), one per node:
//   if_statement            (an `else if` is a nested if_statement)
//   for_statement, for_in_statement (for-in and for-of), while_statement,
//   do_statement
//   switch_case             (not switch_default)
//   catch_clause
//   ternary_expression
//   binary_expression       with operator && || ??
//   augmented_assignment_expression with operator &&= ||= ??=
//
// NESTING (max_nesting, nesting_weight): if/else-if, loops, switch, catch and
// ternary bodies nest one level deeper; the condition of a structure stays at
// the structure's level; `else`, `else if` and nested functions do not add a
// level. nesting_weight is the sum over decision points of (level + 1), so it
// equals decision_points for flat code.
//
// COGNITIVE COMPLEXITY (SonarSource "Cognitive Complexity", v1.5), computed
// per function including everything nested in it (callbacks and nested named
// functions add a nesting level but no increment):
//   +1 + nesting   if (not else-if), for, for-in/of, while, do-while, switch
//                  (once, not per case), catch, ternary
//   +1 flat        else, else if, labelled break/continue, each direct
//                  recursive call (f(...) in f, this.m(...) in method m)
//   +1 per run     of identical boolean operators && or || (`a && b && c` is
//                  one run; a different operator, a `!` or any other node
//                  between them starts a new run; parentheses do not)
//   not counted    ??, &&= ||= ??=, switch cases, try/finally, optional
//                  chaining, unlabelled break/continue.

const FUNCTION_NODES = new Set([
  'function_declaration',
  'generator_function_declaration',
  'function_expression',
  'function', // older grammar name for function_expression
  'generator_function',
  'arrow_function',
  'method_definition',
]);
const CLASS_NODES = new Set(['class_declaration', 'abstract_class_declaration', 'class']);

const STRUCTURAL = new Set([
  'for_statement',
  'for_in_statement',
  'while_statement',
  'do_statement',
  'catch_clause',
  'ternary_expression',
]);

const BOOLEAN_OPERATORS = new Set(['&&', '||']);
const DECISION_BINARY_OPERATORS = new Set(['&&', '||', '??']);
const DECISION_ASSIGNMENT_OPERATORS = new Set(['&&=', '||=', '??=']);

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze([
    'if_statement',
    'for_statement',
    'for_in_statement',
    'while_statement',
    'do_statement',
    'switch_case',
    'catch_clause',
    'ternary_expression',
    'binary_expression',
    'augmented_assignment_expression',
  ]),
  binaryOperators: Object.freeze([...DECISION_BINARY_OPERATORS]),
  assignmentOperators: Object.freeze([...DECISION_ASSIGNMENT_OPERATORS]),
});

/** Wrappers the extractor climbs through when deciding whether a declaration is exported or documented. */
const DECLARATION_WRAPPERS = new Set(['variable_declarator', 'lexical_declaration', 'variable_declaration']);

const isFunctionLike = (node) => Boolean(node) && FUNCTION_NODES.has(node.type);
const isClassLike = (node) => Boolean(node) && CLASS_NODES.has(node.type);

function nameText(node) {
  if (!node) return null;
  if (node.type === 'string') return node.text.replace(/^['"`]|['"`]$/g, '');
  return node.text;
}

/** True for a declarator directly under the program (possibly via export). */
function isTopLevelDeclarator(node) {
  const decl = node.parent;
  const holder = decl?.parent;
  if (!holder) return false;
  if (holder.type === 'program') return true;
  return holder.type === 'export_statement' && holder.parent?.type === 'program';
}

function operatorOf(node) {
  return node.childForFieldName('operator')?.type ?? null;
}

export function createJavaScriptSpec(id) {
  return Object.freeze({
    id,
    decisionPoints: DECISION_POINTS,
    conditionFields: new Set(['condition', 'value', 'left', 'right', 'initializer', 'increment', 'parameter', 'label']),
    parenTypes: new Set(['parenthesized_expression']),

    /**
     * @returns {{kind: string, name: string, fnNode: import('web-tree-sitter').Node|null}|null}
     */
    declaration(node) {
      switch (node.type) {
        case 'function_declaration':
        case 'generator_function_declaration': {
          const name = nameText(node.childForFieldName('name'));
          return name ? { kind: 'function', name, fnNode: node } : null;
        }
        case 'class_declaration':
        case 'abstract_class_declaration': {
          const name = nameText(node.childForFieldName('name'));
          return name ? { kind: 'class', name, fnNode: null } : null;
        }
        case 'method_definition': {
          const name = nameText(node.childForFieldName('name'));
          return name ? { kind: 'method', name, fnNode: node } : null;
        }
        case 'field_definition':
        case 'public_field_definition': {
          const value = node.childForFieldName('value');
          if (!isFunctionLike(value)) return null;
          const name = nameText(node.childForFieldName('property') ?? node.childForFieldName('name'));
          return name ? { kind: 'method', name, fnNode: value } : null;
        }
        case 'pair': {
          const value = node.childForFieldName('value');
          if (!isFunctionLike(value)) return null;
          const key = node.childForFieldName('key');
          if (!key || (key.type !== 'property_identifier' && key.type !== 'string')) return null;
          return { kind: 'method', name: nameText(key), fnNode: value };
        }
        case 'variable_declarator': {
          const nameNode = node.childForFieldName('name');
          if (!nameNode || nameNode.type !== 'identifier') return null;
          const value = node.childForFieldName('value');
          if (isFunctionLike(value)) return { kind: 'function', name: nameNode.text, fnNode: value };
          if (isClassLike(value)) return { kind: 'class', name: nameNode.text, fnNode: null };
          return isTopLevelDeclarator(node) ? { kind: 'variable', name: nameNode.text, fnNode: null } : null;
        }
        case 'interface_declaration':
          return { kind: 'interface', name: nameText(node.childForFieldName('name')), fnNode: null };
        case 'type_alias_declaration':
          return { kind: 'type', name: nameText(node.childForFieldName('name')), fnNode: null };
        case 'enum_declaration':
          return { kind: 'enum', name: nameText(node.childForFieldName('name')), fnNode: null };
        case 'internal_module':
        case 'module': {
          const name = nameText(node.childForFieldName('name'));
          return name ? { kind: 'module', name, fnNode: null } : null;
        }
        case 'export_statement': {
          // `export default function () {}` / `export default class {}`
          const value = node.childForFieldName('value');
          if (isFunctionLike(value)) return { kind: 'function', name: 'default', fnNode: value };
          if (isClassLike(value)) return { kind: 'class', name: 'default', fnNode: null };
          return null;
        }
        default:
          return null;
      }
    },

    isExported(node) {
      if (node.type === 'export_statement') return true;
      let cur = node;
      while (cur.parent) {
        const p = cur.parent;
        if (p.type === 'export_statement') return true;
        if (!DECLARATION_WRAPPERS.has(p.type)) return false;
        cur = p;
      }
      return false;
    },

    hasDoc(node) {
      let cur = node;
      while (cur.parent && (DECLARATION_WRAPPERS.has(cur.parent.type) || cur.parent.type === 'export_statement')) cur = cur.parent;
      let prev = cur.previousNamedSibling;
      while (prev && prev.type === 'decorator') prev = prev.previousNamedSibling;
      return Boolean(prev && prev.type === 'comment' && prev.text.startsWith('/**'));
    },

    paramCount(fnNode) {
      const params = fnNode.childForFieldName('parameters');
      if (params) return params.namedChildren.filter((c) => c.type !== 'comment').length;
      return fnNode.childForFieldName('parameter') ? 1 : 0;
    },

    /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
    classify(node) {
      const type = node.type;
      if (type === 'if_statement') {
        return { decision: true, cognitive: node.parent?.type === 'else_clause' ? 'elseif' : 'structural' };
      }
      if (type === 'else_clause') {
        return { decision: false, cognitive: node.firstNamedChild?.type === 'if_statement' ? null : 'flat' };
      }
      if (STRUCTURAL.has(type)) return { decision: true, cognitive: 'structural' };
      if (type === 'switch_statement') return { decision: false, cognitive: 'structural' };
      if (type === 'switch_case') return { decision: true, cognitive: null };
      if (type === 'binary_expression') {
        const op = operatorOf(node);
        if (op && BOOLEAN_OPERATORS.has(op)) return { decision: true, cognitive: 'boolean', operator: op };
        if (op && DECISION_BINARY_OPERATORS.has(op)) return { decision: true, cognitive: null };
        return { decision: false, cognitive: null };
      }
      if (type === 'augmented_assignment_expression') {
        const op = operatorOf(node);
        return { decision: Boolean(op && DECISION_ASSIGNMENT_OPERATORS.has(op)), cognitive: null };
      }
      if (type === 'break_statement' || type === 'continue_statement') {
        return { decision: false, cognitive: node.childForFieldName('label') ? 'flat' : null };
      }
      if (FUNCTION_NODES.has(type)) return { decision: false, cognitive: 'function' };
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
      if (kind === 'method' && callee.type === 'member_expression') {
        return callee.childForFieldName('object')?.type === 'this' && callee.childForFieldName('property')?.text === name;
      }
      return false;
    },
  });
}
