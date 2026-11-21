// HTTP route detection, part 2 (CALLG-005, epic 19 FR-130): Spring (Java),
// ASP.NET Core (C#), FastAPI and Flask (Python), on fixtures in
// tests/fixtures/parse/routes/. Same contract as CALLG-004: parseSource
// returns `routes` { framework, method, path, handlerSymbolIndex,
// handlerText, line } with class-level, router, group and blueprint prefixes
// applied to the path.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { ROUTE_RULES, ROUTE_FRAMEWORKS_BY_LANGUAGE } from '../../../../src/worker/parse/routes/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.resolve(HERE, '../../../fixtures/parse/routes');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['java', 'c_sharp', 'python'] });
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

describe('route rules layout (CALLG-005)', () => {
  it('has one module per framework and runs them for Java, C# and Python', () => {
    const dir = path.resolve(HERE, '../../../../src/worker/parse/routes');
    for (const f of ['spring.js', 'aspnetcore.js', 'fastapi.js', 'flask.js']) {
      expect(fs.existsSync(path.join(dir, f)), f).toBe(true);
    }
    for (const fw of ['spring', 'aspnetcore', 'fastapi', 'flask']) expect(typeof ROUTE_RULES[fw]).toBe('function');
    expect(ROUTE_FRAMEWORKS_BY_LANGUAGE.java).toEqual(['spring']);
    expect(ROUTE_FRAMEWORKS_BY_LANGUAGE.c_sharp).toEqual(['aspnetcore']);
    expect(ROUTE_FRAMEWORKS_BY_LANGUAGE.python.slice(0, 2)).toEqual(['fastapi', 'flask']); // FLOW-009 adds django
  });
});

describe('routes · Spring', () => {
  const text = read('spring.java');
  let r;
  beforeAll(() => {
    r = parse('java', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('applies the class @RequestMapping prefix to @GetMapping methods, with the method as handler', () => {
    expect(rows(r)).toContainEqual(['spring', 'GET', '/api/users', 'UserController.list', 'UserController.list', text.split('\n').findIndex((l) => l.trim() === '@GetMapping') + 1]);
    expect(rows(r)).toContainEqual(['spring', 'GET', '/api/users/{id}', 'UserController.get', 'UserController.get', at('@GetMapping("/{id}")')]);
  });

  it('reads value= and path= attributes, including arrays of paths', () => {
    expect(rows(r)).toContainEqual(['spring', 'POST', '/api/users', 'UserController.create', 'UserController.create', at('@PostMapping(')]);
    expect(pairs(r)).toContainEqual(['PUT', '/api/users/{id}']);
    expect(pairs(r)).toContainEqual(['PUT', '/api/users/{id}/replace']);
    expect(pairs(r)).toContainEqual(['DELETE', '/api/users/{id}']);
    expect(pairs(r)).toContainEqual(['PATCH', '/api/users/{id}']);
  });

  it('takes @RequestMapping(method = ...) methods, one row per method, and ALL when none is given', () => {
    expect(rows(r)).toContainEqual(['spring', 'POST', '/api/users/search', 'UserController.search', 'UserController.search', at('"/search"')]);
    expect(pairs(r)).toContainEqual(['PUT', '/api/users/bulk']);
    expect(pairs(r)).toContainEqual(['PATCH', '/api/users/bulk']);
    expect(pairs(r)).toContainEqual(['ALL', '/api/users/any']);
  });

  it('handles a controller without a class prefix and skips methods without a mapping and the class mapping itself', () => {
    expect(rows(r)).toContainEqual(['spring', 'GET', '/health', 'HealthController.health', 'HealthController.health', at('@GetMapping("/health")')]);
    expect(r.routes.some((x) => x.handlerText.endsWith('.helper'))).toBe(false);
    expect(r.routes).toHaveLength(12);
  });

  it('ignores Java files that do not import Spring web annotations', () => {
    const plain = parse('java', 'class A {\n  @GetMapping("/x")\n  void x() {}\n}\n');
    expect(plain.routes).toEqual([]);
  });
});

describe('routes · ASP.NET Core', () => {
  const text = read('aspnetcore.cs');
  let r;
  beforeAll(() => {
    r = parse('c_sharp', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('applies the class [Route] prefix with [controller] replaced by the controller name', () => {
    expect(rows(r)).toContainEqual(['aspnetcore', 'GET', '/api/Products', 'ProductsController.List', 'ProductsController.List', at('[HttpGet]')]);
    expect(rows(r)).toContainEqual(['aspnetcore', 'GET', '/api/Products/{id}', 'ProductsController.Get', 'ProductsController.Get', at('[HttpGet("{id}")]')]);
    expect(pairs(r)).toContainEqual(['POST', '/api/Products']);
    expect(pairs(r)).toContainEqual(['DELETE', '/api/Products/{id}']);
  });

  it('records every verb attribute on a method, and combines a method [Route] with a verb without template', () => {
    expect(pairs(r)).toContainEqual(['PUT', '/api/Products/{id}']);
    expect(pairs(r)).toContainEqual(['PATCH', '/api/Products/{id}']);
    expect(pairs(r)).toContainEqual(['POST', '/api/Products/search']);
  });

  it('does not apply the class prefix to a template starting with /', () => {
    expect(pairs(r)).toContainEqual(['GET', '/absolute/ping']);
  });

  it('handles a [Route]-only controller and the [action] token, and skips non-action methods', () => {
    expect(pairs(r)).toContainEqual(['GET', '/v2/orders/{id:int}']);
    expect(rows(r)).toContainEqual(['aspnetcore', 'POST', '/v2/orders/Submit', 'OrdersController.Submit', 'OrdersController.Submit', at('[HttpPost("[action]")]')]);
    expect(r.routes.some((x) => x.handlerText.includes('NotAnAction'))).toBe(false);
  });

  it('detects minimal APIs (MapGet / MapPost / ...) with nested MapGroup prefixes', () => {
    expect(rows(r)).toContainEqual(['aspnetcore', 'GET', '/health', null, '() => "ok"', at('app.MapGet("/health"')]);
    expect(rows(r)).toContainEqual(['aspnetcore', 'POST', '/login', 'Endpoints.Login', 'Login', at('app.MapPost(')]);
    expect(rows(r)).toContainEqual(['aspnetcore', 'GET', '/api/items', 'Endpoints.ListItems', 'ListItems', at('items.MapGet(')]);
    expect(pairs(r)).toContainEqual(['PUT', '/api/items/{id}']);
    expect(rows(r)).toContainEqual(['aspnetcore', 'DELETE', '/api/items/{id}', 'Endpoints.DeleteItem', 'DeleteItem', at('items.MapDelete(')]);
    expect(pairs(r)).toContainEqual(['OPTIONS', '/opts']);
    expect(pairs(r)).toContainEqual(['HEAD', '/opts']);
  });

  it('records MapGroup itself as no route', () => {
    expect(r.routes.some((x) => x.line === at('MapGroup("/api")'))).toBe(false);
    expect(r.routes).toHaveLength(17);
  });
});

describe('routes · FastAPI', () => {
  const text = read('fastapi_app.py');
  let r;
  beforeAll(() => {
    r = parse('python', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('records @app.get on the application', () => {
    expect(rows(r)).toContainEqual(['fastapi', 'GET', '/health', 'health', 'health', at('@app.get("/health")')]);
  });

  it('applies the APIRouter prefix and the include_router prefix to @router.METHOD routes', () => {
    expect(rows(r)).toContainEqual(['fastapi', 'GET', '/api/users', 'list_users', 'list_users', at('@router.get("/")')]);
    expect(rows(r)).toContainEqual(['fastapi', 'GET', '/api/users/{user_id}', 'get_user', 'get_user', at('@router.get("/{user_id}")')]);
    expect(pairs(r)).toContainEqual(['POST', '/api/users']);
  });

  it('reads api_route(methods=[...]) and include_router prefixes on a router without its own prefix', () => {
    expect(pairs(r)).toContainEqual(['PUT', '/api/users/sync']);
    expect(pairs(r)).toContainEqual(['PATCH', '/api/users/sync']);
    expect(rows(r)).toContainEqual(['fastapi', 'DELETE', '/admin/cache', 'clear_cache', 'clear_cache', at('@admin.delete(')]);
    expect(r.routes).toHaveLength(7);
    expect(r.routes.every((x) => x.framework === 'fastapi')).toBe(true);
  });

  it('ignores Python files that do not import fastapi', () => {
    expect(parse('python', 'app = object()\n\n@app.get("/x")\ndef x():\n    pass\n').routes).toEqual([]);
  });
});

describe('routes · Flask', () => {
  const text = read('flask_app.py');
  let r;
  beforeAll(() => {
    r = parse('python', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('records @app.route as GET by default and one row per methods= entry', () => {
    expect(rows(r)).toContainEqual(['flask', 'GET', '/', 'index', 'index', at('@app.route("/")')]);
    expect(pairs(r)).toContainEqual(['GET', '/login']);
    expect(rows(r)).toContainEqual(['flask', 'POST', '/login', 'login', 'login', at('@app.route("/login"')]);
  });

  it('applies the Blueprint url_prefix to @bp.route and @bp.METHOD routes', () => {
    expect(rows(r)).toContainEqual(['flask', 'GET', '/users/<int:user_id>', 'get_user', 'get_user', at('@bp.route("/<int:user_id>")')]);
    expect(pairs(r)).toContainEqual(['POST', '/users']);
    expect(pairs(r)).toContainEqual(['GET', '/users/me']);
  });

  it('uses the register_blueprint url_prefix, which replaces the blueprint own prefix', () => {
    expect(pairs(r)).toContainEqual(['DELETE', '/items/<item_id>']);
    expect(rows(r)).toContainEqual(['flask', 'GET', '/admin/stats', 'stats', 'stats', at('@admin.route(')]);
    expect(r.routes.some((x) => x.path.startsWith('/old'))).toBe(false);
    expect(r.routes).toHaveLength(8);
    expect(r.routes.every((x) => x.framework === 'flask')).toBe(true);
  });
});
