// NestJS route rules (CALLG-004, FR-130).
//
// Applies to a file that imports `@nestjs/common` (so `@Controller` / `@Get`
// from other libraries are not taken for NestJS). A class decorated with
// `@Controller(prefix)` is a controller; prefix is a string, an array of
// strings (one row per prefix), an options object with `path`, or nothing
// (the root). Each method decorated with `@Get`, `@Post`, `@Put`, `@Delete`,
// `@Patch`, `@Options`, `@Head` or `@All` is a route: method from the
// decorator (ALL for `@All`), path the controller prefix joined with the
// decorator's argument (string, array of strings, or nothing). The handler is
// the method's symbol, and handler_text `Class.method`. The line is the
// decorator's. A non-literal prefix or path (a constant) skips the
// controller or the method. Global prefixes (`app.setGlobalPrefix`), versions
// and RouterModule paths are not applied.
import { joinRoutePaths, lineOf, methodSymbolIndex, namedChildren, objectProperties, stringList, walk } from './common.js';

export const FRAMEWORK = 'nestjs';

const METHOD_DECORATORS = new Map([
  ['Get', 'GET'],
  ['Post', 'POST'],
  ['Put', 'PUT'],
  ['Delete', 'DELETE'],
  ['Patch', 'PATCH'],
  ['Options', 'OPTIONS'],
  ['Head', 'HEAD'],
  ['All', 'ALL'],
]);

const CLASS_TYPES = new Set(['class_declaration', 'abstract_class_declaration', 'class']);

/** A decorator as { name, args }: `@Get(':id')` → { name: 'Get', args: [string] }, `@Get` → { name: 'Get', args: [] }. */
export function decoratorCall(decorator) {
  const expr = namedChildren(decorator)[0];
  if (!expr) return null;
  if (expr.type === 'identifier') return { name: expr.text, args: [] };
  if (expr.type !== 'call_expression') return null;
  const fn = expr.childForFieldName('function');
  if (fn?.type !== 'identifier') return null;
  return { name: fn.text, args: namedChildren(expr.childForFieldName('arguments')) };
}

/** Paths from a decorator argument: none → [''], string / array literal → its strings, else null (skipped). */
function pathsFrom(arg) {
  if (!arg) return [''];
  return stringList(arg);
}

/** Prefixes from the @Controller arguments, or null when they cannot be read. */
function controllerPrefixes(args) {
  const first = args[0];
  if (first?.type === 'object') {
    const path = objectProperties(first).get('path');
    return path ? stringList(path) : [''];
  }
  return pathsFrom(first);
}

/** Decorators on a class: its own, and those on an `export` statement around it. */
function classDecorators(cls) {
  const own = cls.namedChildren.filter((c) => c.type === 'decorator');
  const parent = cls.parent;
  const outer = parent?.type === 'export_statement' ? parent.namedChildren.filter((c) => c.type === 'decorator') : [];
  return [...outer, ...own];
}

/**
 * NestJS routes in a file.
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectNestRoutes({ root, imports, symbols }) {
  if (!imports.some((i) => i.specifier === '@nestjs/common')) return [];
  const routes = [];
  walk(root, (cls) => {
    if (!CLASS_TYPES.has(cls.type)) return true;
    const controller = classDecorators(cls).map(decoratorCall).find((d) => d?.name === 'Controller');
    const className = cls.childForFieldName('name')?.text;
    const body = cls.childForFieldName('body');
    if (!controller || !className || !body) return true;
    const prefixes = controllerPrefixes(controller.args);
    if (!prefixes) return true;

    // Method decorators are siblings before the method in the class body (or children of it).
    let pending = [];
    for (const member of namedChildren(body)) {
      if (member.type === 'decorator') {
        pending.push(member);
        continue;
      }
      const decorators = [...pending, ...member.namedChildren.filter((c) => c.type === 'decorator')];
      pending = [];
      if (member.type !== 'method_definition') continue;
      const methodName = member.childForFieldName('name')?.text;
      if (!methodName) continue;
      const handlerSymbolIndex = methodSymbolIndex(symbols, className, methodName);
      for (const d of decorators) {
        const call = decoratorCall(d);
        const method = call ? METHOD_DECORATORS.get(call.name) : undefined;
        if (!method) continue;
        const paths = pathsFrom(call.args[0]);
        if (!paths) continue;
        for (const prefix of prefixes) {
          for (const p of paths) {
            routes.push({
              framework: FRAMEWORK,
              method,
              path: joinRoutePaths(prefix, p),
              handlerSymbolIndex,
              handlerText: `${className}.${methodName}`,
              line: lineOf(d),
            });
          }
        }
      }
    }
    return true;
  });
  return routes;
}
