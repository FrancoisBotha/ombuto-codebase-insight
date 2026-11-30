// Extraction spec for C++ (tree-sitter-cpp 0.23) (CCPP-003, epic 53 FR-258).
// See src/worker/parse/extractSymbols.js for how the walker calls these hooks,
// c.js for the C rules this spec extends, and cFamily.js for the helpers both
// share.
//
// Symbols (raw_symbol.kind). Everything the C spec records (function and
// variable definitions, struct / union / enum definitions, typedefs and
// function-like macros), plus:
//   namespace  a named namespace_definition, `namespace net { … }`; a nested
//              definition `namespace a::b::c { … }` is one symbol named `c`
//              and qualified `a::b::c`; inline namespaces count. An anonymous
//              namespace is not a symbol: its members are qualified without it.
//              A namespace reopened in several files (or twice in one) is a row
//              per definition; Size & Inventory counts it once per qualified
//              name (symbolQueries.js REOPENABLE_KINDS).
//   class      a class_specifier with a body and a name (struct_specifier is
//              `struct`, union_specifier `union`), at namespace scope or nested
//              in another class. Forward declarations (`class C;`) are not
//              recorded.
//   method     a function defined in a class body (inline methods, member
//              templates, constructors, destructors and operators), and an
//              out-of-line definition `void Client::send() { … }`, see below.
//   function   a function defined at namespace scope, a friend function defined
//              in a class (a function of the class's namespace), and a lambda
//              assigned to a named variable (`auto add = [](int a) { … };`),
//              also one declared inside a function body (qualified under that
//              function, `scaled::twice`). Other lambdas are not symbols: they
//              belong to their enclosing function and add nesting.
//   typedef    also a using-alias `using Handle = int;` (and an alias template).
//              using-directives (`using namespace std;`) and using-declarations
//              (`using std::string;`) declare nothing new and are not recorded.
// A template declaration's symbol is the templated entity (`template <class T>
// struct Box { … }` is the struct Box), spanning the `template` line, so its
// doc comment sits above that line. A function without a body (prototypes,
// `= default;`, `= delete;`, pure virtual) is not a symbol.
//   field      (CCPP-006) each declarator of a field_declaration in a class,
//              struct or union body that does not declare a function
//              (`int a, *b;` is two; static members too), with the C rules for
//              anonymous members (c.js). Qualified under its class
//              (`geo::Scene::shapes_`), with its access as visibility.
// Names as written: constructors `Client`, destructors `~Client`, operators
// `operator==`, `operator()`, `operator bool` (conversion operators).
//
// Qualified names join namespaces, classes and the name with `::`
// (net::http::Client::send). An out-of-line definition takes the namespaces
// around it plus its written qualifier, without template arguments
// (`namespace net { void http::Client::send() {} }` and `template <class T>
// void Box<T>::put(T)` are net::http::Client::send and Box::put), so it
// attaches to its class Client by qualified name, also when the class is
// declared in a header: a class's members come from both its header and its
// source, and the source adds no second class row. An out-of-line definition
// is a `method` unless its qualifier names a namespace the file opens and no
// class it defines (`int util::g() {}` after `namespace util { … }` is a
// function); a qualifier the file does not define (the class in a header) is a
// class. Its parentIndex is the namespace around it (null at file scope).
// Overloads share one qualified name; each symbol keeps its parameter list as
// written (whitespace collapsed) in `signature`, e.g. `(const char *buf)`.
//
// is_exported: at namespace scope, as for C: a function or variable without
// `static` has external linkage and is exported; a `const` or `constexpr`
// variable (not a pointer to const) without `extern` has internal linkage in
// C++ and is not exported. Classes, structs, unions, enums and named
// namespaces have external linkage in C++ (unlike C tags) and are exported;
// typedefs, aliases and macros have no linkage and are not. Anything inside an
// anonymous namespace, at any depth, is not exported. Class members (methods,
// nested types, aliases) follow their access, recorded in `visibility`:
// `public` members of an exported class are exported, `protected` and
// `private` ones are not; a class body starts `private`, a struct or union
// body `public`. An out-of-line member takes the access of its declaration in
// a class of the same file; when the class is elsewhere (its header) the
// access is unknown (visibility null) and the member is exported. Lambdas in a
// function body are not exported.
// has_doc: the C rule (a Doxygen block or `///` / `//!` run directly above the
// definition, the template line for a template), plus a documented declaration
// of the same qualified name: a prototype in the class body or namespace, in
// the same file or the paired header (x.cpp ↔ x.h / .hpp / .hh / .hxx / .h++,
// cFamily.js pairedHeaderPaths), so `/// Sends.` above `void send(int);` in
// the header's class documents `void Client::send(int) {}` in the source.
// param_count: as for C, plus optional (`int n = 4`) and variadic
// (`Args... args`) parameters; a lambda's own parameter list; template
// parameters are not counted.
//
// CLASS MEMBERS AND TYPE REFERENCES (CCPP-006, epic 53 FR-260; raw_type_ref,
// resolved by src/worker/transform/typeEdges.js):
//   bases      each base of a class / struct / union is an `extends` reference
//              of the class, named as written without template arguments
//              (`public ns::Counter<int>` → ns::Counter). The base clause as
//              written, access and `virtual` kept, is the class's type_text
//              (`public Named, protected virtual Tracked`); null without bases.
//   fields     type_text the declared type as written (`static constexpr
//              double`, `const Circle *`, `std::vector<std::unique_ptr<Shape>>`);
//              every named type in it, template arguments included, is a
//              field_type reference (std::vector, std::unique_ptr, Shape).
//   methods    an inline or out-of-line method's type_text is its return type
//              as written (`const Circle *`; null for constructors,
//              destructors and conversion operators), and the named types in it
//              are return_type references. A member prototype (`Circle
//              *largest() const;`, pure virtuals too) is no symbol: the named
//              types of its return type are return_type references of its class.
//   friends    `friend class Inspector;` (also struct / union, or a bare name)
//              is a `friend` reference of the class (an association); a friend
//              function is not a type reference.
// Template parameters in scope and builtins (cFamily.js C_BUILTIN_TYPES) are
// never references; `std::` names are, and stay external.
//
// DECISION POINTS (cyclomatic complexity = decision_points + 1): the C list,
// plus for_range_loop (range-for) and catch_clause.
//
// NESTING (max_nesting, nesting_weight): as for C, plus the bodies of range-for
// and catch.
//
// COGNITIVE COMPLEXITY (SonarSource v1.5): the C rules, plus
//   +1 + nesting   range-for, catch (each clause, `catch (...)` too; try adds
//                  nothing)
//   nesting        a lambda's body nests one level deeper in its enclosing
//                  function (no increment); a named lambda also gets its own
//                  metrics, starting at level 0.
//
// CALL SITES (CCPP-005): free and qualified calls (`ns::f()`, `::f()`,
// `Class::staticMethod()`: kind call, the qualifier the receiver), `.` / `->`
// calls (method) and constructors (`new Foo(...)`, `Foo x(...)`, `Foo x{...}`,
// `Foo{...}`: kind new); casts are not calls. cFamily.js cppCallSite. A call
// in a named lambda belongs to the lambda, other lambdas' to their enclosing
// function.
//
// PARTIAL PARSES (epic 53 D2): as for C (`partialParse`).
import {
  declaratorChain,
  declaresFunction,
  ownFunctionDeclarator,
  storageClasses,
  isStatic,
  parameterListCount,
  hasDoxygenAbove,
  pairedHeaderPaths,
  cppCallSite,
  typeNameOf,
  typeRefsIn,
  templateParamsAround,
  returnTypeText,
} from './cFamily.js';
import { cSpec, fieldDecl as cFieldDecl, DECISION_POINTS as C_DECISION_POINTS } from './c.js';
import { uniqueRefs } from './typeRefs.js';

const SEPARATOR = '::';
const CLASS_KINDS = new Map([
  ['class_specifier', 'class'],
  ['struct_specifier', 'struct'],
  ['union_specifier', 'union'],
  ['enum_specifier', 'enum'],
]);
/** Symbol kinds whose bodies hold members with access. */
const MEMBER_OWNERS = new Set(['class', 'struct', 'union']);
const FUNCTION_KINDS = new Set(['function', 'method']);
/** Kinds with external linkage when not in an anonymous namespace. */
const LINKED_TYPE_KINDS = new Set(['class', 'struct', 'union', 'enum', 'namespace']);
/** Children of a template_declaration that can be its templated entity. */
const TEMPLATED = new Set(['function_definition', 'class_specifier', 'struct_specifier', 'union_specifier', 'alias_declaration', 'template_declaration']);
/** Nodes the class / namespace index (indexOf) looks through: wrappers with file-scope or member code inside. */
const PASS_THROUGH = (t) => t.startsWith('preproc_if') || t === 'preproc_else' || t === 'preproc_elif' || t === 'preproc_elifdef' || t === 'ERROR' || t === 'template_declaration' || t === 'linkage_specification' || t === 'declaration_list';

/** Header extensions a C++ source is paired with. */
export const CPP_HEADER_EXTENSIONS = Object.freeze(['.h', '.hpp', '.hh', '.hxx', '.h++']);

/** Documented decision-point list (also read by tests). */
export const DECISION_POINTS = Object.freeze({
  nodeTypes: Object.freeze([...C_DECISION_POINTS.nodeTypes, 'for_range_loop', 'catch_clause']),
  binaryOperators: C_DECISION_POINTS.binaryOperators,
});

const qualify = (prefix, name) => (prefix ? `${prefix}${SEPARATOR}${name}` : name);
const collapse = (text) => text.replace(/\s+/g, ' ').trim();

/** The written name of a name node: `send`, `~Client`, `operator==`, `operator bool`. */
function nameText(node) {
  switch (node.type) {
    case 'destructor_name':
      return node.text.replace(/\s+/g, '');
    case 'operator_name':
      return collapse(node.text).replace(/^operator (?=[^A-Za-z_])/, 'operator').replace(/ (?=\[)/g, '');
    case 'operator_cast': {
      const paren = node.text.indexOf('(');
      return collapse(paren === -1 ? node.text : node.text.slice(0, paren));
    }
    case 'template_function':
    case 'template_type':
      return node.childForFieldName('name')?.text ?? node.text;
    default:
      return node.text;
  }
}

/** A qualifier segment without template arguments: `Box<T>` → `Box`. */
function scopeText(node) {
  if (node.type === 'template_type') return node.childForFieldName('name')?.text ?? node.text;
  return collapse(node.text.replace(/<[\s\S]*>/, ''));
}

/** A possibly qualified name node → { scopes: written qualifier segments, name, last: innermost name node }. */
function splitName(node) {
  const scopes = [];
  let n = node;
  while (n && n.type === 'qualified_identifier') {
    const scope = n.childForFieldName('scope');
    if (scope) scopes.push(scopeText(scope));
    n = n.childForFieldName('name');
  }
  return n ? { scopes, name: nameText(n), last: n } : null;
}

/** Segments of a namespace_definition's name (`a::b::c` → [a, b, c]), [] for an anonymous namespace. */
function namespaceSegments(node) {
  const name = node.childForFieldName('name');
  if (!name) return [];
  // `a::b::c` nests: nested_namespace_specifier(a, nested_namespace_specifier(b, c)).
  const segs = [];
  const walk = (n) => {
    if (n.type === 'nested_namespace_specifier') for (const c of n.namedChildren) walk(c);
    else if (n.type === 'namespace_identifier' || n.type === 'identifier') segs.push(n.text);
  };
  walk(name);
  return segs;
}

/** `public` / `protected` / `private` of an access_specifier. */
const accessOf = (node) => node.text.replace(':', '').trim();

/** Access a class body starts with: private for a class, public for a struct or union. */
const defaultAccess = (body) => (body.parent?.type === 'class_specifier' ? 'private' : 'public');

/**
 * Access of a member: the last access specifier before it in its class body,
 * else the body's default. `at` is the member's outermost node (its
 * template_declaration, field_declaration, ...). Null outside a class body.
 */
function memberAccess(at) {
  let n = at;
  while (n.parent && n.parent.type !== 'field_declaration_list') n = n.parent;
  const body = n.parent;
  if (!body) return null;
  for (let p = n.previousNamedSibling; p; p = p.previousNamedSibling) if (p.type === 'access_specifier') return accessOf(p);
  return defaultAccess(body);
}

/** True when `node` sits inside an anonymous namespace. */
function inAnonymousNamespace(node) {
  for (let p = node.parent; p; p = p.parent) if (p.type === 'namespace_definition' && !p.childForFieldName('name')) return true;
  return false;
}

/** Outermost node of a declaration: its template_declaration(s) when templated. */
function outermost(node) {
  let at = node;
  while (at.parent?.type === 'template_declaration') at = at.parent;
  return at;
}

/**
 * Per tree: the classes the file defines (qualified name → member name →
 * access), the namespaces it opens, and the qualified names of the functions
 * it declares (prototypes in namespaces and class bodies) with a Doxygen
 * comment above them.
 */
function buildIndex(root) {
  const index = { classes: new Map(), namespaces: new Set(), documented: new Set() };
  const addClass = (spec, prefix) => {
    const body = spec.childForFieldName('body');
    const nameNode = spec.childForFieldName('name');
    if (!body || !nameNode || spec.type === 'enum_specifier') return;
    const split = splitName(nameNode);
    const qn = qualify(prefix, [...split.scopes, split.name].join(SEPARATOR));
    if (!index.classes.has(qn)) index.classes.set(qn, new Map());
    scan(body, qn, { members: index.classes.get(qn), access: defaultAccess(body) });
  };
  const addDeclarators = (node, prefix, cls) => {
    const type = node.childForFieldName('type');
    if (type && CLASS_KINDS.has(type.type)) addClass(type, prefix);
    for (const d of node.childrenForFieldName('declarator')) {
      if (!declaresFunction(d)) continue;
      const split = splitName(declaratorChain(d).name);
      if (!split) continue;
      if (cls && split.scopes.length === 0 && !cls.members.has(split.name)) cls.members.set(split.name, cls.access);
      if (hasDoxygenAbove(outermost(node))) index.documented.add(qualify(prefix, [...split.scopes, split.name].join(SEPARATOR)));
    }
  };
  // `cls` is the class body being read: its member map and current access.
  function scan(node, prefix, cls) {
    for (const c of node.namedChildren) {
      const t = c.type;
      if (t === 'namespace_definition') {
        const segs = namespaceSegments(c);
        const qn = segs.length ? qualify(prefix, segs.join(SEPARATOR)) : prefix;
        if (segs.length) index.namespaces.add(qn);
        const body = c.childForFieldName('body');
        if (body) scan(body, qn, null);
      } else if (CLASS_KINDS.has(t)) {
        addClass(c, prefix);
      } else if (t === 'access_specifier' && cls) {
        cls.access = accessOf(c);
      } else if (t === 'declaration' || t === 'field_declaration') {
        addDeclarators(c, prefix, cls);
      } else if (t === 'function_definition' && cls) {
        const split = splitName(declaratorChain(c.childForFieldName('declarator'))?.name ?? c);
        if (split && split.scopes.length === 0 && !cls.members.has(split.name)) cls.members.set(split.name, cls.access);
      } else if (PASS_THROUGH(t)) {
        scan(c, prefix, cls);
      }
    }
  }
  scan(root, '', null);
  return index;
}

const indexes = new WeakMap();
function indexOf(node) {
  const tree = node.tree;
  let index = indexes.get(tree);
  if (!index) {
    index = buildIndex(tree.rootNode);
    indexes.set(tree, index);
  }
  return index;
}

/** The scopes an unqualified reference `name` from inside `prefix` can mean, innermost first. */
function candidates(prefix, written) {
  const segs = prefix ? prefix.split(SEPARATOR) : [];
  const out = [];
  for (let i = segs.length; i >= 0; i--) out.push(qualify(segs.slice(0, i).join(SEPARATOR), written));
  return out;
}

/** An out-of-line definition `Q::name`: { kind, visibility } (see the header). */
function outOfLine(node, prefix, scopes, name) {
  const index = indexOf(node);
  const written = scopes.join(SEPARATOR);
  const scopeQns = candidates(prefix, written);
  const cls = scopeQns.find((q) => index.classes.has(q));
  if (cls) return { kind: 'method', visibility: index.classes.get(cls).get(name) ?? null };
  const last = scopes.at(-1);
  if (name === last || name === `~${last}`) return { kind: 'method', visibility: null };
  if (scopeQns.some((q) => index.namespaces.has(q))) return { kind: 'function', visibility: null };
  return { kind: 'method', visibility: null };
}

/** The parameter_list of a function definition or lambda, or null. */
function ownParams(fnNode) {
  if (fnNode.type === 'lambda_expression') return fnNode.childForFieldName('declarator')?.childForFieldName('parameters') ?? null;
  const declarator = fnNode.childForFieldName('declarator');
  const own = ownFunctionDeclarator(declarator);
  if (own) return own.childForFieldName('parameters');
  let name = declaratorChain(declarator)?.name;
  while (name?.type === 'qualified_identifier') name = name.childForFieldName('name');
  if (name?.type === 'operator_cast') return name.childForFieldName('declarator')?.childForFieldName('parameters') ?? null;
  return null;
}

const signatureOf = (fnNode) => {
  const params = ownParams(fnNode);
  return params ? collapse(params.text) : null;
};

/** The namespace prefix of a class symbol (its qualified name without its own name). */
function enclosingScope(classSym) {
  const qn = classSym.qualifiedName ?? '';
  const own = `${SEPARATOR}${classSym.name}`;
  return qn.endsWith(own) ? qn.slice(0, -own.length) : '';
}

/** Return type text and return_type references of a method definition (CCPP-006). */
function methodReturn(fnDef) {
  return {
    typeText: returnTypeText(fnDef, fnDef.childForFieldName('declarator')),
    typeRefs: typeRefsIn(fnDef.childForFieldName('type'), 'return_type', templateParamsAround(fnDef)),
  };
}

/** Name nodes a base clause or friend declaration names its types with. */
const CLASS_NAME_NODES = new Set(['type_identifier', 'qualified_identifier', 'template_type']);

/**
 * A class's own type references (see CLASS MEMBERS AND TYPE REFERENCES in the
 * header): its bases, the return types of its member prototypes and its
 * friend classes; and its base clause as written (null without one).
 */
function classRefs(spec) {
  const typeParams = templateParamsAround(spec);
  const refs = [];
  const clause = spec.namedChildren.find((c) => c.type === 'base_class_clause');
  for (const c of clause?.namedChildren ?? []) {
    if (!CLASS_NAME_NODES.has(c.type)) continue;
    const base = typeNameOf(c);
    if (base && !typeParams.has(base.name)) refs.push({ kind: 'extends', target: base.name, line: c.startPosition.row + 1 });
  }
  const scan = (node, params) => {
    for (const c of node.namedChildren) {
      if (c.type === 'field_declaration' || c.type === 'declaration') {
        if (c.childrenForFieldName('declarator').some((d) => declaresFunction(d))) refs.push(...typeRefsIn(c.childForFieldName('type'), 'return_type', params));
      } else if (c.type === 'template_declaration') {
        scan(c, templateParamsAround(c));
      } else if (c.type === 'friend_declaration') {
        for (const n of c.namedChildren) {
          const friend = CLASS_NAME_NODES.has(n.type) ? typeNameOf(n) : null;
          if (friend) refs.push({ kind: 'friend', target: friend.name, line: n.startPosition.row + 1 });
        }
      } else if (c.type.startsWith('preproc_if') || c.type === 'preproc_else' || c.type === 'preproc_elif' || c.type === 'preproc_elifdef') {
        scan(c, params);
      }
    }
  };
  const body = spec.childForFieldName('body');
  if (body) scan(body, typeParams);
  const typeText = clause ? collapse(clause.text.replace(/^:/, '')).replace(/\s+,/g, ',') : null;
  return { typeRefs: uniqueRefs(refs), typeText: typeText || null };
}

/** A class field (CCPP-006): the C field rules, qualified under its class, with its access. */
function memberField(node, parentSym) {
  const decl = cFieldDecl(node, templateParamsAround(node));
  if (!decl) return null;
  return { ...decl, qualifiedName: qualify(parentSym.qualifiedName ?? '', decl.name), visibility: memberAccess(decl.owner) };
}

/** A function_definition (inline method, free function, out-of-line member, friend); `at` is its outermost node. */
function functionDecl(fnDef, parentSym, at) {
  if (fnDef.hasError || !fnDef.childForFieldName('body')) return null;
  const chain = declaratorChain(fnDef.childForFieldName('declarator'));
  const split = chain && splitName(chain.name);
  if (!split || !split.name) return null;
  const prefix = parentSym?.qualifiedName ?? '';
  const base = { name: split.name, fnNode: fnDef, at, signature: signatureOf(fnDef) };
  if (at.parent?.type === 'friend_declaration') {
    const scope = parentSym && MEMBER_OWNERS.has(parentSym.kind) ? enclosingScope(parentSym) : prefix;
    return { ...base, kind: 'function', qualifiedName: qualify(scope, split.name), at: at.parent };
  }
  if (split.scopes.length === 0) {
    if (parentSym && MEMBER_OWNERS.has(parentSym.kind)) return { ...base, ...methodReturn(fnDef), kind: 'method', qualifiedName: qualify(prefix, split.name), visibility: memberAccess(at) };
    return { ...base, kind: 'function', qualifiedName: qualify(prefix, split.name) };
  }
  const { kind, visibility } = outOfLine(fnDef, prefix, split.scopes, split.name);
  const ret = kind === 'method' ? methodReturn(fnDef) : {};
  return { ...base, ...ret, kind, qualifiedName: qualify(prefix, [...split.scopes, split.name].join(SEPARATOR)), visibility, outOfLine: true };
}

/** A class / struct / union / enum definition with a body and a name. */
function classDecl(node, parentSym, at) {
  if (!node.childForFieldName('body') || node.hasError) return null;
  const nameNode = node.childForFieldName('name');
  const split = nameNode && splitName(nameNode);
  if (!split || !split.name) return null;
  let decl = at;
  if (decl === node) {
    const p = node.parent;
    if (p && (p.type === 'type_definition' || p.type === 'declaration' || p.type === 'field_declaration')) decl = p;
  }
  const qualifiedName = qualify(parentSym?.qualifiedName ?? '', [...split.scopes, split.name].join(SEPARATOR));
  const member = parentSym && MEMBER_OWNERS.has(parentSym.kind);
  const kind = CLASS_KINDS.get(node.type);
  const refs = kind === 'enum' ? {} : classRefs(node);
  return { kind, name: split.name, qualifiedName, fnNode: null, at: decl, visibility: member ? memberAccess(decl) : undefined, ...refs };
}

/** `using Name = Type;` as a typedef. */
function aliasDecl(node, parentSym, at) {
  const name = node.childForFieldName('name')?.text;
  if (!name || node.hasError) return null;
  const member = parentSym && MEMBER_OWNERS.has(parentSym.kind);
  return { kind: 'typedef', name, qualifiedName: qualify(parentSym?.qualifiedName ?? '', name), fnNode: null, at, visibility: member ? memberAccess(at) : undefined };
}

/** A lambda assigned to a named variable (`auto f = [](int a) { … };`) as a function. */
function lambdaDecl(node, parentSym, local) {
  if (node.type !== 'init_declarator' || node.parent?.type !== 'declaration') return null;
  const value = node.childForFieldName('value');
  if (value?.type !== 'lambda_expression' || node.parent.hasError) return null;
  const nameNode = declaratorChain(node.childForFieldName('declarator'))?.name;
  if (!nameNode || nameNode.type !== 'identifier') return null;
  const name = nameNode.text;
  return { kind: 'function', name, qualifiedName: qualify(parentSym?.qualifiedName ?? '', name), fnNode: value, at: node.parent, lambda: true, local, signature: signatureOf(value) };
}

/** The templated entity of a template_declaration (through nested template headers), or null. */
function templatedEntity(node) {
  let entity = node;
  while (entity?.type === 'template_declaration') entity = entity.namedChildren.find((c) => TEMPLATED.has(c.type)) ?? null;
  return entity;
}

/** True when a namespace-scope variable has external linkage (C rules plus C++ const). */
function variableLinkage(decl, declarator) {
  const storage = storageClasses(decl);
  if (storage.includes('static')) return false;
  if (storage.includes('extern')) return true;
  const qualifiers = decl.namedChildren.filter((c) => c.type === 'type_qualifier').map((c) => c.text);
  if (qualifiers.includes('constexpr')) return false;
  const pointers = (declaratorChain(declarator)?.path ?? []).filter((p) => p.type === 'pointer_declarator');
  if (pointers.length === 0) return !qualifiers.includes('const');
  // `const char *p` points to const (external); `char *const p` is const (internal).
  return !pointers.at(-1).namedChildren.some((c) => c.type === 'type_qualifier' && c.text === 'const');
}

/** C rules (typedefs, variables, macros) with C++ qualified names. */
function cDecl(node, parentSym) {
  const decl = cSpec.declaration(node, null);
  if (!decl || (decl.kind !== 'typedef' && decl.kind !== 'variable' && decl.kind !== 'macro')) return null;
  const member = parentSym && MEMBER_OWNERS.has(parentSym.kind);
  if (decl.kind === 'variable') {
    if (member) return null; // class fields are memberField's (field_declaration declarators)
    const nameNode = declaratorChain(node)?.name;
    if (nameNode?.type !== 'identifier') return null; // `int Client::count = 0;` defines a member
  }
  return {
    ...decl,
    qualifiedName: decl.kind === 'macro' ? decl.name : qualify(parentSym?.qualifiedName ?? '', decl.name),
    visibility: member && decl.kind !== 'macro' ? memberAccess(decl.at ?? node) : undefined,
    declarator: decl.kind === 'variable' ? node : undefined,
  };
}

const STRUCTURAL = new Set(['for_range_loop', 'catch_clause']);

export const cppSpec = Object.freeze({
  id: 'cpp',
  decisionPoints: DECISION_POINTS,
  partialParse: true,
  conditionFields: new Set([...cSpec.conditionFields, 'right', 'parameters']),
  parenTypes: cSpec.parenTypes,

  declaration(node, parentSym) {
    if (parentSym && FUNCTION_KINDS.has(parentSym.kind)) return lambdaDecl(node, parentSym, true); // only named lambdas in a function body
    if (node.parent?.type === 'template_declaration') return null; // the template_declaration is the symbol
    switch (node.type) {
      case 'namespace_definition': {
        const segs = namespaceSegments(node);
        if (segs.length === 0 || node.hasError) return null;
        return { kind: 'namespace', name: segs.at(-1), qualifiedName: qualify(parentSym?.qualifiedName ?? '', segs.join(SEPARATOR)), fnNode: null };
      }
      case 'template_declaration': {
        const entity = templatedEntity(node);
        if (!entity) return null;
        if (entity.type === 'function_definition') return functionDecl(entity, parentSym, node);
        if (entity.type === 'alias_declaration') return aliasDecl(entity, parentSym, node);
        return classDecl(entity, parentSym, node);
      }
      case 'function_definition':
        return functionDecl(node, parentSym, node);
      case 'class_specifier':
      case 'struct_specifier':
      case 'union_specifier':
      case 'enum_specifier':
        return classDecl(node, parentSym, node);
      case 'alias_declaration':
        return aliasDecl(node, parentSym, node);
      default:
        if (node.parent?.type === 'field_declaration') return parentSym && MEMBER_OWNERS.has(parentSym.kind) ? memberField(node, parentSym) : null;
        return lambdaDecl(node, parentSym, false) ?? cDecl(node, parentSym);
    }
  },

  isExported(node, decl, parentSym) {
    if (inAnonymousNamespace(node)) return false;
    if (decl.local) return false;
    if (decl.visibility) return decl.visibility === 'public' && (!parentSym || !MEMBER_OWNERS.has(parentSym.kind) || parentSym.isExported);
    if (decl.lambda || decl.kind === 'variable') return variableLinkage(decl.at, decl.declarator ?? node);
    if (decl.kind === 'function') return !isStatic(decl.at ?? node);
    if (decl.kind === 'method') return true; // out of line, class elsewhere: access unknown
    return LINKED_TYPE_KINDS.has(decl.kind);
  },

  hasDoc(node, decl) {
    if (hasDoxygenAbove(decl?.at ?? node)) return true;
    return Boolean(decl && FUNCTION_KINDS.has(decl.kind) && !decl.lambda && indexOf(node).documented.has(decl.qualifiedName));
  },

  /**
   * A function or method documented on its declaration in the paired header
   * counts as documented, by qualified name. `parseFile(path)` parses another
   * file of the commit with the same grammar, or returns null.
   */
  linkHeaderDocs({ symbols, paths, parseFile }) {
    const undocumented = symbols.filter((s) => FUNCTION_KINDS.has(s.kind) && !s.hasDoc);
    if (undocumented.length === 0) return;
    const names = new Set();
    for (const p of paths) {
      for (const header of pairedHeaderPaths(p, CPP_HEADER_EXTENSIONS)) {
        const root = parseFile(header);
        if (root) for (const n of buildIndex(root).documented) names.add(n);
      }
    }
    for (const s of undocumented) if (names.has(s.qualifiedName)) s.hasDoc = true;
  },

  pairedHeaders: (path) => pairedHeaderPaths(path, CPP_HEADER_EXTENSIONS),

  callSite: cppCallSite,

  paramCount(fnNode) {
    return parameterListCount(ownParams(fnNode));
  },

  /** @returns {{decision: boolean, cognitive: 'structural'|'elseif'|'flat'|'function'|'boolean'|null, operator?: string}} */
  classify(node) {
    if (STRUCTURAL.has(node.type)) return { decision: true, cognitive: 'structural' };
    if (node.type === 'lambda_expression') return { decision: false, cognitive: 'function' };
    return cSpec.classify(node);
  },

  booleanOperator: cSpec.booleanOperator,

  isRecursiveCall: cSpec.isRecursiveCall,
});
