// Helpers shared by the C and C++ extraction specs (CCPP-002, epic 53 FR-258):
// declarator unwrapping, linkage, Doxygen comments, documented prototypes and
// header pairing; and (CCPP-006) fields, declared and return type text, and
// the named types in a type as type references. The C spec is src/worker/parse/languages/c.js; the C++ spec
// (CCPP-003, cpp.js) reuses these. Pure functions over web-tree-sitter nodes and
// paths. The C++-only node types below (reference declarators, qualified,
// operator and destructor names, variadic parameters) never occur in a C tree.

/** Declarator wrappers that hold the inner declarator in their `declarator` field. */
const FIELD_WRAPPERS = new Set(['init_declarator', 'pointer_declarator', 'array_declarator', 'function_declarator', 'attributed_declarator']);
/**
 * Names a declarator ends in: variables and functions (identifier), typedefs
 * (type_identifier), and in C++ qualified names (`Client::send`), operators
 * (`operator==`, `operator bool`), destructors (`~Client`) and template
 * specialisations (`f<int>`).
 */
const NAME_NODES = new Set(['identifier', 'type_identifier', 'field_identifier', 'qualified_identifier', 'operator_name', 'operator_cast', 'destructor_name', 'template_function']);
/** Declarator wrappers that hold the inner declarator as their first named child (C++ `&` / `&&`). */
const CHILD_WRAPPERS = new Set(['parenthesized_declarator', 'reference_declarator']);

/** The inner declarator of one wrapper level, or null. */
function innerDeclarator(node) {
  if (FIELD_WRAPPERS.has(node.type)) return node.childForFieldName('declarator');
  if (CHILD_WRAPPERS.has(node.type)) return node.namedChildren.find((c) => c.type !== 'comment') ?? null;
  return null;
}

/**
 * The declarator chain from `declarator` down to the name it declares:
 * { name, path } where `path` lists the wrapper nodes outermost first, or
 * null when it declares no name (abstract declarators).
 *
 * @param {import('web-tree-sitter').Node|null} declarator
 */
export function declaratorChain(declarator) {
  const path = [];
  let node = declarator;
  while (node) {
    if (NAME_NODES.has(node.type)) return { name: node, path };
    path.push(node);
    node = innerDeclarator(node);
  }
  return null;
}

/**
 * True when the declarator declares a function (`int f(void)`, `int *f(void)`),
 * false for a variable, including a pointer to a function (`int (*f)(void)`):
 * the declarator operator closest to the name decides, as in C.
 */
export function declaresFunction(declarator) {
  const chain = declaratorChain(declarator);
  if (!chain) return false;
  for (let i = chain.path.length - 1; i >= 0; i--) {
    const t = chain.path[i].type;
    if (t === 'parenthesized_declarator' || t === 'attributed_declarator' || t === 'reference_declarator') continue;
    return t === 'function_declarator';
  }
  return false;
}

/** The function_declarator closest to the declared name (a function's own parameter list), or null. */
export function ownFunctionDeclarator(declarator) {
  const chain = declaratorChain(declarator);
  if (!chain) return null;
  for (let i = chain.path.length - 1; i >= 0; i--) if (chain.path[i].type === 'function_declarator') return chain.path[i];
  return null;
}

/** The storage class keywords of a declaration or definition (`static`, `extern`, ...). */
export function storageClasses(node) {
  return node.namedChildren.filter((c) => c.type === 'storage_class_specifier').map((c) => c.text);
}

/** True when the declaration or definition has internal linkage (`static`). */
export const isStatic = (node) => storageClasses(node).includes('static');

/** Parameter node types: declarations (C++ also optional, `T x = 1`, and variadic, `Args... a`), K&R identifiers, and `...`. */
const PARAMETER_TYPES = new Set(['parameter_declaration', 'optional_parameter_declaration', 'variadic_parameter_declaration', 'identifier', 'variadic_parameter']);

/**
 * Parameter count of a parameter_list: each parameter_declaration (a lone
 * `void` is none), each K&R identifier, and `...`.
 */
export function parameterListCount(params) {
  if (!params) return 0;
  const list = params.namedChildren.filter((c) => c.type !== 'comment');
  if (list.length === 1 && list[0].type === 'parameter_declaration' && !list[0].childForFieldName('declarator') && list[0].childForFieldName('type')?.text === 'void') return 0;
  return list.filter((c) => PARAMETER_TYPES.has(c.type)).length;
}

/** Parameter count of a function_declarator's parameter list (parameterListCount). */
export function parameterCount(fnDeclarator) {
  return parameterListCount(fnDeclarator?.childForFieldName('parameters') ?? null);
}

/** True for a Doxygen comment: `/** … *\/` or `/*! … *\/` (not the empty `/**\/`), or a `///` / `//!` line. */
export function isDoxygenComment(text) {
  if (text.startsWith('/**')) return text !== '/**/' && !text.startsWith('/***');
  if (text.startsWith('/*!')) return true;
  if (text.startsWith('///')) return !text.startsWith('////');
  return text.startsWith('//!');
}

/**
 * True when a Doxygen comment sits directly above `node` (on the line before
 * it, or ending on its first line): the last line of a `///` / `//!` run, or a
 * block. A blank line or code in between breaks it.
 */
export function hasDoxygenAbove(node) {
  const prev = node.previousSibling;
  if (!prev || prev.type !== 'comment') return false;
  const gap = node.startPosition.row - prev.endPosition.row;
  if (gap !== 0 && gap !== 1) return false;
  return isDoxygenComment(prev.text);
}

/** Every direct child of `node`, descending into preprocessor conditionals and ERROR nodes (where file-scope code can sit). */
function* fileScopeNodes(node) {
  for (const c of node.namedChildren) {
    if (c.type.startsWith('preproc_if') || c.type === 'preproc_else' || c.type === 'preproc_elif' || c.type === 'preproc_elifdef' || c.isError) {
      yield* fileScopeNodes(c);
    } else {
      yield c;
    }
  }
}

/**
 * Names of the functions a file declares with a prototype that carries a
 * Doxygen comment (`/** Length. *\/ int point_len(int x);`), at file scope.
 *
 * @param {import('web-tree-sitter').Node} root
 * @returns {Set<string>}
 */
export function documentedPrototypes(root) {
  const names = new Set();
  for (const node of fileScopeNodes(root)) {
    if (node.type !== 'declaration' || !hasDoxygenAbove(node)) continue;
    for (const d of node.childrenForFieldName('declarator')) {
      if (!declaresFunction(d)) continue;
      const chain = declaratorChain(d);
      if (chain) names.add(chain.name.text);
    }
  }
  return names;
}

// CALL SITES (CCPP-005, epic 53 FR-260): the callSite hook of both specs
// (src/worker/parse/extractSymbols.js), one raw_call row per site:
//   call    no object: `f()`; a qualified call `ns::f()` / `Class::staticMethod()`
//           with the qualifier as written (template arguments dropped) as the
//           receiver, `::` for the global scope (`::f()`); a call through a
//           parenthesised function pointer, `(*fp)(x)`, named as written
//   method  through `.` or `->`: `obj.f()`, `p->f()`, `this->f()`, the object
//           expression the receiver
//   new     C++ constructors: `new Foo(...)`, `Foo x(...)` / `Foo x{...}`
//           (a declaration with a class type and arguments), and `Foo{...}`;
//           the type's qualifier is the receiver. `Foo(...)` is a plain call
//           the resolver maps to the constructor. `Foo x;` and member
//           initialisers (`: r_(r)`) are not recorded.
// C has only `call` and `method` (a call through a struct field is a call
// through a function pointer). C++ casts (`static_cast<T>(x)`, ...) are not
// calls; other callees (lambdas called in place, `a[i](x)`, `f()(x)`) are
// skipped. Function-like macros look like calls and are recorded; resolution
// leaves them unresolved (callEdges.js).

/** C++ cast keywords the grammar reads as template calls. */
const CASTS = new Set(['static_cast', 'dynamic_cast', 'reinterpret_cast', 'const_cast']);
/** Type nodes that can name a class (not primitive types or `auto`). */
const CLASS_TYPES = new Set(['type_identifier', 'qualified_identifier', 'template_type']);
/** Longest `(*fp)` callee name kept. */
const MAX_POINTER_CALLEE = 80;

const collapseSpace = (text) => text.replace(/\s+/g, '');

/** A qualifier segment as written, without template arguments (`vector<int>` → `vector`). */
function scopeSegment(node) {
  if (node.type === 'template_type') return node.childForFieldName('name')?.text ?? null;
  return collapseSpace(node.text.replace(/<[\s\S]*>/, ''));
}

/**
 * A possibly qualified, possibly templated name node → { receiver, name,
 * nameNode }: `ns::C::f<int>` → receiver `ns::C`, name `f`; `::f` → `::`.
 */
function qualifiedCallee(node) {
  const scopes = [];
  let global = false;
  let n = node;
  for (let guard = 0; n && guard < 32; guard++) {
    if (n.type === 'qualified_identifier') {
      const scope = n.childForFieldName('scope');
      if (scope) {
        const seg = scopeSegment(scope);
        if (!seg) return null;
        scopes.push(seg);
      } else if (scopes.length === 0) global = true;
      n = n.childForFieldName('name');
    } else if (n.type === 'dependent_name') {
      n = n.namedChildren[0] ?? null;
    } else if (n.type === 'template_function' || n.type === 'template_type' || n.type === 'template_method') {
      n = n.childForFieldName('name');
    } else break;
  }
  if (!n || !/^(?:identifier|type_identifier|field_identifier|destructor_name|operator_name)$/.test(n.type)) return null;
  const qualifier = scopes.join('::');
  const receiver = global ? `::${qualifier}` : qualifier || null;
  return { receiver, name: collapseSpace(n.text), nameNode: n };
}

/** A call_expression's site, or null. */
function callExpressionSite(node, cpp) {
  const fn = node.childForFieldName('function');
  if (!fn) return null;
  switch (fn.type) {
    case 'identifier':
      return { calleeName: fn.text, receiver: null, kind: 'call', nameNode: fn };
    case 'field_expression': {
      const field = fn.childForFieldName('field');
      const object = fn.childForFieldName('argument');
      const callee = field && (cpp ? qualifiedCallee(field) : field.type === 'field_identifier' ? { name: field.text, nameNode: field } : null);
      if (!callee || !object) return null;
      return { calleeName: callee.name, receiver: object.text, kind: 'method', nameNode: callee.nameNode };
    }
    case 'parenthesized_expression': {
      const text = collapseSpace(fn.text);
      return text.length <= MAX_POINTER_CALLEE ? { calleeName: text, receiver: null, kind: 'call', nameNode: fn } : null;
    }
    case 'qualified_identifier':
    case 'template_function':
    case 'dependent_name': {
      if (!cpp) return null;
      const callee = qualifiedCallee(fn);
      if (!callee || CASTS.has(callee.name)) return null;
      return { calleeName: callee.name, receiver: callee.receiver, kind: 'call', nameNode: callee.nameNode };
    }
    default:
      return null;
  }
}

/** A constructor call on the class type node `type`, or null. */
function constructorSite(type) {
  if (!type || !CLASS_TYPES.has(type.type)) return null;
  const callee = qualifiedCallee(type);
  return callee ? { calleeName: callee.name, receiver: callee.receiver, kind: 'new', nameNode: callee.nameNode } : null;
}

/** The callSite hook of the C spec. */
export function cCallSite(node) {
  return node.type === 'call_expression' ? callExpressionSite(node, false) : null;
}

/** The callSite hook of the C++ spec. */
export function cppCallSite(node) {
  switch (node.type) {
    case 'call_expression':
      return callExpressionSite(node, true);
    case 'new_expression':
    case 'compound_literal_expression':
      return constructorSite(node.childForFieldName('type'));
    case 'init_declarator': {
      const value = node.childForFieldName('value');
      if (!value || (value.type !== 'argument_list' && value.type !== 'initializer_list')) return null;
      const decl = node.parent;
      if (decl?.type !== 'declaration') return null;
      return constructorSite(decl.childForFieldName('type'));
    }
    default:
      return null;
  }
}

/**
 * Header paths paired with a source file (`x.c` ↔ `x.h`), most likely first:
 * the same folder; the same path with its last `src` folder replaced by
 * `include` (or under a root `include/` when there is no `src`); and an
 * `include/` folder next to the source's folder (`src/net/x.c` →
 * `src/include/x.h`). [] for a header.
 *
 * @param {string} sourcePath   repo-relative, `/`-separated
 * @param {string[]} headerExtensions   e.g. ['.h']
 * @returns {string[]}
 */
export function pairedHeaderPaths(sourcePath, headerExtensions) {
  const slash = sourcePath.lastIndexOf('/');
  const dir = slash === -1 ? '' : sourcePath.slice(0, slash);
  const file = sourcePath.slice(slash + 1);
  const dot = file.lastIndexOf('.');
  if (dot <= 0) return [];
  const ext = file.slice(dot).toLowerCase();
  if (headerExtensions.includes(ext)) return [];
  const stem = file.slice(0, dot);
  const parts = dir === '' ? [] : dir.split('/');
  const dirs = [dir];
  const src = parts.lastIndexOf('src');
  if (src !== -1) dirs.push([...parts.slice(0, src), 'include', ...parts.slice(src + 1)].join('/'));
  else dirs.push(['include', ...parts].join('/'));
  if (parts.length > 0) dirs.push([...parts.slice(0, -1), 'include'].join('/'));
  const out = [];
  for (const d of dirs) {
    for (const h of headerExtensions) {
      const p = d === '' ? `${stem}${h}` : `${d}/${stem}${h}`;
      if (!out.includes(p)) out.push(p);
    }
  }
  return out;
}

// --- members and type references (CCPP-006, epic 53 FR-260) ------------------

/** Struct / union / class / enum specifiers: as a type they name their tag. */
const TAG_SPECIFIERS = new Set(['struct_specifier', 'union_specifier', 'class_specifier', 'enum_specifier']);
/** Type nodes that never name a repo type. */
const NO_TYPE_NODES = new Set(['primitive_type', 'sized_type_specifier', 'auto', 'placeholder_type_specifier', 'decltype', 'type_qualifier', 'storage_class_specifier', 'comment']);

/**
 * Type names that are never repo types: the standard C typedefs (stddef.h,
 * stdint.h, stdio.h, stdarg.h, time.h, ...). A `std::` name stays: it is an
 * external reference, like a library type in any other language.
 */
export const C_BUILTIN_TYPES = Object.freeze(
  new Set([
    'size_t', 'ssize_t', 'ptrdiff_t', 'intptr_t', 'uintptr_t', 'intmax_t', 'uintmax_t', 'off_t', 'time_t', 'clock_t', 'wchar_t', 'char8_t',
    'char16_t', 'char32_t', 'bool', 'nullptr_t', 'max_align_t', 'va_list', 'FILE', 'fpos_t', 'pid_t', 'mode_t', 'errno_t',
    'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t',
    'int_least8_t', 'int_least16_t', 'int_least32_t', 'int_least64_t', 'uint_least8_t', 'uint_least16_t', 'uint_least32_t', 'uint_least64_t',
    'int_fast8_t', 'int_fast16_t', 'int_fast32_t', 'int_fast64_t', 'uint_fast8_t', 'uint_fast16_t', 'uint_fast32_t', 'uint_fast64_t',
  ]),
);

/** A qualifier or name segment without template arguments: `Box<T>` → `Box`. */
function segmentText(node) {
  if (node.type === 'template_type') return node.childForFieldName('name')?.text ?? node.text;
  return node.text.replace(/<[\s\S]*>/, '').replace(/\s+/g, '');
}

/**
 * A type name node as written without template arguments (`ns::Box<T>` →
 * `ns::Box`) and the template argument lists inside it: { name, args }, or
 * null when the node is not a name.
 *
 * @param {import('web-tree-sitter').Node|null} node
 */
export function typeNameOf(node) {
  if (!node) return null;
  if (node.type === 'type_identifier' || node.type === 'namespace_identifier' || node.type === 'identifier') return { name: node.text, args: [] };
  if (node.type === 'template_type') {
    const args = node.childForFieldName('arguments');
    return { name: segmentText(node), args: args ? [args] : [] };
  }
  if (node.type !== 'qualified_identifier') return null;
  const segs = [];
  const args = [];
  let n = node;
  while (n && n.type === 'qualified_identifier') {
    const scope = n.childForFieldName('scope');
    if (scope) {
      segs.push(segmentText(scope));
      if (scope.type === 'template_type' && scope.childForFieldName('arguments')) args.push(scope.childForFieldName('arguments'));
    }
    n = n.childForFieldName('name');
  }
  if (!n) return null;
  segs.push(segmentText(n));
  if (n.type === 'template_type' && n.childForFieldName('arguments')) args.push(n.childForFieldName('arguments'));
  return { name: segs.join('::'), args };
}

/**
 * Every named type inside a type node as type references { kind, target,
 * line }, in source order without repeats: type names (`Shape`, a typedef
 * name `point_t`), qualified names without template arguments
 * (`std::vector`), their template arguments (`Shape` in
 * `std::vector<Shape>`), and the tag of a struct / union / class / enum
 * specifier (`struct point` → point, with or without a body). Primitive
 * types, C_BUILTIN_TYPES and the names in `typeParams` are left out.
 *
 * @param {import('web-tree-sitter').Node|null} typeNode
 * @param {string} kind   field_type | return_type
 * @param {Set<string>} [typeParams]   template parameters in scope
 */
export function typeRefsIn(typeNode, kind, typeParams = new Set()) {
  const out = [];
  const seen = new Set();
  const add = (target, node) => {
    if (!target || seen.has(target) || typeParams.has(target) || C_BUILTIN_TYPES.has(target)) return;
    seen.add(target);
    out.push({ kind, target, line: node.startPosition.row + 1 });
  };
  const walk = (n) => {
    if (!n || NO_TYPE_NODES.has(n.type)) return;
    if (TAG_SPECIFIERS.has(n.type)) {
      const tag = typeNameOf(n.childForFieldName('name'));
      if (tag) add(tag.name, n);
      return; // a body's members are symbols of their own
    }
    if (n.type === 'type_identifier' || n.type === 'template_type' || n.type === 'qualified_identifier') {
      const t = typeNameOf(n);
      if (t) {
        add(t.name, n);
        for (const a of t.args) walk(a);
        return;
      }
    }
    for (const c of n.namedChildren) walk(c);
  };
  walk(typeNode);
  return out;
}

/** Names of the template parameters declared around `node` (its enclosing template_declarations). */
export function templateParamsAround(node) {
  const names = new Set();
  for (let n = node; n; n = n.parent) {
    if (n.type !== 'template_declaration') continue;
    for (const p of n.childForFieldName('parameters')?.namedChildren ?? []) {
      const name = p.childForFieldName('name') ?? p.namedChildren.find((c) => c.type === 'type_identifier' || c.type === 'identifier');
      if (name) names.add(name.text);
    }
  }
  return names;
}

/**
 * The field_declaration a field declarator belongs to in its owning struct /
 * union / class body, or null when `declarator` is not a field. The members
 * of an anonymous struct or union member (`union { int a; float b; };`)
 * belong to the enclosing type, so the declaration returned is the anonymous
 * member's own, in the owner's body; the members of an unnamed type of a
 * named field (`struct { int a; } pos;`) belong to no type. A function
 * declarator (a method prototype) is not a field.
 *
 * @param {import('web-tree-sitter').Node} declarator   a child of a field_declaration
 * @returns {import('web-tree-sitter').Node|null}
 */
export function fieldOwnerDecl(declarator) {
  const fd = declarator.parent;
  if (fd?.type !== 'field_declaration' || fd.hasError) return null;
  if (!fd.childrenForFieldName('declarator').some((d) => d.id === declarator.id)) return null;
  if (declaresFunction(declarator) || !declaratorChain(declarator)) return null;
  let at = fd;
  for (;;) {
    const body = at.parent;
    if (body?.type !== 'field_declaration_list') return null;
    const spec = body.parent;
    if (!spec || spec.hasError || !TAG_SPECIFIERS.has(spec.type)) return null;
    if (spec.childForFieldName('name')) return at;
    const outer = spec.parent;
    if (outer?.type !== 'field_declaration' || outer.childForFieldName('declarator')) return null;
    at = outer;
  }
}

const tidyType = (text) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\s+\[/g, '[')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')');

/**
 * The declared type of a field declarator as written: the storage class and
 * qualifiers around the type, the type, and the declarator without its name
 * (`const char *name` → `const char *`, `int a[4]` → `int[4]`,
 * `int (*cb)(int)` → `int (*)(int)`), whitespace collapsed. Null without a
 * type.
 *
 * @param {import('web-tree-sitter').Node} declNode   the field_declaration
 * @param {import('web-tree-sitter').Node} declarator   one of its declarators
 */
export function declaredTypeText(declNode, declarator) {
  const type = declNode.childForFieldName('type');
  if (!type) return null;
  const parts = declNode.namedChildren
    .filter((c) => c.startIndex < declarator.startIndex && (c.id === type.id || c.type === 'type_qualifier' || c.type === 'storage_class_specifier'))
    .map((c) => c.text);
  const name = declaratorChain(declarator)?.name;
  const text = declarator.text;
  const at = name ? text.indexOf(name.text) : -1;
  parts.push(at === -1 ? text : `${text.slice(0, at)}${text.slice(at + name.text.length)}`);
  return tidyType(parts.join(' '));
}

/**
 * The return type of a function definition or prototype as written: the
 * qualifiers around the type (not its storage class or `virtual`), the type,
 * and the pointer and reference operators of the declarator around the
 * function's own parameter list (`const Circle *Scene::largest() const` →
 * `const Circle *`). Null without a type (constructors, destructors,
 * conversion operators).
 *
 * @param {import('web-tree-sitter').Node} fnNode   a function_definition, field_declaration or declaration
 * @param {import('web-tree-sitter').Node|null} declarator   its declarator
 */
export function returnTypeText(fnNode, declarator) {
  const type = fnNode.childForFieldName('type');
  if (!type) return null;
  const parts = fnNode.namedChildren
    .filter((c) => (!declarator || c.startIndex < declarator.startIndex) && (c.id === type.id || c.type === 'type_qualifier'))
    .map((c) => c.text);
  const chain = declaratorChain(declarator);
  for (const w of chain?.path ?? []) {
    if (w.type === 'function_declarator') break;
    if (w.type === 'pointer_declarator') parts.push(['*', ...w.namedChildren.filter((c) => c.type === 'type_qualifier').map((c) => c.text)].join(' '));
    else if (w.type === 'reference_declarator') parts.push(w.child(0)?.text ?? '&');
  }
  return tidyType(parts.join(' '));
}
