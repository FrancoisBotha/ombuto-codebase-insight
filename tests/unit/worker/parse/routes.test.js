// HTTP route detection (CALLG-004, epic 19 FR-130): per-framework fixtures in
// tests/fixtures/parse/routes/ for Express, Fastify and NestJS. parseSource
// returns `routes`: { framework, method, path, handlerSymbolIndex, handlerText,
// line }, with router / plugin / controller prefixes applied to the path.
// handlerSymbolIndex points into `symbols` when the handler is a named
// function or method in the file; otherwise it is null and handlerText holds
// the handler's source text.
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { ROUTE_RULES, joinRoutePaths, MAX_HANDLER_TEXT_LENGTH } from '../../../../src/worker/parse/routes/index.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/parse/routes');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');

function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx'] });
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

describe('route rules layout', () => {
  it('has one module per framework under src/worker/parse/routes/', () => {
    const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../src/worker/parse/routes');
    for (const f of ['express.js', 'fastify.js', 'nestjs.js', 'index.js']) {
      expect(fs.existsSync(path.join(dir, f)), f).toBe(true);
    }
    expect(Object.keys(ROUTE_RULES)).toEqual(expect.arrayContaining(['express', 'fastify', 'nestjs']));
  });

  it('joins prefixes into one leading-slash path without doubled or trailing slashes', () => {
    expect(joinRoutePaths('/api/', '/users')).toBe('/api/users');
    expect(joinRoutePaths('api', 'users/', ':id')).toBe('/api/users/:id');
    expect(joinRoutePaths('/v1', '/')).toBe('/v1');
    expect(joinRoutePaths('', '')).toBe('/');
    expect(joinRoutePaths('', '*')).toBe('/*');
  });
});

describe('routes · Express', () => {
  const text = read('express.js');
  let r;
  beforeAll(() => {
    r = parse('javascript', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('records app.METHOD(path, handler) with a named repo function as the handler symbol', () => {
    expect(rows(r)).toContainEqual(['express', 'GET', '/health', 'health', 'health', at("app.get('/health'")]);
  });

  it('keeps the source text of an inline handler (the last argument, after middleware)', () => {
    expect(rows(r)).toContainEqual(['express', 'POST', '/login', null, '(req, res) => res.sendStatus(204)', at("app.post('/login'")]);
  });

  it('applies router prefixes through app.use / router.use mounts, nested', () => {
    expect(rows(r)).toContainEqual(['express', 'GET', '/api/users', 'listUsers', 'listUsers', at("users.get('/',")]);
    expect(rows(r)).toContainEqual(['express', 'GET', '/api/users/:id', 'UserHandlers.show', 'UserHandlers.show', at("users.get('/:id'")]);
    const del = r.routes.find((x) => x.method === 'DELETE');
    expect(del).toMatchObject({ path: '/api/users/:id', handlerSymbolIndex: null, line: at("users.delete('/:id'") });
    expect(del.handlerText.startsWith('async function (req, res) {')).toBe(true);
  });

  it('reads app.route(path).METHOD(handler) chains', () => {
    expect(rows(r)).toContainEqual(['express', 'GET', '/books', 'listUsers', 'listUsers', at('.get(listUsers)')]);
    expect(rows(r)).toContainEqual(['express', 'PUT', '/books', null, '(req, res) => res.end()', at('.put((req, res)')]);
  });

  it('records app.all as ALL and an unresolved handler name as text only', () => {
    expect(rows(r)).toContainEqual(['express', 'ALL', '/*', null, 'notFound', at("app.all('*'")]);
  });

  it('records nothing for mounts, middleware or non-route calls, and lists routes in source order', () => {
    expect(r.routes).toHaveLength(8);
    const lines = r.routes.map((x) => x.line);
    expect(lines).toEqual([...lines].sort((a, b) => a - b));
  });

  it('records nothing in a file that does not use Express or Fastify', () => {
    const plain = parse('javascript', "const m = new Map();\nm.get('/x', () => 1);\napp.get('/y', h);\n");
    expect(plain.routes).toEqual([]);
  });

  it('caps long inline handler text', () => {
    const body = 'x'.repeat(MAX_HANDLER_TEXT_LENGTH + 50);
    const long = parse('javascript', `const express = require('express');\nconst app = express();\napp.get('/a', () => '${body}');\n`);
    expect(long.routes[0].handlerText).toHaveLength(MAX_HANDLER_TEXT_LENGTH);
    expect(long.routes[0].handlerText.endsWith('…')).toBe(true);
  });
});

describe('routes · Fastify', () => {
  const text = read('fastify.ts');
  let r;
  beforeAll(() => {
    r = parse('typescript', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('records shorthand routes with a named or inline handler (after route options)', () => {
    expect(rows(r)).toContainEqual(['fastify', 'GET', '/status', 'getStatus', 'getStatus', at("fastify.get('/status'")]);
    expect(rows(r)).toContainEqual(['fastify', 'POST', '/echo', null, 'async (request, reply) => request.body', at("fastify.post('/echo'")]);
  });

  it('reads fastify.route({ method, url, handler }), one row per method', () => {
    expect(rows(r)).toContainEqual(['fastify', 'GET', '/info', 'getStatus', 'getStatus', at('fastify.route({')]);
    expect(rows(r)).toContainEqual(['fastify', 'HEAD', '/info', 'getStatus', 'getStatus', at('fastify.route({')]);
  });

  it('applies register prefixes to inline and named plugins, nested', () => {
    expect(rows(r)).toContainEqual(['fastify', 'GET', '/v1/ping', null, "async () => 'pong'", at("v1.get('/ping'")]);
    expect(rows(r)).toContainEqual(['fastify', 'GET', '/v1/items', null, 'async () => []', at("instance.get('/'")]);
    expect(rows(r)).toContainEqual(['fastify', 'PUT', '/v1/items/:id', 'getStatus', 'getStatus', at("instance.put('/:id'")]);
  });

  it('records exactly the declared routes', () => {
    expect(r.routes).toHaveLength(7);
  });
});

describe('routes · NestJS', () => {
  const text = read('nestjs.ts');
  let r;
  beforeAll(() => {
    r = parse('typescript', text);
  });
  const at = (needle) => lineOf(text, needle);

  it('combines the @Controller prefix with @Get / @Post method decorators; the handler is the method symbol', () => {
    expect(rows(r)).toContainEqual(['nestjs', 'GET', '/users', 'UsersController.findAll', 'UsersController.findAll', at('@Get()')]);
    expect(rows(r)).toContainEqual(['nestjs', 'GET', '/users/:id', 'UsersController.findOne', 'UsersController.findOne', at("@Get(':id')")]);
    expect(rows(r)).toContainEqual(['nestjs', 'POST', '/users', 'UsersController.create', 'UsersController.create', at('@Post()')]);
  });

  it('reads @Controller({ path }) and array paths on a non-exported class', () => {
    expect(rows(r)).toContainEqual(['nestjs', 'PUT', '/admin/settings', 'AdminController.update', 'AdminController.update', at("@Put('settings')")]);
    expect(rows(r)).toContainEqual(['nestjs', 'DELETE', '/admin/cache', 'AdminController.clear', 'AdminController.clear', at('@Delete([')]);
    expect(rows(r)).toContainEqual(['nestjs', 'DELETE', '/admin/sessions', 'AdminController.clear', 'AdminController.clear', at('@Delete([')]);
  });

  it('maps an empty @Controller() and @Get("/") to the root path, and skips undecorated methods', () => {
    expect(rows(r)).toContainEqual(['nestjs', 'GET', '/', 'RootController.root', 'RootController.root', at("@Get('/')")]);
    expect(r.routes).toHaveLength(7);
  });

  it('ignores Controller / Get decorators that do not come from @nestjs/common', () => {
    const other = parse('typescript', "@Controller('x')\nclass A {\n  @Get('y')\n  m() {}\n}\n");
    expect(other.routes).toEqual([]);
  });
});

describe('routes · other languages', () => {
  it('returns an empty list for languages without route rules', async () => {
    const g = await loadGrammars({ languages: ['python'] });
    const r = parseSource({ language: 'python', text: 'def f():\n    pass\n', grammars: g, quality: false });
    expect(r.routes).toEqual([]);
  });
});
