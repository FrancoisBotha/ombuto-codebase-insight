// Extraction spec for C (tree-sitter-c 0.24) (CCPP-002, epic 53 FR-258).
// See src/worker/parse/extractSymbols.js for how the walker calls these hooks,
// and cFamily.js for the helpers the C++ spec (CCPP-003) shares.
//
// Symbols (raw_symbol.kind), at file scope (nothing inside a function body is
// a symbol). C has one flat namespace for functions, variables and tags, so
// qualified_name is the name itself.
//   function   function_definition: `int f(void) { … }`, `static` ones,
//              K&R definitions (`int f(a, b) int a; char *b; { … }`), functions
//              returning pointers (`int *f(void)`, `int (*pick(int))(int)`) and
//              macro-wrapped definitions the grammar still reads as one
//              (`API_EXPORT(int) f(int a) { … }`; `DEFINE_HANDLER(name) { … }`
//              is named after the identifier in the parentheses). Prototypes
//              (`int f(int);`) are not symbols.
//   struct, union, enum   a struct_specifier / union_specifier / enum_specifier
//              with a body and a tag, wherever it is defined (alone, in a
//              typedef, in a declaration, nested in another struct). Anonymous
//              types and forward declarations (`struct s;`) are not recorded.
//   typedef    each declarator of a type_definition (`typedef struct p p_t;`,
//              `typedef int (*cmp_fn)(const void *, const void *);`)
//   variable   each declarator of a file-scope declaration that does not
//              declare a function: `int a = 1, *b, c[4];` is three, a function
//              pointer `int (*on_event)(int);` is one. An `extern` declaration
//              without an initialiser is a reference to a definition elsewhere,
//              not recorded.
//   field      each declarator of a field_declaration in a named struct or
//              union body (CCPP-006): `int x, y;` is two, a bit-field and a
//              function pointer `int (*cb)(int);` one each. Its parent is the
//              struct or union. The members of an anonymous struct or union
//              member (`union { int i; float f; };`) are fields of the enclosing
//              type; those of an unnamed type of a named field
//              (`struct { int a; } pos;`) are not recorded (pos is). A nested
//              named struct is a struct of its own, child of the outer one.
//   macro      a function-like macro, `#define MAX(a, b) …`. Macros have no
//              metrics: they are not functions and are not counted in
//              complexity. Object-like macros (`#define LIMIT 10`) are not
//              recorded.
// Code inside `#if` / `#ifdef` / `#else` branches is read like any other
// (every branch is parsed, epic 53 D2).
//
// Fields (CCPP-006, epic 53 FR-260): type_text is the declared type as
// written (`const char *`, `struct point`, `int[4]`, `int (*)(int)`;
// cFamily.js declaredTypeText); visibility is null (C has no access); fields
// are not exported. Every named type in a field's type is a field_type
// reference (raw_type_ref): a struct / union / enum tag (`struct point` →
// point) or a typedef name (`point_t`); primitives and the standard typedefs
// (size_t, uint32_t, FILE, ...; cFamily.js C_BUILTIN_TYPES) are not. A
// typedef records the named type it aliases as a field_type reference too
// (`typedef struct point point_t;` → point), so Transform (typeEdges.js) can
// follow a typedef'd field to its struct; a typedef is not a type, so that
// reference makes no edge of its own.
//
// is_exported follows linkage: a file-scope function or variable without
// `static` has external linkage and is exported; `static` is not. Types,
// typedefs and macros have no linkage and are not exported.
// has_doc: a Doxygen comment directly above the definition (the declaration
// for a variable, the typedef or declaration around a struct defined in one):
// a `/** … */` or `/*! … */` block, or a run of `///` or `//!` lines. A blank
// line or code between them breaks it. A function is also documented when a
// prototype of the same name carries such a comment, in the same file or in
// the paired header (x.c ↔ x.h in the same folder, the matching include/
// folder or an include/ next to it; cFamily.js pairedHeaderPaths), read
// through parseSource's readFile (linkHeaderDocs below).
// param_count: each parameter_declaration (a lone `void` is none), each K&R
// identifier and `...`; for a function returning a function pointer, its own
// parameter list.
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1), one per node:
//   if_statement, for_statement, while_statement, do_statement
//   case_statement with a value (`default:` is not counted)
//   conditional_expression (ternary)
//   binary_expression with && / ||
//
// NESTING (max_nesting, nesting_weight): the bodies of if / else, loops,
// switch and ternary branches nest one level deeper; a condition (and a for's
// initializer and update) stays at its level; `else if` stays at its if's
// level; a bare block `{ … }` adds no level.
//
// COGNITIVE COMPLEXITY (SonarSource "Cognitive Complexity", v1.5), computed
// per function:
//   +1 + nesting   if (not else-if), switch (once, not per case), for, while,
//                  do-while, ternary
//   +1 flat        else if, else, goto, each direct recursive call `f(...)` in f
//   +1 per run     of the same boolean operator && or || (parentheses do not
//                  break a run, `!` or a different operator does)
//   not counted    case / default labels, break, continue, return, and
//                  preprocessor conditionals (`#if`, `#ifdef`, `#else`, …):
//                  the code inside them counts as if they were not there.
//
// CALL SITES (CCPP-005): `f()` (call) and `s->fn()` / `s.fn()` (method, a call
// through a struct field), `(*fp)()` named as written; cFamily.js cCallSite.
//
// PARTIAL PARSES (epic 53 D2): the grammar does not run the preprocessor, so
// macros that change the syntax (an `#ifdef` branch per opening brace, macro
// keywords) leave ERROR nodes. `partialParse: true` tells parseSource to keep
// such a file: its definitions that parse cleanly (a definition whose own
// node holds an error is dropped) are its symbols, parse_status stays
// `parsed` and parse_error notes "parsed partially (macros)". It is `error`
// only when the grammar fails or no usable definition remains.
import {
  declaratorChain,
  declaresFunction,
  ownFunctionDeclarator,
  storageClasses,
  isStatic,
  parameterCount,
  hasDoxygenAbove,
  documentedPrototypes,
  pairedHeaderPaths,
  cCallSite,
  fieldOwnerDecl,
  declaredTypeText,
  typeRefsIn,
} from './cFamily.js';
import { operatorOf } from './treeUtils.js';

const STRUCTURAL = new Set(['for_statement', 'while_statement', 'do_statement', 'conditional_expression']);
const BOOLEAN_OPERATORS = new Set(['&&', '||']);
const TYPE_KINDS = new Map([
  ['struct_specifier', 'struct'],
  ['union_specifier', 'union'],
  ['enum_specifier', 'enum'],
]);
const FUNCTION_KINDS = new Set(['function', 'method']);
const LINKAGE_KINDS = new Set(['function', 'variable']);
/** Symbol kinds whose bodies hold fields. */
const FIELD_OWNERS = new Set(['struct', 'union']);

/** Header extensions a C source is paired with. */
export const C_HEADER_EXTENSIONS = Object.freeze(['.h']);

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze(['if_statement', 'for_statement', 'while_statement', 'do_statement', 'case_statement', 'conditional_expression', 'binary_expression']),
  binaryOperators: Object.freeze([...BOOLEAN_OPERATORS]),
});

/** True when `node` is one of `parent`'s children in field `field`. */
function inField(node, parent, field) {
  return parent.childrenForFieldName(field).some((c) => c.id === node.id);
}

/** Tree → names of its documented prototypes (cFamily.js documentedPrototypes). */
const prototypeDocs = new WeakMap();

function documentedInFile(node) {
  const tree = node.tree;
  let names = prototypeDocs.get(tree);
  if (!names) {
    names = documentedPrototypes(tree.rootNode);
    prototypeDocs.set(tree, names);
  }
  return names;
}

/** A struct / union / enum definition: the typedef or declaration around it carries its doc comment. */
function typeDecl(node) {
  if (!node.childForFieldName('body') || node.hasError) return null;
  const name = node.childForFieldName('name')?.text;
  if (!name) return null;
  const p = node.parent;
  const at = p && (p.type === 'type_definition' || p.type === 'declaration') ? p : node;
  return { kind: TYPE_KINDS.get(node.type), name, qualifiedName: name, fnNode: null, at };
}

/**
 * A struct, union or (C++) class field for one declarator of a
 * field_declaration (CCPP-006), or null. `at` is the field_declaration (its
 * doc comment), `owner` the declaration in the owning type's body (the
 * anonymous member's for a member of an anonymous struct or union).
 *
 * @param {import('web-tree-sitter').Node} node
 * @param {Set<string>} [typeParams]   C++ template parameters in scope
 */
export function fieldDecl(node, typeParams) {
  const owner = fieldOwnerDecl(node);
  if (!owner) return null;
  const name = declaratorChain(node)?.name.text;
  if (!name) return null;
  const fd = node.parent;
  return {
    kind: 'field',
    name,
    qualifiedName: name,
    fnNode: null,
    at: fd,
    owner,
    typeText: declaredTypeText(fd, node),
    typeRefs: typeRefsIn(fd.childForFieldName('type'), 'field_type', typeParams),
  };
}

/** A typedef or file-scope variable for one declarator of a type_definition or declaration. */
function declaratorDecl(node) {
  const p = node.parent;
  if (!p || p.hasError) return null;
  if (p.type === 'type_definition') {
    if (!inField(node, p, 'declarator')) return null;
    const name = declaratorChain(node)?.name.text;
    return name ? { kind: 'typedef', name, qualifiedName: name, fnNode: null, at: p, typeRefs: typeRefsIn(p.childForFieldName('type'), 'field_type') } : null;
  }
  if (p.type !== 'declaration' || !inField(node, p, 'declarator')) return null;
  if (declaresFunction(node)) return null; // a prototype
  if (node.type !== 'init_declarator' && storageClasses(p).includes('extern')) return null;
  const name = declaratorChain(node)?.name.text;
  return name ? { kind: 'variable', name, qualifiedName: name, fnNode: null, at: p } : null;
}

const isElseIf = (node) => node.parent?.type === 'else_clause';

/** The statement an else_clause holds (comments aside). */
const elseBody = (node) => node.namedChildren.find((c) => c.type !== 'comment') ?? null;

export const cSpec = Object.freeze({
  id: 'c',
  decisionPoints: DECISION_POINTS,
  partialParse: true,
  conditionFields: new Set(['condition', 'initializer', 'update', 'value']),
  parenTypes: new Set(['parenthesized_expression']),

  declaration(node, parentSym) {
    if (parentSym && FUNCTION_KINDS.has(parentSym.kind)) return null; // nothing in a function body is a symbol
    switch (node.type) {
      case 'function_definition': {
        if (node.hasError) return null;
        const name = declaratorChain(node.childForFieldName('declarator'))?.name.text;
        return name ? { kind: 'function', name, qualifiedName: name, fnNode: node } : null;
      }
      case 'struct_specifier':
      case 'union_specifier':
      case 'enum_specifier':
        return typeDecl(node);
      case 'preproc_function_def': {
        const name = node.childForFieldName('name')?.text;
        return name ? { kind: 'macro', name, qualifiedName: name, fnNode: null } : null;
      }
      default:
        if (node.parent?.type === 'field_declaration') return parentSym && FIELD_OWNERS.has(parentSym.kind) ? fieldDecl(node) : null;
        return declaratorDecl(node);
    }
  },

  isExported(node, decl) {
    return LINKAGE_KINDS.has(decl.kind) && !isStatic(decl.at ?? node);
  },

  hasDoc(node, decl) {
    if (hasDoxygenAbove(decl?.at ?? node)) return true;
    return decl?.kind === 'function' && documentedInFile(node).has(decl.name);
  },

  /**
   * A function documented on its prototype in the paired header counts as
   * documented (epic 53 FR-258). `parseFile(path)` parses another file of the
   * commit with the same grammar, or returns null.
   */
  linkHeaderDocs({ symbols, paths, parseFile }) {
    const undocumented = symbols.filter((s) => s.kind === 'function' && !s.hasDoc);
    if (undocumented.length === 0) return;
    const names = new Set();
    for (const p of paths) {
      for (const header of pairedHeaderPaths(p, C_HEADER_EXTENSIONS)) {
        const root = parseFile(header);
        if (root) for (const n of documentedPrototypes(root)) names.add(n);
      }
    }
    for (const s of undocumented) if (names.has(s.name)) s.hasDoc = true;
  },

  pairedHeaders: (path) => pairedHeaderPaths(path, C_HEADER_EXTENSIONS),

  callSite: cCallSite,

  paramCount(fnNode) {
    return parameterCount(ownFunctionDeclarator(fnNode.childForFieldName('declarator')));
  },

  /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
  classify(node) {
    const type = node.type;
    if (type === 'if_statement') return { decision: true, cognitive: isElseIf(node) ? 'elseif' : 'structural' };
    if (STRUCTURAL.has(type)) return { decision: true, cognitive: 'structural' };
    switch (type) {
      case 'switch_statement':
        return { decision: false, cognitive: 'structural' };
      case 'case_statement':
        return { decision: Boolean(node.childForFieldName('value')), cognitive: null };
      case 'else_clause':
        return { decision: false, cognitive: elseBody(node)?.type === 'if_statement' ? null : 'flat' };
      case 'goto_statement':
        return { decision: false, cognitive: 'flat' };
      case 'binary_expression': {
        const op = operatorOf(node);
        return op && BOOLEAN_OPERATORS.has(op) ? { decision: true, cognitive: 'boolean', operator: op } : { decision: false, cognitive: null };
      }
      default:
        return { decision: false, cognitive: null };
    }
  },

  booleanOperator(node) {
    if (node.type !== 'binary_expression') return null;
    const op = operatorOf(node);
    return op && BOOLEAN_OPERATORS.has(op) ? op : null;
  },

  isRecursiveCall(node, { name }) {
    if (node.type !== 'call_expression') return false;
    const fn = node.childForFieldName('function');
    return fn?.type === 'identifier' && fn.text === name;
  },
});
