// Helpers shared by the C and C++ extraction specs (CCPP-002, epic 53 FR-258):
// declarator unwrapping, linkage, Doxygen comments, documented prototypes and
// header pairing. The C spec is src/worker/parse/languages/c.js; the C++ spec
// (CCPP-003) reuses these. Pure functions over web-tree-sitter nodes and paths.

/** Declarator wrappers that hold the inner declarator in their `declarator` field. */
const FIELD_WRAPPERS = new Set(['init_declarator', 'pointer_declarator', 'array_declarator', 'function_declarator', 'attributed_declarator']);
/** Names a declarator ends in: variables and functions (identifier), typedefs (type_identifier). */
const NAME_NODES = new Set(['identifier', 'type_identifier', 'field_identifier']);

/** The inner declarator of one wrapper level, or null. */
function innerDeclarator(node) {
  if (FIELD_WRAPPERS.has(node.type)) return node.childForFieldName('declarator');
  if (node.type === 'parenthesized_declarator') return node.namedChildren.find((c) => c.type !== 'comment') ?? null;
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
    if (t === 'parenthesized_declarator' || t === 'attributed_declarator') continue;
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

/**
 * Parameter count of a function_declarator's parameter list: each
 * parameter_declaration (a lone `void` is none), each K&R identifier, and `...`.
 */
export function parameterCount(fnDeclarator) {
  const params = fnDeclarator?.childForFieldName('parameters');
  if (!params) return 0;
  const list = params.namedChildren.filter((c) => c.type !== 'comment');
  if (list.length === 1 && list[0].type === 'parameter_declaration' && !list[0].childForFieldName('declarator') && list[0].childForFieldName('type')?.text === 'void') return 0;
  return list.filter((c) => c.type === 'parameter_declaration' || c.type === 'identifier' || c.type === 'variadic_parameter' || c.type === 'optional_parameter_declaration').length;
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
