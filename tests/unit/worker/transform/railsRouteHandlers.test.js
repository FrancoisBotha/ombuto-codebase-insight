// Rails route handler resolution (RAILS-005, epic 31 §3 "Route handler
// resolution", FR-185; src/worker/transform/railsRouteHandlers.js): a rails
// raw_route's handler_text `controller#action` resolves through Zeitwerk
// naming to the controller class's action method, falling back to an
// inherited method from a repo superclass, and computeEntryPoints records the
// resolved route as an http_route entry point on the handler's path and
// symbol. Unresolved handlers and mount routes stay routes with no symbol.
import { describe, it, expect } from 'vitest';
import {
  parseRailsHandler,
  railsControllerConstant,
  createRailsRouteResolver,
} from '../../../../src/worker/transform/railsRouteHandlers.js';
import { computeEntryPoints } from '../../../../src/worker/transform/entryPoints.js';

let nextId = 1;
function cls(p, qualifiedName, { extends: sup = null, mixins = [], line = 1, kind = 'class' } = {}, refs = []) {
  const s = { id: nextId++, path: p, kind, name: qualifiedName.split('::').at(-1), qualifiedName, parentId: null, visibility: null, startLine: line };
  if (sup) refs.push({ symbolId: s.id, kind: 'extends', targetName: sup });
  for (const m of mixins) refs.push({ symbolId: s.id, kind: 'mixin', targetName: m });
  return s;
}
const meth = (owner, name, { visibility = 'public', line = 2, path: p = owner.path } = {}) => ({
  id: nextId++,
  path: p,
  kind: 'method',
  name,
  qualifiedName: `${owner.qualifiedName}#${name}`,
  parentId: owner.id,
  visibility,
  startLine: line,
});

const APP = [{ root: '' }];
const ROUTES = 'config/routes.rb';

/** A small Rails app: direct, namespaced, acronym and inherited actions. */
function fixture() {
  const typeRefs = [];
  const appCtl = cls('app/controllers/application_controller.rb', 'ApplicationController', { extends: 'ActionController::Base' }, typeRefs);
  const users = cls('app/controllers/users_controller.rb', 'UsersController', { extends: 'ApplicationController' }, typeRefs);
  const base = cls('app/controllers/admin/base_controller.rb', 'Admin::BaseController', { extends: 'ApplicationController' }, typeRefs);
  const adminUsers = cls('app/controllers/admin/users_controller.rb', 'Admin::UsersController', { extends: 'BaseController' }, typeRefs);
  const apiUsers = cls('app/controllers/api/v1/users_controller.rb', 'API::V1::UsersController', { extends: 'ApplicationController' }, typeRefs);
  const concern = cls('app/controllers/concerns/exportable.rb', 'Exportable', { kind: 'module' }, typeRefs);
  const reports = cls('app/controllers/reports_controller.rb', 'ReportsController', { extends: 'ApplicationController', mixins: ['Exportable'] }, typeRefs);
  const symbols = [
    appCtl,
    meth(appCtl, 'health', { line: 3 }),
    meth(appCtl, 'current_user', { visibility: 'private', line: 6 }),
    users,
    meth(users, 'index', { line: 2 }),
    meth(users, 'show', { line: 4 }),
    meth(users, 'load_user', { visibility: 'private', line: 8 }),
    base,
    meth(base, 'dashboard', { line: 3 }),
    adminUsers,
    meth(adminUsers, 'index', { line: 3 }),
    apiUsers,
    meth(apiUsers, 'me', { line: 4 }),
    concern,
    meth(concern, 'export', { line: 2 }),
    reports,
  ];
  const readText = (p) => (p === 'config/initializers/inflections.rb' ? 'ActiveSupport::Inflector.inflections(:en) do |inflect|\n  inflect.acronym "API"\nend\n' : null);
  return { symbols, typeRefs, readText };
}
const resolverFor = (f = fixture(), apps = APP) => createRailsRouteResolver({ apps, ...f });
const qn = (r) => r.symbol?.qualifiedName ?? null;

describe('parseRailsHandler / railsControllerConstant', () => {
  it('reads controller#action handler text', () => {
    expect(parseRailsHandler('admin/users#index')).toEqual({ controller: 'admin/users', action: 'index' });
    expect(parseRailsHandler('users#show')).toEqual({ controller: 'users', action: 'show' });
    expect(parseRailsHandler('ReportsEngine::Engine')).toBeNull();
    expect(parseRailsHandler('->(env) { [200, {}, []] }')).toBeNull();
    expect(parseRailsHandler('')).toBeNull();
  });

  it('camelizes the controller path with Zeitwerk naming and literal acronyms', () => {
    expect(railsControllerConstant('admin/users')).toBe('Admin::UsersController');
    expect(railsControllerConstant('api/v1/users')).toBe('Api::V1::UsersController');
    expect(railsControllerConstant('api/v1/users', new Map([['api', 'API']]))).toBe('API::V1::UsersController');
    expect(railsControllerConstant('user_settings')).toBe('UserSettingsController');
  });
});

describe('createRailsRouteResolver', () => {
  it('resolves a direct action to the controller method', () => {
    const r = resolverFor().resolve({ handlerText: 'users#show', routePath: ROUTES });
    expect(r.status).toBe('resolved');
    expect(qn(r)).toBe('UsersController#show');
    expect(r.symbol.path).toBe('app/controllers/users_controller.rb');
  });

  it('resolves admin/users#index via Zeitwerk naming to Admin::UsersController in app/controllers/admin/users_controller.rb', () => {
    const r = resolverFor().resolve({ handlerText: 'admin/users#index', routePath: ROUTES });
    expect(r).toMatchObject({ status: 'resolved', controller: 'Admin::UsersController', action: 'index' });
    expect(qn(r)).toBe('Admin::UsersController#index');
    expect(r.symbol.path).toBe('app/controllers/admin/users_controller.rb');
  });

  it('uses the literal acronyms of config/initializers/inflections.rb', () => {
    const r = resolverFor().resolve({ handlerText: 'api/v1/users#me', routePath: ROUTES });
    expect(qn(r)).toBe('API::V1::UsersController#me');
  });

  it('falls back to an inherited method from a repo superclass, nearest first', () => {
    const resolver = resolverFor();
    const viaBase = resolver.resolve({ handlerText: 'admin/users#dashboard', routePath: ROUTES });
    expect(viaBase.status).toBe('resolved');
    expect(qn(viaBase)).toBe('Admin::BaseController#dashboard');
    expect(viaBase.symbol.path).toBe('app/controllers/admin/base_controller.rb');
    const viaRoot = resolver.resolve({ handlerText: 'admin/users#health', routePath: ROUTES });
    expect(qn(viaRoot)).toBe('ApplicationController#health');
  });

  it('finds an action defined in an included concern', () => {
    expect(qn(resolverFor().resolve({ handlerText: 'reports#export', routePath: ROUTES }))).toBe('Exportable#export');
  });

  it('never resolves to a private or protected method', () => {
    const r = resolverFor().resolve({ handlerText: 'users#load_user', routePath: ROUTES });
    expect(r.status).toBe('unknown_action');
    expect(r.symbol).toBeNull();
    expect(resolverFor().resolve({ handlerText: 'users#current_user', routePath: ROUTES }).symbol).toBeNull();
  });

  it('leaves unresolved handlers without a symbol: unknown controller, unknown action, mount labels', () => {
    const resolver = resolverFor();
    expect(resolver.resolve({ handlerText: 'missing#index', routePath: ROUTES })).toMatchObject({ status: 'unknown_controller', symbol: null });
    expect(resolver.resolve({ handlerText: 'users#nope', routePath: ROUTES })).toMatchObject({ status: 'unknown_action', symbol: null });
    expect(resolver.resolve({ handlerText: 'ReportsEngine::Engine', routePath: ROUTES })).toMatchObject({ status: 'not_an_action', symbol: null });
    expect(resolver.resolve({ handlerText: null, routePath: ROUTES })).toMatchObject({ status: 'not_an_action', symbol: null });
  });

  it('resolves only inside the Rails app holding the routes file', () => {
    const f = fixture();
    const shifted = { ...f, symbols: f.symbols.map((s) => ({ ...s, path: `apps/shop/${s.path}` })), readText: () => null };
    const resolver = createRailsRouteResolver({ apps: [{ root: 'apps/shop' }], ...shifted });
    expect(resolver.resolve({ handlerText: 'users#show', routePath: 'apps/shop/config/routes.rb' }).symbol.path).toBe('apps/shop/app/controllers/users_controller.rb');
    expect(resolver.resolve({ handlerText: 'users#show', routePath: 'config/routes.rb' }).status).toBe('outside_rails_app');
  });
});

describe('computeEntryPoints · rails routes (RAILS-005)', () => {
  function input() {
    const f = fixture();
    const blobOf = (p) => `blob:${p}`;
    const paths = [...new Set(f.symbols.map((s) => s.path)), ROUTES, 'config/initializers/inflections.rb'];
    return {
      files: paths.map((p) => ({ path: p, blobSha: blobOf(p), language: 'ruby', isTest: false })),
      symbols: f.symbols.map((s) => ({ ...s, blobSha: blobOf(s.path), isExported: 1 })),
      typeRefs: f.typeRefs,
      railsApps: APP,
      readText: (blob) => f.readText(blob.replace(/^blob:/, '')),
      routes: [
        { blobSha: blobOf(ROUTES), framework: 'rails', method: 'GET', path: '/users/:id', handlerSymbolId: null, handlerText: 'users#show', line: 5 },
        { blobSha: blobOf(ROUTES), framework: 'rails', method: 'GET', path: '/admin/users', handlerSymbolId: null, handlerText: 'admin/users#index', line: 9 },
        { blobSha: blobOf(ROUTES), framework: 'rails', method: 'GET', path: '/admin/dashboard', handlerSymbolId: null, handlerText: 'admin/users#dashboard', line: 10 },
        { blobSha: blobOf(ROUTES), framework: 'rails', method: 'GET', path: '/missing', handlerSymbolId: null, handlerText: 'missing#index', line: 12 },
        { blobSha: blobOf(ROUTES), framework: 'rails', method: 'ALL', path: '/reports', handlerSymbolId: null, handlerText: 'ReportsEngine::Engine', line: 14 },
      ],
    };
  }
  const routesOf = (out) => out.entries.filter((e) => e.source === 'raw_route');
  const symbolName = (inp, id) => inp.symbols.find((s) => s.id === id)?.qualifiedName ?? null;

  it('records resolved routes as http_route entry points on the handler path and symbol', () => {
    const inp = input();
    const out = computeEntryPoints(inp);
    const byLabel = new Map(routesOf(out).map((e) => [e.label, e]));
    const show = byLabel.get('GET /users/:id');
    expect(show).toMatchObject({ kind: 'http_route', rule: 'rails', path: 'app/controllers/users_controller.rb', line: 4 });
    expect(symbolName(inp, show.symbolId)).toBe('UsersController#show');
    expect(show.entryId).toBe('http_route:app/controllers/users_controller.rb#UsersController#show GET /users/:id');
    const admin = byLabel.get('GET /admin/users');
    expect(admin.path).toBe('app/controllers/admin/users_controller.rb');
    expect(symbolName(inp, admin.symbolId)).toBe('Admin::UsersController#index');
    const inherited = byLabel.get('GET /admin/dashboard');
    expect(inherited.path).toBe('app/controllers/admin/base_controller.rb');
    expect(symbolName(inp, inherited.symbolId)).toBe('Admin::BaseController#dashboard');
  });

  it('keeps unresolved handlers and mount routes as routes on the routes file with no handler symbol', () => {
    const out = computeEntryPoints(input());
    const byLabel = new Map(routesOf(out).map((e) => [e.label, e]));
    expect(byLabel.get('GET /missing')).toMatchObject({ kind: 'http_route', rule: 'rails', path: ROUTES, line: 12, symbolId: null });
    expect(byLabel.get('ALL /reports')).toMatchObject({ kind: 'http_route', rule: 'rails', path: ROUTES, line: 14, symbolId: null });
    expect(routesOf(out)).toHaveLength(5);
    expect(out.stats.unresolvedRailsRoutes).toBe(2);
  });

  it('leaves rails routes unresolved when no Rails app is detected', () => {
    const out = computeEntryPoints({ ...input(), railsApps: [] });
    for (const e of routesOf(out)) {
      expect(e.path).toBe(ROUTES);
      expect(e.symbolId).toBeNull();
    }
  });

  it('does not let an inherited handler count the superclass method as public API', () => {
    const inp = input();
    const out = computeEntryPoints(inp);
    const publicApi = out.entries.filter((e) => e.source === 'public_api').map((e) => symbolName(inp, e.symbolId));
    expect(publicApi).not.toContain('UsersController#show');
    expect(publicApi).not.toContain('Admin::BaseController#dashboard');
  });
});
