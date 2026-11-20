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
//   field      each name of a named struct field (`X, y int` is two fields)
//              (CDIAG-004)
//   method     also an interface's method_elem (no body, so no metrics)
//   Not recorded: embedded struct fields (they are `embeds` references on
//   the struct, below), function literals (they count towards the enclosing
//   function's metrics), local variables, imports.
//
// visibility (struct fields, interface methods and methods; null for
// functions and types): exported (upper-case first letter) is public,
// unexported is private.
// type_text, as written: a field's type; a function's, method's or interface
// method's result (`(Rect, error)` with its parentheses); null when there is
// no result.
// Type references (raw_type_ref), owned by the symbol (CDIAG-004, FR-109):
//   embeds       each embedded field of a struct (`Base`, `*Base` and
//                `io.Reader` are Base, Base and io.Reader) and each embedded
//                interface of an interface (union and `~T` constraint
//                elements are not embeddings)
//   field_type   every named type inside a field's type
//   return_type  every named type inside a result
// Embedded generics are written by their base name (`List[T]` → List).
// Predeclared types (GO_BUILTIN_TYPES: int, string, error, any, ...) and type
// parameters in scope are not references.
//
// CALL SITES (raw_call, CALLG-002 FR-128; the caller rules are in
// src/worker/parse/extractSymbols.js: package-level var / const initialisers
// have no caller and are skipped, function literals belong to the enclosing
// function or method):
//   call         call_expression on an identifier (`f()`, also the builtins
//                `new(T)`, `make(...)`, `len(x)`); no receiver
//   method       call_expression on a selector (`s.repo.Find()`): callee the
//                selected name, receiver the operand as written (`s`,
//                `s.repo`, and a package qualifier: `fmt.Println` → fmt).
//                Syntax cannot tell a package from a variable; Transform does
//   new          Go has no constructors: a composite literal of a named type
//                (`Item{...}`, `&Item{...}`, `pkg.Item{...}` → receiver pkg,
//                `List[int]{}` → List) is recorded as `new`. Slice, array, map
//                and anonymous struct literals are not; a `NewX()` function
//                is a plain call
//   Go has no await. Not recorded: calls whose callee has no name
//   (`func(){}()`, `f()()` for the outer call, `fns[0]()`), explicit generic
//   instantiations `F[int](x)` (indistinguishable from indexing),
//   conversions `T(x)` parsed as type conversions.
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
import { namedTypeRefs, heritageRef, uniqueRefs, typeParamsInScope } from './typeRefs.js';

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

// --- struct members and type references (CDIAG-004) --------------------------

/** Go's predeclared types: never repo types. */
export const GO_BUILTIN_TYPES = new Set([
  'bool', 'string', 'int', 'int8', 'int16', 'int32', 'int64', 'uint', 'uint8', 'uint16', 'uint32', 'uint64',
  'uintptr', 'float32', 'float64', 'complex64', 'complex128', 'byte', 'rune', 'error', 'any', 'comparable',
]);
const GO_TYPES = {
  names: new Set(['type_identifier', 'qualified_type']),
  generic: (n) => (n.type === 'generic_type'
    ? { head: n.childForFieldName('type'), args: n.namedChildren.filter((c) => c.type === 'type_arguments') }
    : null),
  builtins: GO_BUILTIN_TYPES,
};
const EMBEDDABLE = new Set(['type_identifier', 'qualified_type', 'generic_type']);

const goVisibility = (name) => (/^\p{Lu}/u.test(name) ? 'public' : 'private');

/** Type parameter names declared on a node; a method's come from its receiver (`func (l *List[T])`). */
function declaredTypeParams(n) {
  if (n.type === 'method_declaration') {
    const names = [];
    const walk = (t) => {
      if (t.type === 'type_arguments') for (const a of t.namedChildren) if (a.type === 'type_identifier' || a.type === 'type_elem') names.push(a.text);
      for (const c of t.namedChildren) walk(c);
    };
    const recv = n.childForFieldName('receiver');
    if (recv) walk(recv);
    return names;
  }
  const list = n.childForFieldName('type_parameters');
  if (!list) return [];
  const names = [];
  for (const p of list.namedChildren) {
    if (p.type !== 'type_parameter_declaration') continue;
    // `[K, V any]`: the names are the identifier children (the constraint is a type node).
    for (const c of p.namedChildren) if (c.type === 'identifier') names.push(c.text);
  }
  return names;
}

const typeRefsOf = (typeNode, kind, at) => namedTypeRefs(typeNode, kind, GO_TYPES, typeParamsInScope(at, declaredTypeParams));

/** embeds references of a struct (embedded fields) or interface (embedded interfaces). */
function embedRefs(typeNode) {
  const refs = [];
  if (typeNode?.type === 'struct_type') {
    const list = typeNode.namedChildren.find((c) => c.type === 'field_declaration_list');
    for (const f of list?.namedChildren ?? []) {
      if (f.type !== 'field_declaration' || f.childForFieldName('name')) continue;
      const t = f.childForFieldName('type');
      if (t && EMBEDDABLE.has(t.type)) refs.push({ ...heritageRef('embeds', t, GO_TYPES), line: f.startPosition.row + 1 });
    }
  } else if (typeNode?.type === 'interface_type') {
    for (const e of typeNode.namedChildren) {
      if (e.type !== 'type_elem' || e.namedChildCount !== 1 || !EMBEDDABLE.has(e.firstNamedChild.type)) continue;
      refs.push(heritageRef('embeds', e.firstNamedChild, GO_TYPES));
    }
  }
  return uniqueRefs(refs);
}

/** A field symbol for one name of a named struct field. */
function fieldDecl(nameNode) {
  const field = nameNode.parent;
  // (a field_identifier child of a field_declaration is always one of its names)
  if (field?.type !== 'field_declaration') return null;
  // Only fields of a declared struct type (not anonymous struct literals in code).
  if (field.parent?.parent?.type !== 'struct_type' || field.parent.parent.parent?.type !== 'type_spec') return null;
  const type = field.childForFieldName('type');
  return {
    kind: 'field',
    name: nameNode.text,
    fnNode: null,
    at: field,
    visibility: goVisibility(nameNode.text),
    typeText: type ? type.text : null,
    typeRefs: typeRefsOf(type, 'field_type', field),
  };
}

/** Result type text and references of a function, method or interface method. */
function resultOf(node) {
  const result = node.childForFieldName('result');
  return { typeText: result ? result.text : null, typeRefs: typeRefsOf(result, 'return_type', node) };
}

// --- call sites (CALLG-002) ----------------------------------------------------

/** { calleeName, receiver, nameNode } for the named type of a composite literal, or null. */
function literalType(type) {
  if (type?.type === 'generic_type') type = type.childForFieldName('type');
  if (type?.type === 'type_identifier') return { calleeName: type.text, receiver: null, nameNode: type };
  if (type?.type === 'qualified_type') {
    const name = type.childForFieldName('name');
    const pkg = type.childForFieldName('package');
    return name && pkg ? { calleeName: name.text, receiver: pkg.text, nameNode: name } : null;
  }
  return null;
}

/** The call site at `node`, or null. */
function callSite(node) {
  if (node.type === 'composite_literal') {
    const callee = literalType(node.childForFieldName('type'));
    return callee ? { ...callee, kind: 'new' } : null;
  }
  if (node.type !== 'call_expression') return null;
  const fn = node.childForFieldName('function');
  if (fn?.type === 'identifier') return { calleeName: fn.text, receiver: null, kind: 'call', nameNode: fn };
  if (fn?.type === 'selector_expression') {
    const field = fn.childForFieldName('field');
    const operand = fn.childForFieldName('operand');
    if (field && operand) return { calleeName: field.text, receiver: operand.text, kind: 'method', nameNode: field };
  }
  return null;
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
        return name ? { kind: 'function', name, fnNode: node, ...resultOf(node) } : null;
      }
      case 'method_declaration': {
        const name = node.childForFieldName('name')?.text;
        if (!name) return null;
        return { kind: 'method', name, fnNode: node, qualifier: receiverTypeName(node), visibility: goVisibility(name), ...resultOf(node) };
      }
      case 'method_elem': {
        const name = node.childForFieldName('name')?.text;
        return name ? { kind: 'method', name, fnNode: null, visibility: goVisibility(name), ...resultOf(node) } : null;
      }
      case 'field_identifier':
        return fieldDecl(node);
      case 'type_spec': {
        const name = node.childForFieldName('name')?.text;
        if (!name) return null;
        const typeNode = node.childForFieldName('type');
        const t = typeNode?.type;
        const kind = t === 'struct_type' ? 'struct' : t === 'interface_type' ? 'interface' : 'type';
        return { kind, name, fnNode: null, typeRefs: embedRefs(typeNode) };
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

  callSite,

  isExported(node, decl) {
    return /^\p{Lu}/u.test(decl.name);
  },

  // A field symbol's node is its name; its doc comment precedes `decl.at`, the field_declaration.
  hasDoc(node, decl) {
    let cur = decl?.at ?? node;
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
