// Rails routes.rb parser, part 1 (RAILS-003, epic 31 §3 Routes, FR-185 part):
// src/worker/parse/routes/rails.js reads the static route DSL of a Rails
// app's config/routes.rb: get / post / put / patch / delete and match … via:
// with to: 'ctrl#action', 'path' => 'ctrl#action' and controller: / action:,
// root, namespace (path, controller module, name prefix) and scope with
// path: / module: / as:. Dynamic routes (loops, variables, conditionals) are
// skipped and counted. It runs only for config/routes.rb inside a detected
// Rails app root (routes/index.js). Part 2 (resources, nesting, member /
// collection, shallow, concerns, draw, mount and the NFR-062 parity test) is
// in routes.rails.resources.test.js and routes.rails.parity.test.js.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import {
  ROUTE_RULES,
  ROUTE_FRAMEWORKS_BY_LANGUAGE,
  extractRoutes,
  extractRoutesWithSkips,
} from '../../../../src/worker/parse/routes/index.js';
import { parseRailsRoutes, isRailsRoutesFile, railsRoutesPath } from '../../../../src/worker/parse/routes/rails.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(HERE, '../../../fixtures/ruby/rails_app');

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

/** Parses `body` inside a draw block and returns parseRailsRoutes' output. */
function parse(body, { wrap = true } = {}) {
  const src = wrap ? `Rails.application.routes.draw do\n${body}\nend\n` : body;
  const tree = grammars.parse('ruby', src);
  try {
    expect(tree.rootNode.hasError).toBe(false);
    return parseRailsRoutes(tree.rootNode);
  } finally {
    tree.delete();
  }
}

/** Routes as 'VERB /path handler' strings. */
function routesOf(body, opts) {
  return parse(body, opts).routes.map((r) => `${r.method} ${r.path} ${r.handlerText}`);
}

describe('rails route rule registration', () => {
  it('is registered for Ruby as framework rails', () => {
    expect(typeof ROUTE_RULES.rails).toBe('function');
    expect(ROUTE_FRAMEWORKS_BY_LANGUAGE.ruby).toEqual(['rails']);
  });

  it('knows the routes file of an app root', () => {
    expect(railsRoutesPath('')).toBe('config/routes.rb');
    expect(railsRoutesPath('apps/shop')).toBe('apps/shop/config/routes.rb');
    expect(isRailsRoutesFile('config/routes.rb', [''])).toBe(true);
    expect(isRailsRoutesFile('apps/shop/config/routes.rb', ['apps/shop'])).toBe(true);
    expect(isRailsRoutesFile('apps/shop/config/routes.rb', [''])).toBe(false); // not the root app's file
    expect(isRailsRoutesFile('lib/engine/config/routes.rb', [''])).toBe(false);
    expect(isRailsRoutesFile('config/routes.rb', [])).toBe(false);
    expect(isRailsRoutesFile('config/routes.rb', ['apps/shop'])).toBe(false);
  });
});

describe('runs only for config/routes.rb inside detected Rails app roots', () => {
  const SRC = 'Rails.application.routes.draw do\n  get "about", to: "pages#about"\nend\n';

  function extract(paths, railsAppRoots) {
    const tree = grammars.parse('ruby', SRC);
    try {
      return extractRoutes({ language: 'ruby', root: tree.rootNode, paths, railsAppRoots });
    } finally {
      tree.delete();
    }
  }

  it('parses the routes file of a detected app', () => {
    expect(extract(['config/routes.rb'], [''])).toEqual([
      { framework: 'rails', method: 'GET', path: '/about', handlerSymbolIndex: null, handlerText: 'pages#about', line: 2, name: 'about' },
    ]);
    expect(extract(['apps/shop/config/routes.rb'], ['', 'apps/shop'])).toHaveLength(1);
  });

  it('gives nothing outside a detected app, for other files, and without detection', () => {
    expect(extract(['config/routes.rb'], [])).toEqual([]);
    expect(extract(['config/routes.rb'], undefined)).toEqual([]);
    expect(extract(['config/routes.rb'], ['other'])).toEqual([]);
    expect(extract(['app/models/routes.rb'], [''])).toEqual([]);
    expect(extract(['config/routes/billing.rb'], [''])).toEqual([]); // a draw file is read only through its routes.rb (RAILS-004)
  });

  it('parseSource passes the app roots through and returns the skipped routes', () => {
    const text = 'Rails.application.routes.draw do\n  get "a", to: "a#b"\n  get path, to: "x#y"\nend\n';
    const out = parseSource({ language: 'ruby', text, paths: ['config/routes.rb'], railsAppRoots: [''], grammars });
    expect(out.status).toBe('parsed');
    expect(out.routes.map((r) => [r.method, r.path, r.handlerText])).toEqual([['GET', '/a', 'a#b']]);
    expect(out.routeSkips).toEqual([{ framework: 'rails', reason: 'variable', line: 3, text: 'get path, to: "x#y"' }]);
    const plain = parseSource({ language: 'ruby', text, paths: ['config/routes.rb'], grammars });
    expect(plain.routes).toEqual([]);
    expect(plain.routeSkips).toEqual([]);
  });

  it('extractRoutesWithSkips returns routes and skips together', () => {
    const tree = grammars.parse('ruby', 'Rails.application.routes.draw do\n  ENV["X"] ? get("a", to: "a#b") : nil\nend\n');
    try {
      const out = extractRoutesWithSkips({ language: 'ruby', root: tree.rootNode, paths: ['config/routes.rb'], railsAppRoots: [''] });
      expect(out.routes).toEqual([]);
      expect(out.skipped.map((s) => [s.framework, s.reason, s.line])).toEqual([['rails', 'conditional', 2]]);
    } finally {
      tree.delete();
    }
  });
});

describe('parseRailsRoutes: verbs and handler forms', () => {
  it('reads get / post / put / patch / delete with to:', () => {
    expect(
      routesOf(
        [
          'get "about", to: "pages#about"',
          'post "contact", to: "pages#contact"',
          'put "settings", to: "settings#update"',
          'patch "settings/theme", to: "settings#theme"',
          'delete "session", to: "sessions#destroy"',
        ].join('\n'),
      ),
    ).toEqual([
      'GET /about pages#about',
      'POST /contact pages#contact',
      'PUT /settings settings#update',
      'PATCH /settings/theme settings#theme',
      'DELETE /session sessions#destroy',
    ]);
  });

  it("reads 'path' => 'ctrl#action', with parentheses, hash braces and symbol-rocket options", () => {
    expect(
      routesOf(
        [
          'get "/health" => "health#show"',
          "get('status' => 'health#status')",
          'get "x", { to: "x#y" }',
          'get "y", :to => "y#z", :as => "why"',
        ].join('\n'),
      ),
    ).toEqual(['GET /health health#show', 'GET /status health#status', 'GET /x x#y', 'GET /y y#z']);
  });

  it('reads controller: / action: as strings or symbols', () => {
    expect(
      routesOf(['get "profile", controller: :profiles, action: :show', 'put "settings", controller: "settings", action: "update"'].join('\n')),
    ).toEqual(['GET /profile profiles#show', 'PUT /settings settings#update']);
  });

  it('reads match … via: with one verb, a list and :all', () => {
    expect(
      routesOf(
        [
          'match "search", to: "search#index", via: [:get, :post]',
          'match "ping" => "health#ping", via: :get',
          'match "any", to: "any#handle", via: :all',
          'match "words", to: "w#x", via: %i[put patch]',
        ].join('\n'),
      ),
    ).toEqual([
      'GET /search search#index',
      'POST /search search#index',
      'GET /ping health#ping',
      'ALL /any any#handle',
      'PUT /words w#x',
      'PATCH /words w#x',
    ]);
  });

  it('keeps dynamic segments and optional parts as written, with one leading slash and no format suffix', () => {
    expect(routesOf('get "users/:id/card", to: "users#card"\nget "/files/*path", to: "files#show"\nget "(:locale)/home", to: "home#index"')).toEqual([
      'GET /users/:id/card users#card',
      'GET /files/*path files#show',
      'GET /(:locale)/home home#index',
    ]);
  });

  it('derives the handler from a controller/action path (match shorthand) and from a scope controller', () => {
    expect(routesOf('get "photos/search"\nget "/reports/monthly-totals"')).toEqual([
      'GET /photos/search photos#search',
      'GET /reports/monthly-totals reports#monthly_totals',
    ]);
    expect(routesOf('scope controller: :pages do\n  get :about\n  get "terms"\nend\ncontroller :help do\n  get "faq"\nend')).toEqual([
      'GET /about pages#about',
      'GET /terms pages#terms',
      'GET /faq help#faq',
    ]);
  });

  it('keeps a Rack endpoint given to to: as written', () => {
    expect(routesOf('get "up", to: HealthCheck\nmatch "hook", to: Webhooks::Receiver, via: :post')).toEqual([
      'GET /up HealthCheck',
      'POST /hook Webhooks::Receiver',
    ]);
  });

  it('writes framework rails, a NULL handler symbol, the call line and the route name', () => {
    const { routes } = parse('get "about", to: "pages#about", as: :about_us\nget "settings/theme", to: "settings#theme"');
    expect(routes).toEqual([
      { framework: 'rails', method: 'GET', path: '/about', handlerSymbolIndex: null, handlerText: 'pages#about', line: 2, name: 'about_us' },
      { framework: 'rails', method: 'GET', path: '/settings/theme', handlerSymbolIndex: null, handlerText: 'settings#theme', line: 3, name: 'settings_theme' },
    ]);
  });

  it('only reads routes inside a routes.draw block', () => {
    expect(routesOf('get "x", to: "x#y"\nclass Foo\n  def get; end\nend', { wrap: false })).toEqual([]);
    expect(routesOf('Shop::Application.routes.draw do\n  get "a", to: "a#b"\nend\n', { wrap: false })).toEqual(['GET /a a#b']);
  });
});

describe('parseRailsRoutes: root, namespace and scope', () => {
  it('reads root with a string, to: and controller: / action:', () => {
    expect(routesOf('root "home#index"')).toEqual(['GET / home#index']);
    expect(routesOf('root to: "home#index"')).toEqual(['GET / home#index']);
    expect(routesOf('root controller: :home, action: :index')).toEqual(['GET / home#index']);
    expect(parse('root "home#index"').routes[0].name).toBe('root');
  });

  it('namespace adds a path, a controller module and a name prefix', () => {
    const { routes } = parse(
      ['namespace :admin do', '  root to: "dashboard#index"', '  get "stats", to: "dashboard#stats"', '  get "/" => "users#index"', 'end'].join('\n'),
    );
    expect(routes.map((r) => [r.method, r.path, r.handlerText, r.name])).toEqual([
      ['GET', '/admin', 'admin/dashboard#index', 'admin_root'],
      ['GET', '/admin/stats', 'admin/dashboard#stats', 'admin_stats'],
      ['GET', '/admin', 'admin/users#index', 'admin'],
    ]);
  });

  it('nests namespaces and honours path: / module: / as: overrides', () => {
    const { routes } = parse(
      [
        'namespace :api do',
        '  namespace :v1 do',
        '    get "me", to: "users#me"',
        '  end',
        'end',
        'namespace :admin, path: "backoffice", module: "staff", as: "mgmt" do',
        '  get "users", to: "users#index"',
        'end',
      ].join('\n'),
    );
    expect(routes.map((r) => [r.path, r.handlerText, r.name])).toEqual([
      ['/api/v1/me', 'api/v1/users#me', 'api_v1_me'],
      ['/backoffice/users', 'staff/users#index', 'mgmt_users'],
    ]);
  });

  it('scope reads a positional path, path:, module: and as:', () => {
    const { routes } = parse(
      [
        'scope "/legacy", as: "legacy" do',
        '  get "orders", to: "orders#index"',
        'end',
        'scope path: "/v2", module: "api/v2", as: "v2" do',
        '  get "status", to: "status#show"',
        'end',
        'scope module: "storefront" do',
        '  get "faq", to: "faq#show"',
        'end',
        'scope ":account_id" do',
        '  get "home", to: "home#show"',
        'end',
      ].join('\n'),
    );
    expect(routes.map((r) => [r.path, r.handlerText, r.name])).toEqual([
      ['/legacy/orders', 'orders#index', 'legacy_orders'],
      ['/v2/status', 'api/v2/status#show', 'v2_status'],
      ['/faq', 'storefront/faq#show', 'faq'],
      ['/:account_id/home', 'home#show', 'home'],
    ]);
  });

  it('scopes nest inside namespaces; an absolute controller ignores the module', () => {
    expect(
      routesOf(
        [
          'namespace :admin do',
          '  scope module: "reports", path: "r" do',
          '    get "daily", to: "daily#show"',
          '  end',
          '  get "home", to: "/home#index"',
          'end',
        ].join('\n'),
      ),
    ).toEqual(['GET /admin/r/daily admin/reports/daily#show', 'GET /admin/home home#index']);
  });

  it('constraints and defaults blocks are transparent', () => {
    expect(
      routesOf('constraints subdomain: "api" do\n  get "a", to: "a#b"\nend\ndefaults format: :json do\n  get "c", to: "c#d"\nend'),
    ).toEqual(['GET /a a#b', 'GET /c c#d']);
  });
});

describe('parseRailsRoutes: dynamic routes are skipped and counted', () => {
  it('skips routes inside loops, one skip per route call', () => {
    const out = parse(
      [
        '%w[terms privacy].each do |page|',
        '  get page, to: "pages##{page}"',
        '  post page, to: "pages#save"',
        'end',
        'for v in %w[a b]',
        '  get v, to: "v#x"',
        'end',
        '3.times { |i| get "p#{i}", to: "p#show" }',
        'get "kept", to: "k#show"',
      ].join('\n'),
    );
    expect(out.routes.map((r) => r.path)).toEqual(['/kept']);
    expect(out.skipped.map((s) => [s.reason, s.line])).toEqual([
      ['loop', 3],
      ['loop', 4],
      ['loop', 7],
      ['loop', 9],
    ]);
  });

  it('skips routes whose path or handler is a variable or interpolated', () => {
    const out = parse(
      [
        'backstage = "backstage"',
        'get backstage, to: "backstage#index"',
        'get "x", to: handler',
        'get "y/#{name}", to: "y#show"',
        'get "z", controller: ctrl, action: :show',
        'match "w", to: "w#x", via: verbs',
      ].join('\n'),
    );
    expect(out.routes).toEqual([]);
    expect(out.skipped.map((s) => [s.reason, s.line])).toEqual([
      ['variable', 3],
      ['variable', 4],
      ['variable', 5],
      ['variable', 6],
      ['variable', 7],
    ]);
    expect(out.skipped[0].text).toBe('get backstage, to: "backstage#index"');
  });

  it('skips routes under ENV conditionals (if, unless, modifiers, case, ternary)', () => {
    const out = parse(
      [
        'if ENV["ENABLE_BETA"]',
        '  get "beta", to: "beta#index"',
        'else',
        '  get "nobeta", to: "beta#off"',
        'end',
        'unless Rails.env.production?',
        '  get "debug", to: "debug#show"',
        'end',
        'get "flag", to: "flags#show" if ENV["FLAGS"]',
        'case ENV["MODE"]',
        'when "a" then get "a", to: "a#a"',
        'end',
        'namespace :admin do',
        '  get "x", to: "x#y" unless ENV["NO_X"]',
        '  get "kept", to: "k#k"',
        'end',
      ].join('\n'),
    );
    expect(out.routes.map((r) => r.path)).toEqual(['/admin/kept']);
    expect(out.skipped.map((s) => [s.reason, s.line])).toEqual([
      ['conditional', 3],
      ['conditional', 5],
      ['conditional', 8],
      ['conditional', 10],
      ['conditional', 12],
      ['conditional', 15],
    ]);
  });

  it('a conditional without route calls is not counted', () => {
    expect(parse('if ENV["X"]\n  puts "hi"\nend\nget "a", to: "a#b"').skipped).toEqual([]);
  });
});

/** Rows of the recorded `bin/rails routes` output for the application: [verb, path, handler]. */
function recordedRoutes() {
  const text = fs.readFileSync(path.join(FIXTURE, 'rails_routes.txt'), 'utf8');
  const rows = [];
  for (const line of text.split(/\r?\n/).slice(2)) {
    if (line.trim() === '') break; // end of "Routes for application:"
    const m = /^\s*(?:\S+\s+)??([A-Z|]+)?\s+(\/\S*)\s+(\S+)\s*$/.exec(line);
    if (!m) continue;
    for (const verb of (m[1] ?? 'ALL').split('|')) rows.push([verb, m[2].replace(/\(\.:format\)$/, '') || '/', m[3]]);
  }
  return rows;
}

describe('the rails_app fixture', () => {
  const routesRb = () => fs.readFileSync(path.join(FIXTURE, 'config/routes.rb'), 'utf8');
  /** parseRailsRoutes on the fixture, with its draw files read from disk. */
  const parseFixture = (root) => {
    const trees = [];
    const parseFile = (rel) => {
      const abs = path.join(FIXTURE, rel);
      if (!fs.existsSync(abs)) return null;
      const t = grammars.parse('ruby', fs.readFileSync(abs, 'utf8'));
      trees.push(t);
      return t.rootNode;
    };
    try {
      return parseRailsRoutes(root, { parseFile });
    } finally {
      for (const t of trees) t.delete();
    }
  };

  it('has a recorded bin/rails routes output next to it', () => {
    const rows = recordedRoutes();
    expect(rows.length).toBeGreaterThan(50);
    expect(rows).toContainEqual(['GET', '/admin/stats', 'admin/dashboard#stats']);
    expect(rows).toContainEqual(['POST', '/search', 'search#index']);
  });

  it('every route parsed from the fixture matches a row of the recorded output', () => {
    const tree = grammars.parse('ruby', routesRb());
    try {
      const { routes } = parseFixture(tree.rootNode);
      const recorded = recordedRoutes().map((r) => r.join(' '));
      const parsed = routes.map((r) => `${r.method} ${r.path} ${r.handlerText}`);
      expect(parsed).toHaveLength(recorded.length - 3); // all but the loop's two routes and the variable one
      expect(parsed.filter((p) => !recorded.includes(p))).toEqual([]);
      // Every verb / root / namespace / scope route of the recording that part 1 covers is found.
      for (const want of [
        'GET / home#index',
        'GET /health health#show',
        'PUT /settings settings#update',
        'GET /profile profiles#show',
        'GET /search search#index',
        'POST /search search#index',
        'GET /admin admin/dashboard#index',
        'GET /api/v1/me api/v1/users#me',
        'GET /legacy/orders orders#index',
        'GET /v2/status api/v2/status#show',
        'GET /faq storefront/faq#show',
      ]) {
        expect(parsed).toContain(want);
      }
    } finally {
      tree.delete();
    }
  });

  it("skips and counts the fixture's loop, variable and ENV conditional", () => {
    const tree = grammars.parse('ruby', routesRb());
    try {
      expect(parseFixture(tree.rootNode).skipped.map((s) => s.reason)).toEqual(['loop', 'variable', 'conditional']);
    } finally {
      tree.delete();
    }
  });
});
