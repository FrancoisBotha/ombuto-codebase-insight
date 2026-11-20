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
//   field      class field without a function value (field_definition,
//              public_field_definition), and a TS constructor parameter
//              property (`constructor(private x: T)`, also `readonly` or
//              `public`), which is hoisted to the class (CDIAG-003)
//   property   a `get` / `set` accessor (method_definition); a get/set pair
//              is two rows with the same name. Accessors keep their metrics.
//   Not recorded: anonymous callbacks (they count towards the enclosing
//   function's metrics), interface method signatures and property
//   signatures, abstract method signatures, overload signatures, index
//   signatures, destructuring declarators.
//
// visibility (class members only; null elsewhere): the TS accessibility
// modifier as written; else `private` for a `#name`; else `public` (the
// language default, not a guess).
// type_text, as written without the leading `:` (null when not annotated, so
// plain JS never has one): a field's or parameter property's type annotation;
// an accessor's type (getter return type, setter parameter type); a function's
// or method's return type (for a field holding an arrow function, the arrow's).
// Type references (raw_type_ref), owned by the symbol:
//   extends      class `extends X` (identifier or member expression, without
//                type arguments; a call such as `Mixin(Base)` is not recorded)
//                and interface `extends A, B`
//   implements   class `implements A, B<C>` (the head name, `B`)
//   field_type   every named type inside a field / parameter property /
//                accessor type (`Map<string, Tag[]>` → Tag)
//   return_type  every named type inside a return type (`Promise<Status>` → Status)
// A named type is a type_identifier or a dotted nested_type_identifier
// (`JSX.Element`) as written. Predefined types (string, number, ...), type
// parameters in scope (class, method or function `<T>`) and the standard
// library globals in TS_GLOBAL_TYPES (Array, Promise, Map, Record, ...) are
// not references; one row per kind and name per symbol.
//
// CALL SITES (raw_call, CALLG-001 FR-128; the caller rules are in
// src/worker/parse/extractSymbols.js, module-level calls are skipped):
//   call         call_expression on an identifier (`f()`), and `super(...)`
//                (callee `super`); no receiver
//   method       call_expression on a member_expression (`a.b.c()`, also
//                `a?.c()` and `this.cb?.()`): callee `c`, receiver `a.b` as
//                written (`this`, `super`, `this.repo`, `console`)
//   new          new_expression (`new X()`, `new ns.X()` → receiver `ns`)
//   await        a call or method call that is the operand of `await`; the
//                receiver is kept, so an awaited method call still shows it
//   Not recorded: calls whose callee has no name (an IIFE `(function(){})()`,
//   `g()()` for the outer call, `h[0]()`), dynamic `import()`, tagged
//   templates, decorators, JSX elements (`<Foo />` is not a call; calls
//   inside JSX expressions are).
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

import { childOfType, hasChildOfType } from './treeUtils.js';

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

// --- class members and type references (CDIAG-003) ---------------------------

/** TS standard-library generics and globals: wrappers around the types that matter, never repo symbols. */
export const TS_GLOBAL_TYPES = new Set([
  'Array', 'ReadonlyArray', 'Promise', 'PromiseLike', 'Awaited', 'Record', 'Partial', 'Required', 'Readonly',
  'Pick', 'Omit', 'Exclude', 'Extract', 'NonNullable', 'ReturnType', 'Parameters', 'InstanceType',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'ReadonlyMap', 'ReadonlySet', 'Iterable', 'Iterator', 'IterableIterator',
  'AsyncIterable', 'AsyncIterator', 'AsyncIterableIterator', 'Generator', 'AsyncGenerator',
  'Date', 'RegExp', 'Error', 'Function', 'Object', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt',
]);

const ACCESSOR_KEYWORDS = new Set(['get', 'set']);
const ACCESSIBILITY = new Set(['accessibility_modifier']);
const NAMED_TYPE_NODES = new Set(['type_identifier', 'nested_type_identifier']);

const lineOfNode = (node) => node.startPosition.row + 1;

/** The type inside a type_annotation (without the `:`), or null. */
function annotationType(annotation) {
  return annotation?.namedChildren.find((c) => c.type !== 'comment') ?? null;
}

const isClassMember = (node) => node.parent?.type === 'class_body';

/** public | protected | private for a class member, from its modifier or `#name`. */
function visibilityOf(node, nameNode) {
  const modifier = childOfType(node, ACCESSIBILITY);
  if (modifier) return modifier.text;
  return nameNode?.type === 'private_property_identifier' ? 'private' : 'public';
}

/** Type parameter names declared on `node` and its ancestors (`class Box<T>`, `m<U>()`). */
function typeParametersInScope(node) {
  const names = new Set();
  for (let cur = node; cur; cur = cur.parent) {
    const params = cur.childForFieldName('type_parameters');
    if (!params) continue;
    for (const p of params.namedChildren) {
      const name = p.childForFieldName('name')?.text;
      if (name) names.add(name);
    }
  }
  return names;
}

/** Every named type inside `typeNode`, as { kind, target, line }, appended to `out` without repeats. */
function namedTypeRefs(typeNode, kind, out = []) {
  if (!typeNode) return out;
  const skip = typeParametersInScope(typeNode);
  const seen = new Set(out.map((r) => `${r.kind}\0${r.target}`));
  const walk = (n) => {
    if (NAMED_TYPE_NODES.has(n.type)) {
      const target = n.text;
      const key = `${kind}\0${target}`;
      if (!skip.has(target) && !TS_GLOBAL_TYPES.has(target) && !seen.has(key)) {
        seen.add(key);
        out.push({ kind, target, line: lineOfNode(n) });
      }
      return;
    }
    for (const c of n.namedChildren) walk(c);
  };
  walk(typeNode);
  return out;
}

/** The referenced name of a heritage entry without type arguments, or null when it is not a plain name. */
function heritageName(node) {
  if (!node) return null;
  switch (node.type) {
    case 'identifier':
    case 'type_identifier':
    case 'member_expression':
    case 'nested_type_identifier':
      return node.text;
    case 'generic_type':
      return heritageName(node.childForFieldName('name'));
    default:
      return null;
  }
}

/** extends / implements references of a class or interface node. */
function heritageRefs(node) {
  const refs = [];
  const add = (kind, n) => {
    const target = heritageName(n);
    if (target) refs.push({ kind, target, line: lineOfNode(n) });
  };
  for (const c of node.namedChildren) {
    if (c.type === 'class_heritage') {
      for (const h of c.namedChildren) {
        if (h.type === 'extends_clause') add('extends', h.childForFieldName('value'));
        else if (h.type === 'implements_clause') for (const t of h.namedChildren) add('implements', t);
        else if (h.type !== 'comment') add('extends', h); // JavaScript: `extends <expression>`
      }
    } else if (c.type === 'extends_type_clause') {
      for (const t of c.namedChildren) add('extends', t);
    }
  }
  return refs;
}

/** Return type text and references of a function-like node. */
function returnTypeOf(fnNode) {
  const type = annotationType(fnNode?.childForFieldName('return_type'));
  return { typeText: type ? type.text : null, typeRefs: namedTypeRefs(type, 'return_type') };
}

function classDecl(node, name) {
  return { kind: 'class', name, fnNode: null, typeRefs: heritageRefs(node) };
}

/** A function / method symbol with its return type, and visibility when it is a class member. */
function functionDecl(kind, name, fnNode, memberNode, nameNode) {
  return {
    kind,
    name,
    fnNode,
    visibility: memberNode && isClassMember(memberNode) ? visibilityOf(memberNode, nameNode) : null,
    ...returnTypeOf(fnNode),
  };
}

/** A get / set accessor: a property typed by the getter's return or the setter's parameter. */
function accessorDecl(node, name, nameNode) {
  const isGetter = childOfType(node, ACCESSOR_KEYWORDS)?.type === 'get';
  const params = node.childForFieldName('parameters');
  const firstParam = params?.namedChildren.find((c) => c.type !== 'comment');
  const type = isGetter ? annotationType(node.childForFieldName('return_type')) : annotationType(firstParam?.childForFieldName('type'));
  return {
    kind: 'property',
    name,
    fnNode: node,
    visibility: isClassMember(node) ? visibilityOf(node, nameNode) : null,
    typeText: type ? type.text : null,
    typeRefs: namedTypeRefs(type, 'field_type'),
  };
}

/** A field (or parameter property) typed by its `type` annotation. */
function fieldDecl(node, name, visibility, extra = {}) {
  const type = annotationType(node.childForFieldName('type'));
  return { kind: 'field', name, fnNode: null, visibility, typeText: type ? type.text : null, typeRefs: namedTypeRefs(type, 'field_type'), ...extra };
}

/** `constructor(private x: T)`: a parameter with an accessibility modifier or `readonly`. */
function isParameterProperty(node, parentSym, grandparentSym) {
  if (parentSym?.kind !== 'method' || parentSym.name !== 'constructor' || grandparentSym?.kind !== 'class') return false;
  if (node.parent?.type !== 'formal_parameters') return false;
  return Boolean(childOfType(node, ACCESSIBILITY)) || hasChildOfType(node, 'readonly');
}

// --- call sites (CALLG-001) ----------------------------------------------------

const MEMBER_NAME_NODES = new Set(['property_identifier', 'private_property_identifier']);

/** { calleeName, receiver, nameNode } for a callee expression, or null when it has no name. */
function calleeOf(fn) {
  if (!fn) return null;
  if (fn.type === 'identifier' || fn.type === 'super') return { calleeName: fn.text, receiver: null, nameNode: fn };
  if (fn.type === 'member_expression') {
    const property = fn.childForFieldName('property');
    const object = fn.childForFieldName('object');
    if (!property || !object || !MEMBER_NAME_NODES.has(property.type)) return null;
    return { calleeName: property.text, receiver: object.text, nameNode: property };
  }
  return null;
}

/** The call site at `node` (call_expression / new_expression), or null. */
function callSite(node) {
  if (node.type === 'new_expression') {
    const callee = calleeOf(node.childForFieldName('constructor'));
    return callee ? { ...callee, kind: 'new' } : null;
  }
  if (node.type !== 'call_expression') return null;
  if (node.childForFieldName('arguments')?.type === 'template_string') return null; // tagged template
  const callee = calleeOf(node.childForFieldName('function'));
  if (!callee) return null;
  const kind = node.parent?.type === 'await_expression' ? 'await' : callee.receiver === null ? 'call' : 'method';
  return { ...callee, kind };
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
    declaration(node, parentSym, grandparentSym) {
      switch (node.type) {
        case 'function_declaration':
        case 'generator_function_declaration': {
          const name = nameText(node.childForFieldName('name'));
          return name ? functionDecl('function', name, node, null, null) : null;
        }
        case 'class_declaration':
        case 'abstract_class_declaration': {
          const name = nameText(node.childForFieldName('name'));
          return name ? classDecl(node, name) : null;
        }
        case 'method_definition': {
          const nameNode = node.childForFieldName('name');
          const name = nameText(nameNode);
          if (!name) return null;
          if (childOfType(node, ACCESSOR_KEYWORDS)) return accessorDecl(node, name, nameNode);
          return functionDecl('method', name, node, node, nameNode);
        }
        case 'field_definition':
        case 'public_field_definition': {
          const value = node.childForFieldName('value');
          const nameNode = node.childForFieldName('property') ?? node.childForFieldName('name');
          const name = nameText(nameNode);
          if (!name) return null;
          if (isFunctionLike(value)) return functionDecl('method', name, value, node, nameNode);
          return fieldDecl(node, name, visibilityOf(node, nameNode));
        }
        case 'required_parameter':
        case 'optional_parameter': {
          if (!isParameterProperty(node, parentSym, grandparentSym)) return null;
          const pattern = node.childForFieldName('pattern');
          if (pattern?.type !== 'identifier') return null;
          return fieldDecl(node, pattern.text, visibilityOf(node, pattern), { hoist: true });
        }
        case 'pair': {
          const value = node.childForFieldName('value');
          if (!isFunctionLike(value)) return null;
          const key = node.childForFieldName('key');
          if (!key || (key.type !== 'property_identifier' && key.type !== 'string')) return null;
          return functionDecl('method', nameText(key), value, null, null);
        }
        case 'variable_declarator': {
          const nameNode = node.childForFieldName('name');
          if (!nameNode || nameNode.type !== 'identifier') return null;
          const value = node.childForFieldName('value');
          if (isFunctionLike(value)) return functionDecl('function', nameNode.text, value, null, null);
          if (isClassLike(value)) return classDecl(value, nameNode.text);
          return isTopLevelDeclarator(node) ? { kind: 'variable', name: nameNode.text, fnNode: null } : null;
        }
        case 'interface_declaration':
          return { kind: 'interface', name: nameText(node.childForFieldName('name')), fnNode: null, typeRefs: heritageRefs(node) };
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
          if (isFunctionLike(value)) return functionDecl('function', 'default', value, null, null);
          if (isClassLike(value)) return classDecl(value, 'default');
          return null;
        }
        default:
          return null;
      }
    },

    callSite,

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
