// Shared helpers for the Python route rules (CALLG-005, FR-130): FastAPI
// (fastapi.js) and Flask (flask.js). Both declare route objects in a file
// (`app = FastAPI()`, `router = APIRouter(prefix=...)`, `bp = Blueprint(...,
// url_prefix=...)`), mount them on each other (`include_router` /
// `register_blueprint`) and decorate handler functions (`@router.get(path)`).
// Names are tracked file-wide (not per scope), so routes declared inside an
// app factory function are found too.
import { joinRoutePaths, lineOf, namedChildren, symbolAt, walk } from './common.js';

/** True when the file imports `module` or a submodule of it. */
export function importsModule(imports, module) {
  return imports.some((i) => i.specifier === module || i.specifier.startsWith(`${module}.`));
}

/** A plain Python string literal's value; null for f-strings, byte strings, concatenations and anything else. */
export function pyString(node) {
  if (node?.type !== 'string') return null;
  if (node.namedChildren.some((c) => c.type === 'interpolation')) return null;
  const start = node.namedChildren.find((c) => c.type === 'string_start')?.text ?? '';
  if (/[bf]/i.test(start)) return null;
  return node.namedChildren
    .filter((c) => c.type === 'string_content')
    .map((c) => c.text)
    .join('');
}

/** A string, or a list / tuple / set of strings, as its strings; null otherwise. */
export function pyStrings(node) {
  const one = pyString(node);
  if (one !== null) return [one];
  if (!['list', 'tuple', 'set'].includes(node?.type)) return null;
  const items = namedChildren(node).map(pyString);
  return items.every((s) => s !== null) ? items : null;
}

/** Last dotted part of a callee (`fastapi.APIRouter` → `APIRouter`). */
function calleeName(fn) {
  if (fn?.type === 'identifier') return fn.text;
  if (fn?.type === 'attribute') return fn.childForFieldName('attribute')?.text ?? null;
  return null;
}

/** A call as { callee, receiver (attribute calls), name, positional, keywords: Map }, or null. */
export function pyCall(node) {
  if (node?.type !== 'call') return null;
  const fn = node.childForFieldName('function');
  const positional = [];
  const keywords = new Map();
  for (const arg of namedChildren(node.childForFieldName('arguments'))) {
    if (arg.type === 'keyword_argument') {
      const name = arg.childForFieldName('name');
      const value = arg.childForFieldName('value');
      if (name && value) keywords.set(name.text, value);
    } else {
      positional.push(arg);
    }
  }
  const receiver = fn?.type === 'attribute' ? fn.childForFieldName('object') : null;
  return { name: calleeName(fn), receiver, positional, keywords };
}

/**
 * Route objects and their prefixes.
 *
 * @param {object} root
 * @param {{ constructors: Map<string, string|null>, mountMethod: string, mountPrefix: string,
 *           combine: (parent: string, mountPrefix: string|null, own: string) => string }} spec
 *   constructors: class name → keyword holding the object's own prefix (null = none);
 *   mountMethod / mountPrefix: the mount call and its prefix keyword;
 *   combine: the full prefix of a mounted object.
 * @returns {(name: string) => string[]|null} full prefixes of a route object, or null when `name` is not one
 */
export function routeObjects(root, spec) {
  const own = new Map(); // name → own prefix (null = not a literal)
  const mounts = []; // { parent, child, prefix: string|null|undefined }
  walk(root, (node) => {
    if (node.type === 'assignment') {
      const left = node.childForFieldName('left');
      const call = pyCall(node.childForFieldName('right'));
      if (left?.type === 'identifier' && call && spec.constructors.has(call.name)) {
        const kw = spec.constructors.get(call.name);
        const value = kw ? call.keywords.get(kw) : null;
        own.set(left.text, value ? pyString(value) : '');
      }
      return true;
    }
    const call = pyCall(node);
    if (call?.name === spec.mountMethod && call.receiver?.type === 'identifier' && call.positional[0]?.type === 'identifier') {
      const value = call.keywords.get(spec.mountPrefix);
      mounts.push({ parent: call.receiver.text, child: call.positional[0].text, prefix: value ? (pyString(value) ?? undefined) : null });
    }
    return true;
  });

  const resolve = (name, seen) => {
    if (!own.has(name)) return null;
    const self = own.get(name);
    if (self === null) return [];
    const mine = mounts.filter((m) => m.child === name && m.prefix !== undefined && !seen.has(m.parent));
    if (mine.length === 0) return [joinRoutePaths(self)];
    const out = [];
    for (const m of mine) {
      const parents = resolve(m.parent, new Set([...seen, name])) ?? [''];
      for (const p of parents) out.push(spec.combine(p, m.prefix, self));
    }
    return [...new Set(out)];
  };
  return (name) => resolve(name, new Set());
}

/**
 * Routes from decorated functions: `@obj.attr(...)` where `obj` is a route
 * object and `decoratorRoutes(attr, call)` gives { methods, path } (or null).
 *
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function decoratedRoutes(root, symbols, framework, prefixesOf, decoratorRoutes) {
  const routes = [];
  walk(root, (node) => {
    if (node.type !== 'decorated_definition') return true;
    const fn = node.childForFieldName('definition');
    if (fn?.type !== 'function_definition') return true;
    const fnName = fn.childForFieldName('name')?.text;
    if (!fnName) return true;
    for (const decorator of node.namedChildren.filter((c) => c.type === 'decorator')) {
      const call = pyCall(namedChildren(decorator)[0]);
      if (!call || call.receiver?.type !== 'identifier') continue;
      const prefixes = prefixesOf(call.receiver.text);
      if (!prefixes) continue;
      const found = decoratorRoutes(call.name, call);
      if (!found) continue;
      for (const prefix of prefixes) {
        for (const method of found.methods) {
          routes.push({
            framework,
            method,
            path: joinRoutePaths(prefix, found.path),
            handlerSymbolIndex: symbolAt(symbols, fnName, lineOf(fn)),
            handlerText: fnName,
            line: lineOf(decorator),
          });
        }
      }
    }
    return true;
  });
  return routes;
}

/** The path argument of a route decorator: first positional or keyword `keyword`; null when not a literal. */
export function pathArgument(call, keyword) {
  return pyString(call.positional[0] ?? call.keywords.get(keyword));
}

/** Upper-case HTTP methods from a `methods=` value, keeping only known ones; null when not literal. */
export function methodsArgument(node, known) {
  const items = pyStrings(node);
  if (!items) return null;
  return [...new Set(items.map((m) => m.toUpperCase()).filter((m) => known.has(m)))];
}
