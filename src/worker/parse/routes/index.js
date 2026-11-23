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
//   python.js      helpers shared by the FastAPI, Flask and Django rules
// and (FLOW-009, epic 27 FR-171) for Go, Rust, Python and TS/JS:
//   nethttp.js  Go net/http: HandleFunc / Handle, Go 1.22 "METHOD /path" patterns
//   gin.js      gin: r.GET / POST / ... / Any / Handle, Group prefixes
//   go.js       helpers shared by the net/http and gin rules
//   axum.js     axum: Router::new().route(path, get(h).post(h2)), nest() / merge() prefixes
//   django.js   Django URLconf: urlpatterns path() / re_path(), include() of lists,
//               class-based views by their HTTP method handlers
//   koa.js      Koa (@koa/router, koa-router): router.get(...), prefix option,
//               prefix() and nested routers mounted with use()
// and (RAILS-003, epic 31 FR-185 part 1) for Ruby:
//   rails.js    Rails config/routes.rb: verbs, match … via:, root, namespace and
//               scope; runs only for the routes file of a detected Rails app
//               root (`railsAppRoots`), and also reports the dynamic routes it
//               skipped (loops, variables, conditionals); RAILS-004 adds
//               resources / resource, nesting, member / collection, shallow,
//               concerns, mount, and draw(:name), whose config/routes/<name>.rb
//               it reads through `parseFile`
// Each rule is `({ root, imports, symbols, paths, railsAppRoots, parseFile }) => routes`
// (or `{ routes, skipped }` for a rule that skips dynamic routes) and runs on the tree
// the symbol extractor already parsed (no extra parse), with the blob's
// imports (src/worker/parse/imports/), symbols (extractFromTree output),
// paths and the commit's detected Rails app roots.
// A route is
//   { framework, method, path, handlerSymbolIndex, handlerText, line }
// where `path` has every same-file prefix applied, `handlerSymbolIndex` is an
// index into `symbols` (the handler when it is a named function or method
// declared in the blob) or null, and `handlerText` the handler's source
// text (capped). Extract files writes them to raw_route (Schema.ddl).
//
// Rules only see one file: a router, plugin or controller prefix applied
// from another file (Express `app.use('/api', require('./users'))`, Fastify
// `register(import('./items'), { prefix })`, NestJS `setGlobalPrefix`,
// Django `include("app.urls")`, an axum router nested from another module) is not
// applied, and a handler imported from another file keeps its name in
// handlerText with no symbol.
import { detectExpressRoutes } from './express.js';
import { detectFastifyRoutes } from './fastify.js';
import { detectNestRoutes } from './nestjs.js';
import { detectSpringRoutes } from './spring.js';
import { detectAspNetCoreRoutes } from './aspnetcore.js';
import { detectFastApiRoutes } from './fastapi.js';
import { detectFlaskRoutes } from './flask.js';
import { detectNetHttpRoutes } from './nethttp.js';
import { detectGinRoutes } from './gin.js';
import { detectAxumRoutes } from './axum.js';
import { detectDjangoRoutes } from './django.js';
import { detectKoaRoutes } from './koa.js';
import { detectRailsRoutes } from './rails.js';

export { joinRoutePaths, MAX_HANDLER_TEXT_LENGTH } from './common.js';

/** Route rules by framework (raw_route.framework). */
export const ROUTE_RULES = Object.freeze({
  express: detectExpressRoutes,
  fastify: detectFastifyRoutes,
  nestjs: detectNestRoutes,
  koa: detectKoaRoutes,
  spring: detectSpringRoutes,
  aspnetcore: detectAspNetCoreRoutes,
  fastapi: detectFastApiRoutes,
  flask: detectFlaskRoutes,
  django: detectDjangoRoutes,
  nethttp: detectNetHttpRoutes,
  gin: detectGinRoutes,
  axum: detectAxumRoutes,
  rails: detectRailsRoutes,
});

/** Frameworks whose rules run for each language (raw_blob.language / grammar id). */
export const ROUTE_FRAMEWORKS_BY_LANGUAGE = Object.freeze({
  javascript: ['express', 'fastify', 'nestjs', 'koa'],
  typescript: ['express', 'fastify', 'nestjs', 'koa'],
  tsx: ['express', 'fastify', 'nestjs', 'koa'],
  java: ['spring'],
  c_sharp: ['aspnetcore'],
  python: ['fastapi', 'flask', 'django'],
  go: ['nethttp', 'gin'],
  rust: ['axum'],
  ruby: ['rails'],
});

/**
 * Routes declared in a parsed blob, in source order (by line, then as the
 * rules found them), without duplicates, and the dynamic routes the rules
 * skipped (raw_route_skip: { framework, reason, line, text }). Never throws:
 * a rule that fails yields no routes for the blob, so the blob's symbols are
 * still written.
 *
 * `parseFile(path)` (optional) returns the parsed tree root of another repo
 * file, or null; the Rails rule reads its draw files through it.
 *
 * @param {{ language: string, root: object, imports?: Array<{specifier: string}>, symbols?: Array<object>,
 *           paths?: string[], railsAppRoots?: string[], parseFile?: (path: string) => object|null }} args
 * @returns {{routes: Array<{framework: string, method: string, path: string, handlerSymbolIndex: number|null, handlerText: string, line: number}>,
 *            skipped: Array<{framework: string, reason: string, line: number, text: string}>}}
 */
export function extractRoutesWithSkips({ language, root, imports = [], symbols = [], paths = [], railsAppRoots = [], parseFile = null }) {
  const frameworks = ROUTE_FRAMEWORKS_BY_LANGUAGE[language];
  if (!frameworks) return { routes: [], skipped: [] };
  const routes = [];
  const skipped = [];
  const seen = new Set();
  for (const framework of frameworks) {
    let found;
    let skips = [];
    try {
      const out = ROUTE_RULES[framework]({ root, imports, symbols, paths, railsAppRoots, parseFile });
      found = Array.isArray(out) ? out : out.routes;
      skips = Array.isArray(out) ? [] : out.skipped ?? [];
    } catch {
      found = [];
    }
    for (const r of found) {
      const key = JSON.stringify([r.framework, r.method, r.path, r.line, r.handlerText]);
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push(r);
    }
    skipped.push(...skips);
  }
  return { routes: routes.sort((a, b) => a.line - b.line), skipped: skipped.sort((a, b) => a.line - b.line) };
}

/**
 * Routes declared in a parsed blob (extractRoutesWithSkips without the skips).
 *
 * @param {Parameters<typeof extractRoutesWithSkips>[0]} args
 * @returns {ReturnType<typeof extractRoutesWithSkips>['routes']}
 */
export function extractRoutes(args) {
  return extractRoutesWithSkips(args).routes;
}
