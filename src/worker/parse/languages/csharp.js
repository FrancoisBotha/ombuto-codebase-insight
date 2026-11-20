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
//   field      each variable_declarator of a field_declaration in a class,
//              struct, record or interface body (`int a, b;` is two fields)
//              (CDIAG-004)
//   property   property_declaration (auto, accessor-bodied or
//              expression-bodied; no function metrics), and the positional
//              parameters of a record (`record P(string Name)`)
//   Not recorded: interface/abstract method signatures, property accessors
//   (they are part of the property), events, indexers, conversion operators,
//   lambdas and anonymous methods (they count towards the enclosing method's
//   metrics).
//
// visibility (members of a class, struct, record or interface; null
// elsewhere): public; protected (also `protected internal` and `private
// protected`); private; `internal` alone is `package`. With no modifier,
// interface members are public and other members private; record positional
// properties are public.
// type_text, as written: a field's or property's type; a method's or local
// function's return type (`void` included); null for constructors.
// Type references (raw_type_ref), owned by the symbol (CDIAG-004, FR-109):
//   extends / implements  from the base list. C# syntax does not say which
//                entry is a class: on a class or record the first entry is
//                extends unless its name follows the interface convention
//                (`I` + upper-case letter), and every other entry is
//                implements; on a struct (and `record struct`) every entry is
//                implements; on an interface every entry is extends. An
//                enum's base (its underlying integral type) is not a
//                reference. The transform (FR-110) resolves the names.
//   field_type   every named type inside a field's or property's type
//   return_type  every named type inside a method's return type
// Heritage targets are written without type arguments (`IComparable<Car>` →
// IComparable) and keep a qualifier (`App.IO.ISerializable`). Predefined
// types, common System / System.Collections.Generic / System.Threading.Tasks
// names (CSHARP_BUILTIN_TYPES) and type parameters in scope are not
// references; a generic with a qualifier is referenced by its unqualified name.
//
// CALL SITES (raw_call, CALLG-002 FR-128; the caller rules are in
// src/worker/parse/extractSymbols.js: field initialisers have no caller and
// are skipped, lambdas belong to the enclosing method, a local function is
// its own caller, and a property owns the calls in its accessors, its
// expression body and its initialiser):
//   call         invocation_expression on a name (`F()`, `F<T>()`), and a
//                constructor initialiser `: base(...)` / `: this(...)`
//                (callee `base` / `this`); no receiver
//   method       invocation_expression on a member access: callee the name
//                (without type arguments), receiver the expression as written
//                (`this._repo`, `_repo`, `base`, and the qualifier of a static
//                call: `Helper.Hash` → Helper, `System.Console.WriteLine` →
//                System.Console); `a?.B()` has receiver `a`
//   new          object_creation_expression: callee the type's simple name
//                without type arguments, receiver its qualifier
//                (`new Models.Model<T>()` → Model, Models)
//   await        a call or method call that is the operand of `await`; the
//                receiver is kept
//   Not recorded: target-typed `new()`, array and anonymous-object creation,
//   delegate invocations whose callee has no name (`F()()`, `fns[0]()`).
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
import { namedTypeRefs, heritageRef, uniqueRefs, typeParamsInScope, heritageName, lastSegment } from './typeRefs.js';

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

// --- class members and type references (CDIAG-004) ---------------------------

/** System, System.Collections.Generic and System.Threading.Tasks names: never repo types. */
export const CSHARP_BUILTIN_TYPES = new Set([
  'String', 'Object', 'Boolean', 'Byte', 'SByte', 'Char', 'Decimal', 'Double', 'Single', 'Int16', 'Int32',
  'Int64', 'UInt16', 'UInt32', 'UInt64', 'Guid', 'DateTime', 'DateTimeOffset', 'TimeSpan', 'Type',
  'Exception', 'Nullable', 'Lazy', 'Func', 'Action', 'Predicate', 'Task', 'ValueTask', 'List', 'IList',
  'Dictionary', 'IDictionary', 'IEnumerable', 'IEnumerator', 'ICollection', 'IReadOnlyList',
  'IReadOnlyCollection', 'IReadOnlyDictionary', 'HashSet', 'ISet', 'Queue', 'Stack', 'LinkedList',
  'SortedDictionary', 'SortedList', 'SortedSet', 'KeyValuePair', 'Tuple', 'ValueTuple', 'var', 'dynamic',
]);
const CS_TYPES = {
  names: new Set(['identifier', 'qualified_name']),
  generic(n) {
    if (n.type === 'qualified_name') {
      const name = n.childForFieldName('name');
      return name?.type === 'generic_name' ? CS_TYPES.generic(name) : null;
    }
    if (n.type === 'generic_name') {
      return { head: n.namedChildren.find((c) => c.type === 'identifier') ?? null, args: n.namedChildren.filter((c) => c.type === 'type_argument_list') };
    }
    if (n.type === 'tuple_element') return { head: null, args: [n.childForFieldName('type')].filter(Boolean) };
    return null;
  },
  builtins: CSHARP_BUILTIN_TYPES,
};
const MEMBER_OWNERS = new Set(['class_declaration', 'struct_declaration', 'record_declaration', 'record_struct_declaration', 'interface_declaration']);
const BASE_TYPES = new Set(['identifier', 'qualified_name', 'generic_name']);
const INTERFACE_NAME = /^I\p{Lu}/u;

/** The class / struct / record / interface whose body holds `member`, or null. */
function owningType(member) {
  const body = member.parent;
  const decl = body?.type === 'declaration_list' ? body.parent : null;
  return decl && MEMBER_OWNERS.has(decl.type) ? decl : null;
}

function csharpVisibility(member, owner) {
  if (hasModifier(member, 'protected')) return 'protected';
  if (hasModifier(member, 'public')) return 'public';
  if (hasModifier(member, 'private')) return 'private';
  if (hasModifier(member, 'internal')) return 'package';
  return owner.type === 'interface_declaration' ? 'public' : 'private';
}

/** Type parameter names declared on a node (`class A<T>`, `void M<T>()`). */
function declaredTypeParams(n) {
  const list = n.childForFieldName('type_parameters') ?? n.namedChildren.find((c) => c.type === 'type_parameter_list');
  if (!list) return [];
  return list.namedChildren.filter((p) => p.type === 'type_parameter').map((p) => p.childForFieldName('name')?.text).filter(Boolean);
}

const typeRefsOf = (typeNode, kind, at) => namedTypeRefs(typeNode, kind, CS_TYPES, typeParamsInScope(at, declaredTypeParams));

/** extends / implements references from a type declaration's base list (see the header). */
function baseRefs(node) {
  const list = node.namedChildren.find((c) => c.type === 'base_list');
  if (!list || node.type === 'enum_declaration') return [];
  const entries = list.namedChildren
    .map((c) => (c.type === 'primary_constructor_base_type' ? c.namedChildren.find((t) => BASE_TYPES.has(t.type)) : c))
    .filter((c) => c && BASE_TYPES.has(c.type));
  const isStruct = node.type === 'struct_declaration' || node.type === 'record_struct_declaration' || node.children.some((c) => c.type === 'struct');
  const refs = entries.map((t, i) => {
    let kind = 'implements';
    if (node.type === 'interface_declaration') kind = 'extends';
    else if (!isStruct && i === 0 && !INTERFACE_NAME.test(lastSegment(heritageName(t, CS_TYPES)))) kind = 'extends';
    return heritageRef(kind, t, CS_TYPES);
  });
  return uniqueRefs(refs);
}

/** A field symbol for a variable_declarator of a field_declaration in a type body. */
function fieldDecl(declarator) {
  const vars = declarator.parent;
  const field = vars?.type === 'variable_declaration' ? vars.parent : null;
  if (field?.type !== 'field_declaration') return null;
  const owner = owningType(field);
  const name = declarator.childForFieldName('name')?.text;
  if (!owner || !name) return null;
  const type = vars.childForFieldName('type');
  return {
    kind: 'field',
    name,
    fnNode: null,
    at: field,
    visibility: csharpVisibility(field, owner),
    typeText: type ? type.text : null,
    typeRefs: typeRefsOf(type, 'field_type', field),
  };
}

function propertyDecl(node, name) {
  const owner = owningType(node);
  if (!owner) return null;
  const type = node.childForFieldName('type');
  return {
    kind: 'property',
    name,
    fnNode: null,
    ownsCalls: true,
    visibility: csharpVisibility(node, owner),
    typeText: type ? type.text : null,
    typeRefs: typeRefsOf(type, 'field_type', node),
  };
}

/** A positional record parameter (`record P(string Name)`) as a public property. */
function recordParameterDecl(param) {
  const list = param.parent;
  if (list?.type !== 'parameter_list' || !['record_declaration', 'record_struct_declaration'].includes(list.parent?.type)) return null;
  const name = param.childForFieldName('name')?.text;
  if (!name) return null;
  const type = param.childForFieldName('type');
  return {
    kind: 'property',
    name,
    fnNode: null,
    visibility: 'public',
    typeText: type ? type.text : null,
    typeRefs: typeRefsOf(type, 'field_type', param),
  };
}

/** Visibility (members only) and return type of a method-like declaration. */
function callableDecl(kind, node, name) {
  const owner = owningType(node);
  const type = node.type === 'method_declaration' || node.type === 'local_function_statement' || node.type === 'operator_declaration'
    ? node.childForFieldName('returns') ?? node.childForFieldName('type')
    : null;
  return {
    kind,
    name,
    fnNode: node,
    visibility: owner ? csharpVisibility(node, owner) : null,
    typeText: type ? type.text : null,
    typeRefs: typeRefsOf(type, 'return_type', node),
  };
}

/** A switch expression arm is a decision unless it is a bare `_` with no guard. */
function isDecisionArm(arm) {
  const first = arm.firstNamedChild;
  if (!first) return false;
  if (first.type !== 'discard') return true;
  return hasChildOfType(arm, 'when_clause');
}

// --- call sites (CALLG-002) ----------------------------------------------------

/** The identifier of a simple or generic name (`F`, `F<T>`), or null. */
function simpleName(n) {
  if (n?.type === 'identifier') return n;
  if (n?.type === 'generic_name') return n.namedChildren.find((c) => c.type === 'identifier') ?? null;
  return null;
}

/** { calleeName, receiver, nameNode } for an invoked expression, or null when it has no name. */
function invokedName(fn) {
  const plain = simpleName(fn);
  if (plain) return { calleeName: plain.text, receiver: null, nameNode: plain };
  if (fn?.type === 'member_access_expression') {
    const name = simpleName(fn.childForFieldName('name'));
    const object = fn.childForFieldName('expression');
    return name && object ? { calleeName: name.text, receiver: object.text, nameNode: name } : null;
  }
  if (fn?.type === 'conditional_access_expression') {
    const binding = fn.namedChildren.find((c) => c.type === 'member_binding_expression');
    const name = simpleName(binding?.childForFieldName('name'));
    const object = fn.childForFieldName('condition');
    return name && object ? { calleeName: name.text, receiver: object.text, nameNode: name } : null;
  }
  return null;
}

/** { calleeName, receiver, nameNode } for the type of `new T()`, or null. */
function constructedType(type) {
  const plain = simpleName(type);
  if (plain) return { calleeName: plain.text, receiver: null, nameNode: plain };
  if (type?.type === 'qualified_name') {
    const name = simpleName(type.childForFieldName('name'));
    const qualifier = type.childForFieldName('qualifier');
    return name && qualifier ? { calleeName: name.text, receiver: qualifier.text, nameNode: name } : null;
  }
  return null;
}

/** The call site at `node`, or null. */
function callSite(node) {
  switch (node.type) {
    case 'invocation_expression': {
      const callee = invokedName(node.childForFieldName('function'));
      if (!callee) return null;
      const kind = node.parent?.type === 'await_expression' ? 'await' : callee.receiver === null ? 'call' : 'method';
      return { ...callee, kind };
    }
    case 'constructor_initializer': {
      const target = node.children.find((c) => c.type === 'base' || c.type === 'this');
      return target ? { calleeName: target.text, receiver: null, kind: 'call', nameNode: target } : null;
    }
    case 'object_creation_expression': {
      const callee = constructedType(node.childForFieldName('type'));
      return callee ? { ...callee, kind: 'new' } : null;
    }
    default:
      return null;
  }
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
      return callableDecl('method', node, `operator${op ? op.text : ''}`);
    }
    if (type === 'variable_declarator') return fieldDecl(node);
    if (type === 'parameter') return recordParameterDecl(node);
    const name = node.childForFieldName('name')?.text;
    if (!name) return null;
    switch (type) {
      case 'namespace_declaration':
      case 'file_scoped_namespace_declaration':
        return { kind: 'module', name, fnNode: null };
      case 'class_declaration':
      case 'record_declaration':
        return { kind: 'class', name, fnNode: null, typeRefs: baseRefs(node) };
      case 'struct_declaration':
      case 'record_struct_declaration':
        return { kind: 'struct', name, fnNode: null, typeRefs: baseRefs(node) };
      case 'interface_declaration':
        return { kind: 'interface', name, fnNode: null, typeRefs: baseRefs(node) };
      case 'enum_declaration':
        return { kind: 'enum', name, fnNode: null };
      case 'delegate_declaration':
        return { kind: 'type', name, fnNode: null };
      case 'property_declaration':
        return propertyDecl(node, name);
      case 'method_declaration':
        return node.childForFieldName('body') ? callableDecl('method', node, name) : null;
      case 'constructor_declaration':
      case 'destructor_declaration':
        return callableDecl('method', node, name);
      case 'local_function_statement':
        return callableDecl('function', node, name);
      default:
        return null;
    }
  },

  callSite,

  // `decl.at` is the field_declaration of a field symbol (the symbol's own
  // node is its variable_declarator): modifiers and doc comments sit there.
  isExported(node, decl, parentSym) {
    if (decl.kind === 'module') return true;
    if (decl.kind === 'property' && node.type === 'parameter') return true;
    return hasModifier(decl.at ?? node, 'public') || parentSym?.kind === 'interface';
  },

  hasDoc(node, decl) {
    const at = decl?.at ?? node;
    for (const c of at.namedChildren) {
      if (!LEADING.has(c.type)) break;
      if (isDocComment(c)) return true;
    }
    return isDocComment(at.previousNamedSibling);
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
