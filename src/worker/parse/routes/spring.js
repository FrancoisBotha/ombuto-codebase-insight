// Spring MVC route rules (CALLG-005, FR-130), for Java.
//
// Applies to a file that imports from `org.springframework.web.bind.annotation`
// (so a `@GetMapping` from another library is not taken for Spring). A class
// annotated `@Controller`, `@RestController` or `@RequestMapping` is a
// controller; its `@RequestMapping` path(s) are the prefix (none → the root).
// Each method annotated with
//   @GetMapping / @PostMapping / @PutMapping / @DeleteMapping / @PatchMapping
//   @RequestMapping(method = RequestMethod.X | {RequestMethod.X, ...})
// is a route: the method from the annotation (a `@RequestMapping` without
// `method` is ALL), the path the class prefix joined with the annotation's
// path (the unnamed value, `value =` or `path =`; a string or `{...}` array;
// none → the prefix). One row per prefix × path × method. The handler is the
// method's symbol and handler_text `Class.method`; the line is the
// annotation's. A path that is not a string literal (a constant) skips the
// method or the controller. Spring WebFlux functional routes are not read.
import { joinRoutePaths, lineOf, methodSymbolIndex, namedChildren, walk } from './common.js';

export const FRAMEWORK = 'spring';

const SPRING_WEB = 'org.springframework.web.bind.annotation';

const MAPPING_ANNOTATIONS = new Map([
  ['GetMapping', 'GET'],
  ['PostMapping', 'POST'],
  ['PutMapping', 'PUT'],
  ['DeleteMapping', 'DELETE'],
  ['PatchMapping', 'PATCH'],
  ['RequestMapping', null],
]);

const REQUEST_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']);

const CONTROLLER_ANNOTATIONS = new Set(['Controller', 'RestController', 'RequestMapping']);

/** Simple name of an annotation (`a.b.GetMapping` → `GetMapping`). */
function simpleName(node) {
  const text = node?.text ?? '';
  return text.slice(text.lastIndexOf('.') + 1);
}

/** A (marker_)annotation as { name, positional, named: Map }, or null. */
function annotationOf(node) {
  if (node.type === 'marker_annotation') {
    return { name: simpleName(node.childForFieldName('name')), positional: null, named: new Map(), node };
  }
  if (node.type !== 'annotation') return null;
  const named = new Map();
  let positional = null;
  for (const arg of namedChildren(node.childForFieldName('arguments'))) {
    if (arg.type === 'element_value_pair') {
      const key = arg.childForFieldName('key');
      const value = arg.childForFieldName('value');
      if (key && value) named.set(key.text, value);
    } else {
      positional = arg;
    }
  }
  return { name: simpleName(node.childForFieldName('name')), positional, named, node };
}

/** Annotations in a declaration's modifiers. */
export function annotations(decl) {
  const mods = decl.namedChildren.find((c) => c.type === 'modifiers');
  return mods ? mods.namedChildren.map(annotationOf).filter(Boolean) : [];
}

/** A Java string literal's value, or null for anything else (a constant, a concatenation, a text block). */
function javaString(node) {
  if (node?.type !== 'string_literal') return null;
  if (node.text.startsWith('"""')) return null;
  return node.namedChildren.map((c) => c.text).join('');
}

/** A string literal as [s], a `{...}` array of string literals as its strings; null otherwise. */
export function javaStrings(node) {
  const one = javaString(node);
  if (one !== null) return [one];
  if (node?.type !== 'element_value_array_initializer') return null;
  const items = namedChildren(node).map(javaString);
  return items.every((s) => s !== null) ? items : null;
}

/** Paths of a mapping annotation: none → [''], literal(s) → them, else null. */
function mappingPaths(a) {
  const value = a.positional ?? a.named.get('value') ?? a.named.get('path');
  if (!value) return [''];
  const paths = javaStrings(value);
  if (!paths) return null;
  return paths.length > 0 ? paths : [''];
}

/** Methods of a `@RequestMapping(method = ...)`: none → ['ALL']. */
function requestMethods(a) {
  const value = a.named.get('method');
  if (!value) return ['ALL'];
  const items = value.type === 'element_value_array_initializer' ? namedChildren(value) : [value];
  const out = [];
  for (const item of items) {
    const name = simpleName(item).toUpperCase();
    if (REQUEST_METHODS.has(name) && !out.includes(name)) out.push(name);
  }
  return out;
}

/**
 * Spring routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectSpringRoutes({ root, imports, symbols }) {
  if (!imports.some((i) => i.specifier === SPRING_WEB || i.specifier.startsWith(`${SPRING_WEB}.`))) return [];
  const routes = [];
  walk(root, (cls) => {
    if (cls.type !== 'class_declaration') return true;
    const classAnnotations = annotations(cls);
    if (!classAnnotations.some((a) => CONTROLLER_ANNOTATIONS.has(a.name))) return true;
    const className = cls.childForFieldName('name')?.text;
    const body = cls.childForFieldName('body');
    if (!className || !body) return true;
    const classMapping = classAnnotations.find((a) => a.name === 'RequestMapping');
    const prefixes = classMapping ? mappingPaths(classMapping) : [''];
    if (!prefixes) return true;

    for (const member of namedChildren(body)) {
      if (member.type !== 'method_declaration') continue;
      const methodName = member.childForFieldName('name')?.text;
      if (!methodName) continue;
      const handlerSymbolIndex = methodSymbolIndex(symbols, className, methodName);
      for (const a of annotations(member)) {
        if (!MAPPING_ANNOTATIONS.has(a.name)) continue;
        const fixed = MAPPING_ANNOTATIONS.get(a.name);
        const methods = fixed ? [fixed] : requestMethods(a);
        const paths = mappingPaths(a);
        if (!paths) continue;
        for (const prefix of prefixes) {
          for (const p of paths) {
            for (const method of methods) {
              routes.push({
                framework: FRAMEWORK,
                method,
                path: joinRoutePaths(prefix, p),
                handlerSymbolIndex,
                handlerText: `${className}.${methodName}`,
                line: lineOf(a.node),
              });
            }
          }
        }
      }
    }
    return true;
  });
  return routes;
}
