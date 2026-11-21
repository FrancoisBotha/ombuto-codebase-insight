// Django URLconf route rules (FLOW-009, FR-171), for Python.
//
// Applies to a file that imports `django` (or a submodule). The URLconf is
// the list assigned to `urlpatterns` (`=` or `+=`); each `path(route, view)`,
// `re_path(regex, view)` or legacy `url(regex, view)` in it is a route, the
// line the call's. Paths: a path() route is kept as written
// (`items/<int:pk>/` → `/items/<int:pk>`); a regex loses its `^` / `$`
// anchors and its named groups become `<name>` (`^archive/(?P<year>[0-9]{4})/$`
// → `/archive/<year>`). The view decides method and handler:
//   - `Cls.as_view(...)` (also `views.Cls.as_view()`), a class-based view:
//     when Cls is declared in this file, one row per HTTP method handler it
//     defines (get, post, put, patch, delete, head, options, trace) with that
//     method as handler (`ItemView.get`); otherwise one ALL row with handler
//     text `Cls.dispatch` (the method Django routes every request through),
//     its symbol when the file declares it;
//   - any other view (a function view) is one ALL row: a name gets the
//     function declared in this file, `module.name` keeps just `name` as
//     handler text (for resolution across the repo), anything else (a
//     wrapped view) its source text;
//   - `include(x)` mounts x under the route: a list (also a list name
//     assigned in this file, or a `(list, app_name)` tuple) is read with the
//     route as prefix. `include("app.urls")` names another module: its
//     routes are recorded on that file, relative to it, so no row here
//     (a rule only sees one file).
// Lists only reached from include() are read with their prefix; cycles and
// nesting deeper than MAX_INCLUDE_DEPTH stop there.
import { findHandlerSymbol, handlerSourceText, joinRoutePaths, lineOf, namedChildren, walk } from './common.js';
import { importsModule, pyCall, pyString } from './python.js';

export const FRAMEWORK = 'django';

const MAX_INCLUDE_DEPTH = 8;

const ROUTE_FUNCTIONS = new Set(['path', 're_path', 'url']);

const VIEW_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options', 'trace'];

/** Index of the matching `)` for the `(` at `open`, or -1. */
function closingParen(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      i++;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** A Django URL regex as a path: anchors dropped, `(?P<name>...)` → `<name>`. */
export function regexToPath(regex) {
  const text = regex.replace(/^\^/, '').replace(/(?:\$|\\Z)$/, '');
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const named = /^\(\?P<([A-Za-z_]\w*)>/.exec(text.slice(i));
    if (named) {
      const end = closingParen(text, i);
      if (end !== -1) {
        out += `<${named[1]}>`;
        i = end;
        continue;
      }
    }
    out += text[i];
  }
  return out;
}

/** The route of a path() / re_path() / url() call as a path; null when not a literal. */
function routeOf(call) {
  const value = pyString(call.positional[0] ?? call.keywords.get('route'));
  if (value === null) return null;
  return call.name === 'path' ? value : regexToPath(value);
}

/** Class name of `Cls.as_view(...)` / `mod.Cls.as_view(...)`, or null. */
function classBasedView(node) {
  const call = pyCall(node);
  if (call?.name !== 'as_view' || !call.receiver) return null;
  if (call.receiver.type === 'identifier') return call.receiver.text;
  if (call.receiver.type === 'attribute') return call.receiver.childForFieldName('attribute')?.text ?? null;
  return null;
}

/**
 * Django routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectDjangoRoutes({ root, imports, symbols }) {
  if (!importsModule(imports, 'django')) return [];

  // Lists assigned to names (file-wide), and the urlpatterns lists.
  const lists = new Map();
  const roots = [];
  walk(root, (node) => {
    if (node.type !== 'assignment' && node.type !== 'augmented_assignment') return true;
    const left = node.childForFieldName('left');
    const right = node.childForFieldName('right');
    if (left?.type !== 'identifier' || right?.type !== 'list') return true;
    if (left.text === 'urlpatterns') roots.push(right);
    else if (node.type === 'assignment' && !lists.has(left.text)) lists.set(left.text, right);
    return true;
  });

  const classIndex = (name) => symbols.findIndex((s) => s.kind === 'class' && s.name === name && s.parentIndex === null);
  const methodOf = (classIdx, name) => findHandlerSymbol(symbols, (s) => s.kind === 'method' && s.name === name && s.parentIndex === classIdx);

  const routes = [];
  const add = (method, path, handlerSymbolIndex, handlerText, line) =>
    routes.push({ framework: FRAMEWORK, method, path, handlerSymbolIndex, handlerText: handlerSourceText(handlerText), line });

  /** The list an include() argument names, or null. */
  const includedList = (arg) => {
    if (arg?.type === 'list') return arg;
    if (arg?.type === 'identifier') return lists.get(arg.text) ?? null;
    if (arg?.type === 'tuple') return includedList(namedChildren(arg)[0]);
    return null;
  };

  const readList = (list, prefix, depth, seen) => {
    for (const item of namedChildren(list)) {
      const call = pyCall(item);
      if (!call || !ROUTE_FUNCTIONS.has(call.name) || call.receiver) continue;
      const route = routeOf(call);
      const view = call.positional[1] ?? call.keywords.get('view');
      if (route === null || !view) continue;
      const path = joinRoutePaths(prefix, route);
      const line = lineOf(item);

      const include = pyCall(view);
      if (include?.name === 'include' && !include.receiver) {
        const target = includedList(include.positional[0] ?? include.keywords.get('arg'));
        if (target && depth < MAX_INCLUDE_DEPTH && !seen.has(target.id)) readList(target, path, depth + 1, new Set(seen).add(target.id));
        continue;
      }

      const cls = classBasedView(view);
      if (cls) {
        const idx = classIndex(cls);
        const handlers = idx === -1 ? [] : VIEW_METHODS.map((m) => [m, methodOf(idx, m)]).filter(([, i]) => i !== null);
        if (handlers.length > 0) {
          for (const [m, i] of handlers) add(m.toUpperCase(), path, i, `${cls}.${m}`, line);
        } else {
          add('ALL', path, idx === -1 ? null : methodOf(idx, 'dispatch'), `${cls}.dispatch`, line);
        }
        continue;
      }

      if (view.type === 'identifier') {
        add('ALL', path, findHandlerSymbol(symbols, (s) => s.kind === 'function' && s.name === view.text && s.parentIndex === null), view.text, line);
      } else if (view.type === 'attribute' && /^[\w.]+$/.test(view.text)) {
        add('ALL', path, null, view.childForFieldName('attribute')?.text ?? view.text, line);
      } else {
        add('ALL', path, null, view.text, line);
      }
    }
  };

  for (const list of roots) readList(list, '', 0, new Set([list.id]));
  return routes;
}
