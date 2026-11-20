// ASP.NET Core route rules (CALLG-005, FR-130), for C#.
//
// Controllers: in a file that uses `Microsoft.AspNetCore.Mvc`, or for a class
// marked [ApiController], a class is a controller when it has [ApiController]
// or [Route]; its [Route] templates are the prefixes (none → the root). A
// method is a route for each verb attribute on it:
//   [HttpGet] [HttpPost] [HttpPut] [HttpDelete] [HttpPatch] [HttpHead] [HttpOptions]
// A verb with a template gives that template; a verb without one takes the
// method's own [Route] templates (or none). A method with [Route] but no verb
// is ALL. Tokens `[controller]` (class name without `Controller`) and
// `[action]` (method name) are substituted; a template starting with `/` or
// `~/` ignores the class prefix. Handler: the method's symbol, handler_text
// `Class.Method`; the line is the verb's (or the [Route]'s) attribute.
//
// Minimal APIs (any C# file; projects use implicit usings): calls
// `X.MapGet / MapPost / MapPut / MapDelete / MapPatch(pattern, handler)` and
// `X.MapMethods(pattern, new[] { "GET", ... }, handler)` with a string
// literal pattern. `var g = X.MapGroup("/p")` (also chained, and through
// fluent calls like `.WithTags(...)`) makes `g` a group whose prefix is X's
// prefix joined with `/p`. The handler is the last argument: a method name
// declared in this file resolves to its symbol; a lambda keeps its text.
import { findHandlerSymbol, handlerSourceText, joinRoutePaths, lineOf, methodSymbolIndex, namedChildren, walk } from './common.js';

export const FRAMEWORK = 'aspnetcore';

const MVC = 'Microsoft.AspNetCore.Mvc';

const VERB_ATTRIBUTES = new Map([
  ['HttpGet', 'GET'],
  ['HttpPost', 'POST'],
  ['HttpPut', 'PUT'],
  ['HttpDelete', 'DELETE'],
  ['HttpPatch', 'PATCH'],
  ['HttpHead', 'HEAD'],
  ['HttpOptions', 'OPTIONS'],
]);

const MAP_METHODS = new Map([
  ['MapGet', 'GET'],
  ['MapPost', 'POST'],
  ['MapPut', 'PUT'],
  ['MapDelete', 'DELETE'],
  ['MapPatch', 'PATCH'],
]);

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS', 'HEAD']);

/** A C# string literal's value (regular or verbatim), or null for anything else (interpolated, raw, a constant). */
function csString(node) {
  if (!node) return null;
  if (node.type === 'string_literal') return node.namedChildren.map((c) => c.text).join('');
  if (node.type === 'verbatim_string_literal') return node.text.slice(2, -1).replace(/""/g, '"');
  return null;
}

/** Attribute name without namespace or `Attribute` suffix (`Microsoft.AspNetCore.Mvc.HttpGetAttribute` → `HttpGet`). */
function attributeName(attr) {
  const text = attr.childForFieldName('name')?.text ?? '';
  return text.slice(text.lastIndexOf('.') + 1).replace(/Attribute$/, '');
}

/** Attributes of a declaration as { name, template (string|null|undefined), node }; template undefined = not a literal. */
function attributesOf(decl) {
  const out = [];
  for (const list of decl.namedChildren) {
    if (list.type !== 'attribute_list') continue;
    for (const attr of list.namedChildren) {
      if (attr.type !== 'attribute') continue;
      const args = namedChildren(attr.namedChildren.find((c) => c.type === 'attribute_argument_list'));
      // The template is the first positional argument (`Name = ...` arguments are options).
      const positional = args.find((a) => !a.namedChildren.some((c) => c.type === 'name_equals'));
      const template = positional ? csString(namedChildren(positional)[0]) ?? undefined : null;
      out.push({ name: attributeName(attr), template, node: attr });
    }
  }
  return out;
}

/** Replaces `[controller]` / `[action]` tokens (case-insensitive, as ASP.NET does). */
function substituteTokens(template, controller, action) {
  return template.replace(/\[controller\]/gi, controller).replace(/\[action\]/gi, action);
}

/** Full path of a method template under the class prefix; `/` or `~/` makes it absolute. */
function controllerPath(prefix, template) {
  if (template.startsWith('/') || template.startsWith('~/')) return joinRoutePaths(template.replace(/^~/, ''));
  return joinRoutePaths(prefix, template);
}

function controllerRoutes(root, imports, symbols, routes) {
  const usesMvc = imports.some((i) => i.specifier === MVC || i.specifier.startsWith(`${MVC}.`));
  walk(root, (cls) => {
    if (cls.type !== 'class_declaration') return true;
    const classAttrs = attributesOf(cls);
    const isApi = classAttrs.some((a) => a.name === 'ApiController');
    const classRoutes = classAttrs.filter((a) => a.name === 'Route');
    if (!isApi && !(usesMvc && classRoutes.length > 0)) return true;
    const className = cls.childForFieldName('name')?.text;
    const body = cls.childForFieldName('body');
    if (!className || !body) return true;
    if (classRoutes.some((a) => typeof a.template !== 'string')) return true;
    const controller = className.replace(/Controller$/, '');
    const prefixes = classRoutes.length > 0 ? classRoutes.map((a) => a.template) : [''];

    for (const member of namedChildren(body)) {
      if (member.type !== 'method_declaration') continue;
      const methodName = member.childForFieldName('name')?.text;
      if (!methodName) continue;
      const attrs = attributesOf(member);
      const methodRoutes = attrs.filter((a) => a.name === 'Route' && typeof a.template === 'string');
      const verbs = attrs.filter((a) => VERB_ATTRIBUTES.has(a.name));
      /** @type {Array<{method: string, template: string, node: object}>} */
      const found = [];
      for (const v of verbs) {
        const method = VERB_ATTRIBUTES.get(v.name);
        if (v.template === undefined) continue; // a constant template: skipped
        if (v.template !== null) found.push({ method, template: v.template, node: v.node });
        else if (methodRoutes.length === 0) found.push({ method, template: '', node: v.node });
        else for (const m of methodRoutes) found.push({ method, template: m.template, node: v.node });
      }
      if (verbs.length === 0) for (const m of methodRoutes) found.push({ method: 'ALL', template: m.template, node: m.node });
      if (found.length === 0) continue;
      const handlerSymbolIndex = methodSymbolIndex(symbols, className, methodName);
      for (const f of found) {
        const template = substituteTokens(f.template, controller, methodName);
        const absolute = template.startsWith('/') || template.startsWith('~/');
        for (const prefix of absolute ? [''] : prefixes) {
          routes.push({
            framework: FRAMEWORK,
            method: f.method,
            path: controllerPath(substituteTokens(prefix, controller, methodName), template),
            handlerSymbolIndex,
            handlerText: `${className}.${methodName}`,
            line: lineOf(f.node),
          });
        }
      }
    }
    return true;
  });
}

/** An invocation `recv.Name(args)` as { receiver, name, args }, or null. */
function memberInvocation(node) {
  if (node?.type !== 'invocation_expression') return null;
  const fn = node.childForFieldName('function');
  if (fn?.type !== 'member_access_expression') return null;
  const receiver = fn.childForFieldName('expression');
  const name = fn.childForFieldName('name');
  if (!receiver || !name) return null;
  const args = namedChildren(node.childForFieldName('arguments')).map((a) => namedChildren(a).at(-1));
  return { receiver, name: name.text, args };
}

/** Route-group prefix of an expression: a known group variable, a MapGroup call, or a fluent call on one; '' otherwise. */
function groupPrefix(expr, groups) {
  if (expr?.type === 'identifier') return groups.get(expr.text) ?? '';
  const call = memberInvocation(expr);
  if (!call) return '';
  const base = groupPrefix(call.receiver, groups);
  if (call.name !== 'MapGroup') return base;
  const p = csString(call.args[0]);
  return p === null ? base : joinRoutePaths(base, p);
}

/** Strings of a `new[] { "GET" }` / `new string[] { ... }` / `["GET"]` expression; null otherwise. */
function stringArray(node) {
  if (!node) return null;
  const init =
    node.type === 'collection_expression' ? node : node.namedChildren.find((c) => c.type === 'initializer_expression');
  if (!init) return null;
  const items = namedChildren(init).map((c) => csString(c.type === 'expression_element' ? namedChildren(c)[0] : c));
  return items.every((s) => s !== null) ? items : null;
}

/** Handler symbol for a minimal-API handler: a method name or `Type.Method` declared in this file. */
function minimalHandlerSymbol(node, symbols) {
  if (node.type === 'identifier') return findHandlerSymbol(symbols, (s) => s.name === node.text);
  if (node.type === 'member_access_expression') return findHandlerSymbol(symbols, (s) => s.qualifiedName === node.text);
  return null;
}

function minimalApiRoutes(root, symbols, routes) {
  const groups = new Map();
  walk(root, (node) => {
    // Group variables, in source order: `var g = X.MapGroup(...)` and `g = X.MapGroup(...)`.
    if (node.type === 'variable_declarator' || node.type === 'assignment_expression') {
      const name = node.type === 'variable_declarator' ? node.childForFieldName('name') : node.childForFieldName('left');
      const value = node.type === 'variable_declarator' ? namedChildren(node).at(-1) : node.childForFieldName('right');
      if (name?.type === 'identifier' && value && value !== name && containsMapGroup(value)) {
        groups.set(name.text, groupPrefix(value, groups));
      }
      return true;
    }
    const call = memberInvocation(node);
    if (!call) return true;
    let methods = null;
    let handler = null;
    if (MAP_METHODS.has(call.name) && call.args.length >= 2) {
      methods = [MAP_METHODS.get(call.name)];
      handler = call.args.at(-1);
    } else if (call.name === 'MapMethods' && call.args.length >= 3) {
      const verbs = stringArray(call.args[1]);
      methods = verbs ? [...new Set(verbs.map((v) => v.toUpperCase()).filter((v) => HTTP_METHODS.has(v)))] : null;
      handler = call.args.at(-1);
    }
    const pattern = csString(call.args[0]);
    if (!methods || pattern === null || !handler) return true;
    const prefix = groupPrefix(call.receiver, groups);
    for (const method of methods) {
      routes.push({
        framework: FRAMEWORK,
        method,
        path: joinRoutePaths(prefix, pattern),
        handlerSymbolIndex: minimalHandlerSymbol(handler, symbols),
        handlerText: handlerSourceText(handler.text),
        line: lineOf(node),
      });
    }
    return true;
  });
}

/** True when the receiver chain of `expr` contains a MapGroup call. */
function containsMapGroup(expr) {
  for (let call = memberInvocation(expr); call; call = memberInvocation(call.receiver)) {
    if (call.name === 'MapGroup') return true;
  }
  return false;
}

/**
 * ASP.NET Core routes in a file (controllers, then minimal APIs).
 *
 * @param {{ root: object, imports: Array<{specifier: string}>, symbols: Array<object> }} ctx
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function detectAspNetCoreRoutes({ root, imports, symbols }) {
  const routes = [];
  controllerRoutes(root, imports, symbols, routes);
  minimalApiRoutes(root, symbols, routes);
  return routes;
}
