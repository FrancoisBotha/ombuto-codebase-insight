// HTTP route detection, part 3 (FLOW-009, epic 27 FR-171): Go net/http and
// gin, Rust axum, Django URLconf and Koa, on fixtures in
// tests/fixtures/parse/routes/. Same contract as CALLG-004 / CALLG-005:
// parseSource returns `routes` { framework, method, path, handlerSymbolIndex,
// handlerText, line } with same-file prefixes (gin groups, axum nest(),
// Django include(), Koa router prefixes and use() mounts) applied.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { ROUTE_RULES, ROUTE_FRAMEWORKS_BY_LANGUAGE } from '../../../../src/worker/parse/routes/index.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../../..');
const FIXTURES = path.resolve(HERE, '../../../fixtures/parse/routes');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['go', 'rust', 'python', 'javascript', 'typescript'] });
});

const parse = (language, text) => {
  const r = parseSource({ language, text, grammars, quality: false });
  expect(r.status, r.error).toBe('parsed');
  return r;
};

/** Routes as [framework, method, path, handler qualified name | null, handlerText, line]. */
const rows = ({ routes, symbols }) =>
  routes.map((r) => [
    r.framework,
    r.method,
    r.path,
    r.handlerSymbolIndex === null ? null : symbols[r.handlerSymbolIndex].qualifiedName,
    r.handlerText,
    r.line,
  ]);

/** Routes as [method, path]. */
const pairs = ({ routes }) => routes.map((r) => [r.method, r.path]);

const NEW_FRAMEWORKS = ['nethttp', 'gin', 'axum', 'django', 'koa'];

describe('route rules layout (FLOW-009)', () => {
  it('has one module per new framework, run for Go, Rust, Python and TS/JS', () => {
    const dir = path.join(ROOT, 'src/worker/parse/routes');
    for (const f of ['nethttp.js', 'gin.js', 'axum.js', 'django.js', 'koa.js']) expect(fs.existsSync(path.join(dir, f)), f).toBe(true);
    for (const fw of NEW_FRAMEWORKS) expect(typeof ROUTE_RULES[fw], fw).toBe('function');
    expect(ROUTE_FRAMEWORKS_BY_LANGUAGE.go).toEqual(['nethttp', 'gin']);
    expect(ROUTE_FRAMEWORKS_BY_LANGUAGE.rust).toEqual(['axum']);
    expect(ROUTE_FRAMEWORKS_BY_LANGUAGE.python).toContain('django');
    for (const lang of ['javascript', 'typescript', 'tsx']) expect(ROUTE_FRAMEWORKS_BY_LANGUAGE[lang]).toContain('koa');
  });

  it('lists the new frameworks in the Schema.ddl raw_route.framework comment', () => {
    const ddl = fs.readFileSync(path.join(ROOT, 'docs/Data Model/Schema.ddl'), 'utf8');
    const line = ddl.split('\n').find((l) => /^\s*framework\s+TEXT NOT NULL,\s*--.*express/.test(l));
    expect(line).toBeTruthy();
    const names = line.split('--')[1].split('|').map((s) => s.trim());
    for (const fw of NEW_FRAMEWORKS) expect(names, fw).toContain(fw);
  });

  it('bumps EXTRACT_VERSION for the new route frameworks (FR-105)', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(13); // 13 = FLOW-009 routes; later tickets bump it again
  });
});

describe('routes · Go net/http', () => {
  const text = read('nethttp.go');
  let r;
  beforeAll(() => {
    r = parse('go', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('records HandleFunc on a ServeMux and on the http package, ALL when the pattern has no method', () => {
    expect(rows(r)).toContainEqual(['nethttp', 'ALL', '/items', 'Server.listItems', 's.listItems', at('"/items"')]);
    expect(rows(r)).toContainEqual(['nethttp', 'ALL', '/health', 'health', 'health', at('"/health"')]);
  });

  it('reads Go 1.22 "METHOD /path" patterns, with wildcards kept and a host dropped', () => {
    expect(rows(r)).toContainEqual(['nethttp', 'GET', '/users/{id}', 'getUser', 'getUser', at('"GET /users/{id}"')]);
    const post = rows(r).find((x) => x[1] === 'POST');
    expect(post.slice(0, 4)).toEqual(['nethttp', 'POST', '/users', null]);
    expect(post[4]).toMatch(/^func\(w http\.ResponseWriter/);
    expect(pairs(r)).toContainEqual(['DELETE', '/cache']);
  });

  it('records Handle with a handler value, and nothing else', () => {
    expect(rows(r)).toContainEqual(['nethttp', 'ALL', '/static', null, 'http.FileServer(http.Dir("./public"))', at('"/static/"')]);
    expect(r.routes).toHaveLength(6);
  });

  it('ignores Go files that do not import net/http', () => {
    const plain = parse('go', 'package x\n\nfunc f() {\n\tmux.HandleFunc("/x", h)\n}\n');
    expect(plain.routes).toEqual([]);
  });
});

describe('routes · gin', () => {
  const text = read('gin.go');
  let r;
  beforeAll(() => {
    r = parse('go', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('records r.GET / POST / DELETE ... on the engine', () => {
    expect(rows(r)).toContainEqual(['gin', 'GET', '/ping', 'ping', 'ping', at('r.GET("/ping"')]);
  });

  it('applies nested Group prefixes declared in the same file', () => {
    expect(rows(r)).toContainEqual(['gin', 'GET', '/api/v1/users', 'UserHandler.List', 'h.List', at('v1.GET(')]);
    expect(rows(r)).toContainEqual(['gin', 'POST', '/api/v1/users', 'createUser', 'createUser', at('v1.POST(')]);
    expect(rows(r)).toContainEqual(['gin', 'DELETE', '/api/v1/users/:id', null, 'func(c *gin.Context) {}', at('v1.DELETE(')]);
  });

  it('records Any as ALL and Handle(method, path, handler)', () => {
    expect(rows(r)).toContainEqual(['gin', 'ALL', '/any', 'ping', 'ping', at('r.Any(')]);
    expect(rows(r)).toContainEqual(['gin', 'PATCH', '/patched', 'ping', 'ping', at('r.Handle(')]);
  });

  it('records Group itself as no route, and no net/http route either', () => {
    expect(r.routes.some((x) => x.line === at('r.Group("/api")'))).toBe(false);
    expect(r.routes.every((x) => x.framework === 'gin')).toBe(true);
    expect(r.routes).toHaveLength(6);
  });

  it('ignores Go files that do not import gin', () => {
    const plain = parse('go', 'package x\n\nfunc f() {\n\tr.GET("/x", h)\n}\n');
    expect(plain.routes).toEqual([]);
  });
});

describe('routes · axum', () => {
  const text = read('axum.rs');
  let r;
  beforeAll(() => {
    r = parse('rust', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('records route(path, get(h).post(h2)) chains, one row per method', () => {
    expect(rows(r)).toContainEqual(['axum', 'GET', '/', 'root', 'root', at('get(root)')]);
    expect(rows(r)).toContainEqual(['axum', 'POST', '/items', 'create_user', 'create_user', at('axum::routing::post(')]);
  });

  it('applies nest() prefixes through let-bound routers and router-returning functions in the same file', () => {
    expect(rows(r)).toContainEqual(['axum', 'GET', '/api/users', 'list_users', 'list_users', at('get(list_users)')]);
    expect(rows(r)).toContainEqual(['axum', 'POST', '/api/users', 'create_user', 'create_user', at('get(list_users)')]);
    expect(rows(r)).toContainEqual(['axum', 'GET', '/api/users/:id', 'get_user', 'get_user', at('get(get_user)')]);
    expect(rows(r)).toContainEqual(['axum', 'DELETE', '/api/users/:id', 'delete_user', 'delete_user', at('get(get_user)')]);
    expect(rows(r)).toContainEqual(['axum', 'GET', '/api/health', null, '|| async { "ok" }', at('"/health"')]);
  });

  it('records nest() itself as no route', () => {
    expect(r.routes).toHaveLength(7);
  });

  it('ignores Rust files that do not use axum', () => {
    const plain = parse('rust', 'fn f() {\n    Router::new().route("/x", get(h));\n}\n');
    expect(plain.routes).toEqual([]);
  });
});

describe('routes · Django URLconf', () => {
  const text = read('django_urls.py');
  let r;
  beforeAll(() => {
    r = parse('python', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('records path() function views as ALL, with the handler symbol when declared in the file', () => {
    expect(rows(r)).toContainEqual(['django', 'ALL', '/', 'index', 'index', at('path("", index')]);
  });

  it('turns re_path() regexes into paths with named groups as <name>', () => {
    expect(rows(r)).toContainEqual(['django', 'ALL', '/archive/<year>', null, 'archive', at('re_path(')]);
  });

  it('applies include() prefixes for lists in the same file (named and inline)', () => {
    expect(rows(r)).toContainEqual(['django', 'ALL', '/api/v1/items/<int:pk>', null, 'item_detail', at('views.item_detail')]);
    expect(rows(r)).toContainEqual(['django', 'ALL', '/inline/one', 'index', 'index', at('path("one/"')]);
  });

  it('maps class-based views to their HTTP method handlers, or dispatch when the class is elsewhere', () => {
    expect(rows(r)).toContainEqual(['django', 'GET', '/api/v1/items', 'ItemView.get', 'ItemView.get', at('ItemView.as_view()')]);
    expect(rows(r)).toContainEqual(['django', 'POST', '/api/v1/items', 'ItemView.post', 'ItemView.post', at('ItemView.as_view()')]);
    expect(rows(r)).toContainEqual(['django', 'ALL', '/articles/<slug:slug>', null, 'ArticleDetail.dispatch', at('ArticleDetail.as_view()')]);
    expect(r.routes.some((x) => x.handlerText.includes('helper'))).toBe(false);
  });

  it('records an include() of another module as no route in this file', () => {
    expect(r.routes.some((x) => x.path.startsWith('/blog'))).toBe(false);
    expect(r.routes).toHaveLength(7);
  });

  it('keeps an included module’s own paths relative', () => {
    const blog = parse('python', 'from django.urls import path\nfrom . import views\n\nurlpatterns = [\n    path("posts/<int:id>/", views.post_detail),\n]\n');
    expect(rows(blog)).toEqual([['django', 'ALL', '/posts/<int:id>', null, 'post_detail', 5]]);
  });

  it('ignores Python files that do not import Django', () => {
    const plain = parse('python', 'urlpatterns = [path("x/", view)]\n');
    expect(plain.routes).toEqual([]);
  });
});

describe('routes · Koa', () => {
  const text = read('koa.js');
  let r;
  beforeAll(() => {
    r = parse('javascript', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('applies the new Router({ prefix }) option', () => {
    expect(rows(r)).toContainEqual(['koa', 'GET', '/api/users', 'listUsers', 'listUsers', at("router.get('/users'")]);
    const post = rows(r).find((x) => x[1] === 'POST');
    expect(post.slice(0, 4)).toEqual(['koa', 'POST', '/api/users', null]);
  });

  it('reads named routes, del as DELETE and all as ALL', () => {
    expect(rows(r)).toContainEqual(['koa', 'GET', '/api/users/:id', 'listUsers', 'listUsers', at("router.get('user'")]);
    expect(pairs(r)).toContainEqual(['DELETE', '/api/users/:id']);
    expect(pairs(r)).toContainEqual(['ALL', '/api/any']);
  });

  it('applies router.prefix() and nested routers mounted with use(path, child.routes())', () => {
    expect(pairs(r)).toContainEqual(['PUT', '/admin/settings']);
    expect(pairs(r)).toContainEqual(['GET', '/api/nested/inner']);
  });

  it('ignores receivers that are not routers', () => {
    expect(r.routes.some((x) => x.line === at("ctx.get('X-Header')"))).toBe(false);
    expect(r.routes.every((x) => x.framework === 'koa')).toBe(true);
    expect(r.routes).toHaveLength(7);
  });

  it('works with import syntax from koa-router in TypeScript', () => {
    const ts = parse('typescript', "import Router from 'koa-router';\nconst r = new Router({ prefix: '/v2' });\nr.patch('/x', h);\n");
    expect(pairs(ts)).toEqual([['PATCH', '/v2/x']]);
  });

  it('ignores files that do not import a Koa router', () => {
    const plain = parse('javascript', "const router = new Router();\nrouter.get('/x', h);\n");
    expect(plain.routes).toEqual([]);
  });
});
