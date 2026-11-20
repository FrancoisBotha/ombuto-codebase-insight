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
//   field      an assignment directly in a class body (`x = 0`, `x: int`,
//              `x: int = 0`), and `self.x = ...` / `self.x: T = ...` in
//              __init__ (not in functions nested in it), hoisted to the class.
//              A name is recorded once per class: the first declaration wins
//              and takes a later annotation if it had none (CDIAG-003)
//   property   a method decorated with @property, @cached_property or
//              @<name>.setter / .getter / .deleter (keeps its metrics)
//   Not recorded: lambdas (they count towards the enclosing function's
//   metrics), imports, other attribute assignments, tuple assignments
//   (`self.a, self.b = ...`).
//
// visibility (class members only; null elsewhere), from the naming
// convention: `__x` (not a dunder) private, `_x` protected, otherwise public
// (dunders such as __init__ are public).
// type_text, as written (null when not annotated, so nothing is guessed): a
// field's annotation; a function's, method's or property's `-> T`.
// Type references (raw_type_ref), owned by the symbol:
//   extends      each base class in `class A(B, m.C, Generic[T])` as written
//                (a subscripted base by its head; keyword arguments such as
//                metaclass=, and object / Generic, are not bases)
//   field_type   every named type inside a field's or property's annotation
//   return_type  every named type inside a function's or method's `-> T`
// A named type is an identifier or dotted attribute as written; a string
// (forward reference) holding a dotted name counts as that name. Builtins and
// typing wrappers (PY_BUILTIN_TYPES: int, str, list, Optional, ClassVar, ...)
// and everything inside Literal[...] are not references; one row per kind and
// name per symbol.
//
// CALL SITES (raw_call, CALLG-001 FR-128; the caller rules are in
// src/worker/parse/extractSymbols.js, module-level calls are skipped):
//   call         `call` on an identifier (`f()`, `Item()`, `super()`,
//                `cls()`); no receiver. Python has no `new`: instantiating
//                a class is a plain call, and nothing is guessed from the name
//   method       `call` on an attribute (`self.repo.find()`): callee `find`,
//                receiver `self.repo` as written (`self`, `cls`, `super()`)
//   await        a call or method call that is the operand of `await`; the
//                receiver is kept
//   Calls in comprehensions and lambdas belong to the enclosing function.
//   Decorators of a method or module-level function are outside every
//   function and are not recorded; a decorator on a nested function is a
//   call of the enclosing function. Not recorded: calls whose callee has no
//   name (`f()()` for the outer call, `fns[0]()`).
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

// --- class members and type references (CDIAG-003) ---------------------------

/** Builtin and typing names: containers and wrappers, never repo classes. */
export const PY_BUILTIN_TYPES = new Set([
  'int', 'float', 'complex', 'str', 'bytes', 'bytearray', 'bool', 'object', 'None', 'list', 'dict', 'set',
  'frozenset', 'tuple', 'type', 'range', 'memoryview', 'slice',
  'Any', 'Optional', 'Union', 'List', 'Dict', 'Set', 'FrozenSet', 'Tuple', 'Type', 'Callable', 'Iterable',
  'Iterator', 'Generator', 'AsyncIterable', 'AsyncIterator', 'AsyncGenerator', 'Awaitable', 'Coroutine',
  'Sequence', 'MutableSequence', 'Mapping', 'MutableMapping', 'Collection', 'ClassVar', 'Final', 'Literal',
  'Annotated', 'TypeVar', 'Generic', 'Self', 'NoReturn', 'Never', 'TypeAlias', 'DefaultDict', 'OrderedDict',
]);
const NOT_BASES = new Set(['object', 'Generic']);
const PROPERTY_DECORATOR = /^(?:(?:functools\.)?cached_property|property|[A-Za-z_]\w*\.(?:setter|getter|deleter))$/;
const DOTTED_NAME = /^[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*$/;

const lineOfNode = (node) => node.startPosition.row + 1;
const lastSegment = (dotted) => dotted.slice(dotted.lastIndexOf('.') + 1);

/** public | protected | private from the leading-underscore convention. */
export function pythonVisibility(name) {
  if (name.startsWith('__') && name.endsWith('__') && name.length > 4) return 'public';
  if (name.startsWith('__')) return 'private';
  if (name.startsWith('_')) return 'protected';
  return 'public';
}

/** Every named type inside an annotation, as { kind, target, line }, without repeats. */
function namedTypeRefs(typeNode, kind) {
  const out = [];
  if (!typeNode) return out;
  const seen = new Set();
  const add = (target, node) => {
    if (PY_BUILTIN_TYPES.has(lastSegment(target)) || seen.has(target)) return;
    seen.add(target);
    out.push({ kind, target, line: lineOfNode(node) });
  };
  const walk = (n) => {
    switch (n.type) {
      case 'identifier':
        add(n.text, n);
        return;
      case 'attribute':
        if (DOTTED_NAME.test(n.text)) add(n.text, n);
        return;
      case 'string': {
        const content = n.children
          .filter((c) => c.type === 'string_content')
          .map((c) => c.text)
          .join('')
          .trim();
        if (DOTTED_NAME.test(content)) add(content, n);
        return;
      }
      case 'generic_type':
      case 'subscript': {
        const head = n.childForFieldName('value') ?? n.namedChildren[0];
        if (head && lastSegment(head.text) === 'Literal') return;
        break;
      }
      default:
        break;
    }
    for (const c of n.namedChildren) walk(c);
  };
  walk(typeNode);
  return out;
}

/** Base classes of a class_definition as extends references. */
function baseRefs(classNode) {
  const refs = [];
  const bases = classNode.childForFieldName('superclasses');
  for (const b of bases?.namedChildren ?? []) {
    const head = b.type === 'subscript' ? b.childForFieldName('value') : b;
    if (!head || (head.type !== 'identifier' && head.type !== 'attribute')) continue;
    const target = head.text;
    if (!DOTTED_NAME.test(target) || NOT_BASES.has(lastSegment(target))) continue;
    refs.push({ kind: 'extends', target, line: lineOfNode(head) });
  }
  return refs;
}

/** True for a def decorated as a property accessor. */
function isPropertyAccessor(fnNode) {
  const wrapper = fnNode.parent;
  if (wrapper?.type !== 'decorated_definition') return false;
  return wrapper.namedChildren.some((d) => d.type === 'decorator' && PROPERTY_DECORATOR.test(d.text.replace(/^@\s*/, '').trim()));
}

/** An assignment statement directly in a class body. */
function isClassLevel(node) {
  const stmt = node.parent;
  return stmt?.type === 'expression_statement' && stmt.parent?.type === 'block' && stmt.parent.parent?.type === 'class_definition';
}

function fieldDecl(node, name, extra = {}) {
  const type = node.childForFieldName('type');
  return {
    kind: 'field',
    name,
    fnNode: null,
    visibility: pythonVisibility(name),
    typeText: type ? type.text : null,
    typeRefs: namedTypeRefs(type, 'field_type'),
    ...extra,
  };
}

/** The call site at `node` (a `call`), or null when it is not one or its callee has no name (CALLG-001). */
function callSite(node) {
  if (node.type !== 'call') return null;
  const fn = node.childForFieldName('function');
  let callee = null;
  if (fn?.type === 'identifier') {
    callee = { calleeName: fn.text, receiver: null, nameNode: fn };
  } else if (fn?.type === 'attribute') {
    const attribute = fn.childForFieldName('attribute');
    const object = fn.childForFieldName('object');
    if (attribute && object) callee = { calleeName: attribute.text, receiver: object.text, nameNode: attribute };
  }
  if (!callee) return null;
  const kind = node.parent?.type === 'await' ? 'await' : callee.receiver === null ? 'call' : 'method';
  return { ...callee, kind };
}

export const pythonSpec = Object.freeze({
  id: 'python',
  decisionPoints: DECISION_POINTS,
  conditionFields: new Set(['condition', 'subject', 'value', 'left', 'right', 'alias']),
  parenTypes: new Set(['parenthesized_expression']),

  declaration(node, parentSym, grandparentSym) {
    switch (node.type) {
      case 'function_definition': {
        const name = node.childForFieldName('name')?.text;
        if (!name) return null;
        const inClass = parentSym?.kind === 'class';
        const kind = inClass ? (isPropertyAccessor(node) ? 'property' : 'method') : 'function';
        const type = node.childForFieldName('return_type');
        return {
          kind,
          name,
          fnNode: node,
          visibility: inClass ? pythonVisibility(name) : null,
          typeText: type ? type.text : null,
          typeRefs: namedTypeRefs(type, kind === 'property' ? 'field_type' : 'return_type'),
        };
      }
      case 'class_definition': {
        const name = node.childForFieldName('name')?.text;
        return name ? { kind: 'class', name, fnNode: null, typeRefs: baseRefs(node) } : null;
      }
      case 'assignment': {
        const left = node.childForFieldName('left');
        if (isModuleLevel(node)) return left?.type === 'identifier' ? { kind: 'variable', name: left.text, fnNode: null } : null;
        if (parentSym?.kind === 'class' && isClassLevel(node)) return left?.type === 'identifier' ? fieldDecl(node, left.text) : null;
        const inInit = parentSym?.kind === 'method' && parentSym.name === '__init__' && grandparentSym?.kind === 'class';
        if (inInit && left?.type === 'attribute' && left.childForFieldName('object')?.text === 'self') {
          const name = left.childForFieldName('attribute')?.text;
          return name ? fieldDecl(node, name, { hoist: true }) : null;
        }
        return null;
      }
      case 'type_alias_statement': {
        const name = node.childForFieldName('left')?.text;
        return name ? { kind: 'type', name, fnNode: null } : null;
      }
      default:
        return null;
    }
  },

  callSite,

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
    if ((kind === 'method' || kind === 'property') && named.length > 0 && named[0].type === 'identifier' && (named[0].text === 'self' || named[0].text === 'cls')) {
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
