// HTTP route detection (CALLG-004, epic 19 FR-130), one module per framework:
//   express.js  Express: app / router METHOD calls, use() mounts, route() chains
//   fastify.js  Fastify: shorthand methods, route({...}), register() prefixes
//   nestjs.js   NestJS: @Controller prefixes with @Get / @Post / ... methods
// and (CALLG-005) for Java, C# and Python:
//   spring.js      Spring MVC: class @RequestMapping prefixes with @GetMapping / ... methods
//   aspnetcore.js  ASP.NET Core: [Route] / [ApiController] controllers with [HttpGet] / ...,
//                  and minimal APIs (MapGet / MapPost / ..., MapGroup prefixes)
//   fastapi.js     FastAPI: @app.get / @router.get, APIRouter and include_router prefixes
//   flask.js       Flask: @app.route / @bp.route, Blueprint and register_blueprint prefixes
//   python.js      helpers shared by the FastAPI and Flask rules
// Each rule is `({ root, imports, symbols }) => routes` and runs on the tree
// the symbol extractor already parsed (no extra parse), with the blob's
// imports (src/worker/parse/imports/) and symbols (extractFromTree output).
// A route is
//   { framework, method, path, handlerSymbolIndex, handlerText, line }
// where `path` has every same-file prefix applied, `handlerSymbolIndex` is an
// index into `symbols` (the handler when it is a named function or method
// declared in the blob) or null, and `handlerText` the handler's source
// text (capped). Extract files writes them to raw_route (Schema.ddl).
//
// Rules only see one file: a router, plugin or controller prefix applied
// from another file (Express `app.use('/api', require('./users'))`, Fastify
// `register(import('./items'), { prefix })`, NestJS `setGlobalPrefix`) is not
// applied, and a handler imported from another file keeps its name in
// handlerText with no symbol.
import { detectExpressRoutes } from './express.js';
import { detectFastifyRoutes } from './fastify.js';
import { detectNestRoutes } from './nestjs.js';
import { detectSpringRoutes } from './spring.js';
import { detectAspNetCoreRoutes } from './aspnetcore.js';
import { detectFastApiRoutes } from './fastapi.js';
import { detectFlaskRoutes } from './flask.js';

export { joinRoutePaths, MAX_HANDLER_TEXT_LENGTH } from './common.js';

/** Route rules by framework (raw_route.framework). */
export const ROUTE_RULES = Object.freeze({
  express: detectExpressRoutes,
  fastify: detectFastifyRoutes,
  nestjs: detectNestRoutes,
  spring: detectSpringRoutes,
  aspnetcore: detectAspNetCoreRoutes,
  fastapi: detectFastApiRoutes,
  flask: detectFlaskRoutes,
});

/** Frameworks whose rules run for each language (raw_blob.language / grammar id). */
export const ROUTE_FRAMEWORKS_BY_LANGUAGE = Object.freeze({
  javascript: ['express', 'fastify', 'nestjs'],
  typescript: ['express', 'fastify', 'nestjs'],
  tsx: ['express', 'fastify', 'nestjs'],
  java: ['spring'],
  c_sharp: ['aspnetcore'],
  python: ['fastapi', 'flask'],
});

/**
 * Routes declared in a parsed blob, in source order (by line, then as the
 * rules found them), without duplicates. Never throws: a rule that fails
 * yields no routes for the blob, so the blob's symbols are still written.
 *
 * @param {{ language: string, root: object, imports?: Array<{specifier: string}>, symbols?: Array<object> }} args
 * @returns {Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>}
 */
export function extractRoutes({ language, root, imports = [], symbols = [] }) {
  const frameworks = ROUTE_FRAMEWORKS_BY_LANGUAGE[language];
  if (!frameworks) return [];
  const routes = [];
  const seen = new Set();
  for (const framework of frameworks) {
    let found;
    try {
      found = ROUTE_RULES[framework]({ root, imports, symbols });
    } catch {
      found = [];
    }
    for (const r of found) {
      const key = JSON.stringify([r.framework, r.method, r.path, r.line, r.handlerText]);
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push(r);
    }
  }
  return routes.sort((a, b) => a.line - b.line);
}
