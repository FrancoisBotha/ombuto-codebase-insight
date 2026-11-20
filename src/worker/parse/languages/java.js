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
//   field      each variable_declarator of a field_declaration in a class,
//              enum or record body (`int a, b;` is two fields), interface
//              constants, and record components (CDIAG-004)
//   Not recorded: abstract/interface method signatures (no body), enum
//   constants, lambdas (they count towards the enclosing method's metrics),
//   local variables.
//
// visibility (class members only; null elsewhere): the public / protected /
// private modifier; none is `package` (package-private), except interface
// members (public) and record components (private).
// type_text, as written: a field's type; a method's return type (`void`
// included); null for constructors.
// Type references (raw_type_ref), owned by the symbol (CDIAG-004, FR-109):
//   extends      a class's superclass; each interface in an interface's
//                `extends` list
//   implements   each interface in a class's, enum's or record's
//                `implements` list
//   field_type   every named type inside a field's type
//   return_type  every named type inside a method's return type
// Heritage targets are written without type arguments (`Comparable<Car>` →
// Comparable) and keep a qualifier (`app.io.Serializable`). Primitives,
// common java.lang / java.util / java.util.function names
// (JAVA_BUILTIN_TYPES) and type parameters in scope are not references.
//
// CALL SITES (raw_call, CALLG-002 FR-128; the caller rules are in
// src/worker/parse/extractSymbols.js: field initialisers have no caller and
// are skipped, lambdas belong to the enclosing method, a method of an
// anonymous class is its own caller):
//   call         method_invocation with no object (`f()`), and an explicit
//                constructor invocation `super(...)` / `this(...)` (callee
//                `super` / `this`); no receiver
//   method       method_invocation with an object: callee the name, receiver
//                the object as written (`this.repo`, `repo`, `super`, and the
//                qualifier of a static call: `Objects.hash` → Objects,
//                `java.util.Objects.hash` → java.util.Objects)
//   new          object_creation_expression: callee the type's simple name
//                without type arguments (`new Model<T>()` → Model), receiver
//                its qualifier (`new app.model.Model()` → app.model)
//   Java has no await. Not recorded: method references (`String::valueOf`),
//   array creation, `outer.super(...)`.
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
import { namedTypeRefs, heritageRef, uniqueRefs, typeParamsInScope } from './typeRefs.js';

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

// --- class members and type references (CDIAG-004) ---------------------------

/** java.lang, java.util and java.util.function names: never repo types. */
export const JAVA_BUILTIN_TYPES = new Set([
  'String', 'Object', 'Integer', 'Long', 'Short', 'Byte', 'Double', 'Float', 'Boolean', 'Character', 'Number',
  'Void', 'Class', 'CharSequence', 'StringBuilder', 'Iterable', 'Throwable', 'Exception', 'RuntimeException',
  'List', 'ArrayList', 'LinkedList', 'Map', 'HashMap', 'LinkedHashMap', 'TreeMap', 'Set', 'HashSet',
  'LinkedHashSet', 'TreeSet', 'Collection', 'Iterator', 'Queue', 'Deque', 'ArrayDeque', 'Optional', 'Stream',
  'Function', 'BiFunction', 'Supplier', 'Consumer', 'BiConsumer', 'Predicate', 'Runnable', 'Callable',
  'Future', 'CompletableFuture',
]);
const TYPE_NAMES = new Set(['type_identifier', 'scoped_type_identifier']);
const JAVA_TYPES = {
  names: TYPE_NAMES,
  generic: (n) => (n.type === 'generic_type'
    ? { head: n.namedChildren.find((c) => TYPE_NAMES.has(c.type)) ?? null, args: n.namedChildren.filter((c) => c.type === 'type_arguments') }
    : null),
  builtins: JAVA_BUILTIN_TYPES,
};
const TYPE_BODIES = new Set(['class_body', 'interface_body', 'enum_body', 'annotation_type_body']);
const TYPE_DECLS = new Set(['class_declaration', 'record_declaration', 'interface_declaration', 'enum_declaration', 'annotation_type_declaration']);
const MEMBER_FIELDS = new Set(['field_declaration', 'constant_declaration']);

/** Type parameter names declared on a declaration node (`<T, U extends X>`). */
function declaredTypeParams(n) {
  const params = n.childForFieldName('type_parameters') ?? n.namedChildren.find((c) => c.type === 'type_parameters');
  if (!params) return [];
  return params.namedChildren
    .filter((p) => p.type === 'type_parameter')
    .map((p) => p.namedChildren.find((c) => c.type === 'type_identifier')?.text)
    .filter(Boolean);
}

/** The type declaration whose body holds `member`, or null. */
function owningType(member) {
  let body = member.parent;
  if (body?.type === 'enum_body_declarations') body = body.parent;
  const decl = body && TYPE_BODIES.has(body.type) ? body.parent : null;
  return decl && TYPE_DECLS.has(decl.type) ? decl : null;
}

/** public | protected | private | package for a member declaration. */
function javaVisibility(member, owner) {
  if (hasModifier(member, 'public')) return 'public';
  if (hasModifier(member, 'protected')) return 'protected';
  if (hasModifier(member, 'private')) return 'private';
  return owner?.type === 'interface_declaration' || owner?.type === 'annotation_type_declaration' ? 'public' : 'package';
}

const typeRefsOf = (typeNode, kind, at) => namedTypeRefs(typeNode, kind, JAVA_TYPES, typeParamsInScope(at, declaredTypeParams));

/** extends / implements references of a type declaration. */
function heritageRefs(node) {
  const refs = [];
  const add = (kind, list) => {
    const types = list?.namedChildren.find((c) => c.type === 'type_list')?.namedChildren ?? [];
    for (const t of types) refs.push(heritageRef(kind, t, JAVA_TYPES));
  };
  const superclass = node.childForFieldName('superclass');
  for (const t of superclass?.namedChildren ?? []) refs.push(heritageRef('extends', t, JAVA_TYPES));
  add('implements', node.childForFieldName('interfaces'));
  add('extends', node.namedChildren.find((c) => c.type === 'extends_interfaces'));
  return uniqueRefs(refs);
}

/** A field symbol for a variable_declarator of a field / constant declaration in a type body. */
function fieldDecl(declarator) {
  const field = declarator.parent;
  if (!field || !MEMBER_FIELDS.has(field.type)) return null;
  const owner = owningType(field);
  const name = declarator.childForFieldName('name')?.text;
  if (!owner || !name) return null;
  const type = field.childForFieldName('type');
  const dims = declarator.childForFieldName('dimensions');
  return {
    kind: 'field',
    name,
    fnNode: null,
    at: field,
    visibility: javaVisibility(field, owner),
    typeText: type ? type.text + (dims ? dims.text : '') : null,
    typeRefs: typeRefsOf(type, 'field_type', field),
  };
}

/** A record component (`record P(int x)`) as a private field. */
function recordComponentDecl(param) {
  const list = param.parent;
  if (list?.type !== 'formal_parameters' || list.parent?.type !== 'record_declaration') return null;
  const name = param.childForFieldName('name')?.text;
  if (!name) return null;
  const type = param.childForFieldName('type');
  return {
    kind: 'field',
    name,
    fnNode: null,
    visibility: 'private',
    typeText: type ? type.text : null,
    typeRefs: typeRefsOf(type, 'field_type', param),
  };
}

/** A method or constructor with visibility and (methods only) return type. */
function methodDecl(node, name) {
  const owner = owningType(node);
  const type = node.type === 'method_declaration' ? node.childForFieldName('type') : null;
  return {
    kind: 'method',
    name,
    fnNode: node,
    visibility: owner ? javaVisibility(node, owner) : null,
    typeText: type ? type.text : null,
    typeRefs: typeRefsOf(type, 'return_type', node),
  };
}

// --- call sites (CALLG-002) ----------------------------------------------------

/** { calleeName, receiver, nameNode } for the type of `new T()`, or null. */
function constructedType(type) {
  if (type?.type === 'generic_type') type = type.namedChildren.find((c) => TYPE_NAMES.has(c.type));
  if (type?.type === 'type_identifier') return { calleeName: type.text, receiver: null, nameNode: type };
  if (type?.type === 'scoped_type_identifier') {
    const parts = type.namedChildren;
    const name = parts[parts.length - 1];
    if (parts.length < 2 || name.type !== 'type_identifier') return null;
    return { calleeName: name.text, receiver: parts.slice(0, -1).map((p) => p.text).join('.'), nameNode: name };
  }
  return null;
}

/** The call site at `node`, or null. */
function callSite(node) {
  switch (node.type) {
    case 'method_invocation': {
      const name = node.childForFieldName('name');
      if (!name) return null;
      const object = node.childForFieldName('object');
      return object
        ? { calleeName: name.text, receiver: object.text, kind: 'method', nameNode: name }
        : { calleeName: name.text, receiver: null, kind: 'call', nameNode: name };
    }
    case 'explicit_constructor_invocation': {
      const ctor = node.childForFieldName('constructor');
      if (!ctor || node.childForFieldName('object')) return null;
      return { calleeName: ctor.text, receiver: null, kind: 'call', nameNode: ctor };
    }
    case 'object_creation_expression': {
      const callee = constructedType(node.childForFieldName('type'));
      return callee ? { ...callee, kind: 'new' } : null;
    }
    default:
      return null;
  }
}

export const javaSpec = Object.freeze({
  id: 'java',
  decisionPoints: DECISION_POINTS,
  conditionFields: new Set(['condition', 'init', 'update', 'value', 'parameters', 'type', 'name']),
  conditionTypes: new Set(['catch_formal_parameter']),
  parenTypes: new Set(['parenthesized_expression']),

  declaration(node) {
    if (node.type === 'variable_declarator') return fieldDecl(node);
    if (node.type === 'formal_parameter') return recordComponentDecl(node);
    const name = node.childForFieldName('name')?.text;
    if (!name) return null;
    switch (node.type) {
      case 'class_declaration':
      case 'record_declaration':
        return { kind: 'class', name, fnNode: null, typeRefs: heritageRefs(node) };
      case 'interface_declaration':
      case 'annotation_type_declaration':
        return { kind: 'interface', name, fnNode: null, typeRefs: heritageRefs(node) };
      case 'enum_declaration':
        return { kind: 'enum', name, fnNode: null, typeRefs: heritageRefs(node) };
      case 'method_declaration':
        return node.childForFieldName('body') ? methodDecl(node, name) : null;
      case 'constructor_declaration':
      case 'compact_constructor_declaration':
        return methodDecl(node, name);
      default:
        return null;
    }
  },

  callSite,

  // `decl.at` is the field_declaration of a field symbol (the symbol's own
  // node is its variable_declarator): modifiers and doc comments sit there.
  isExported(node, decl, parentSym) {
    return hasModifier(decl.at ?? node, 'public') || parentSym?.kind === 'interface';
  },

  hasDoc(node, decl) {
    const prev = (decl?.at ?? node).previousNamedSibling;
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
