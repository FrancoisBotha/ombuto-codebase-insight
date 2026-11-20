// OpenAPI / Swagger extraction (STAPI-007, epic 20 FR-142, NFR-040;
// src/worker/parse/openapi.js). YAML is read with the vendored
// tree-sitter-yaml grammar, JSON with JSON.parse. Local `#/...` $refs are
// resolved; any other $ref (a URL or another file) is skipped and counted.
// Files over the size limit are skipped and counted, never parsed.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { OPENAPI_MAX_BYTES, OPENAPI_MAX_YAML_LINES, extractOpenApi, openApiFormatOf } from '../../../../src/worker/parse/openapi.js';

const YAML_SPEC = [
  'openapi: 3.0.3', // 1
  'info:', // 2
  '  title: Orders', // 3
  '  version: "1"', // 4
  'servers:', // 5
  '  - url: https://api.example.com/v1', // 6
  '  - url: "{scheme}://staging.example.com/{base}"', // 7
  '    variables:', // 8
  '      scheme:', // 9
  '        default: https', // 10
  '      base:', // 11
  '        default: v2', // 12
  'paths:', // 13
  '  /orders:', // 14
  '    summary: Orders', // 15
  '    parameters: []', // 16
  '    get:', // 17
  '      operationId: listOrders', // 18
  '      responses:', // 19
  "        '200':", // 20
  '          content:', // 21
  '            application/json:', // 22
  '              schema:', // 23
  "                $ref: 'https://schemas.example.com/order-list.json'", // 24
  '    post:', // 25
  '      operationId: createOrder', // 26
  '      requestBody:', // 27
  '        $ref: ./bodies/order.yaml', // 28
  "  '/orders/{orderId}':", // 29
  "    $ref: '#/components/pathItems/OrderById'", // 30
  '  /health:', // 31
  '    x-internal: true', // 32
  '    head: {}', // 33
  'components:', // 34
  '  pathItems:', // 35
  '    OrderById:', // 36
  '      get:', // 37
  '        operationId: getOrder', // 38
  '      delete:', // 39
  "        $ref: '#/components/x-ops/remove'", // 40
  '  x-ops:', // 41
  '    remove:', // 42
  '      operationId: removeOrder', // 43
  '',
].join('\n');

const JSON_SPEC = JSON.stringify(
  {
    swagger: '2.0',
    info: { title: 'Users', version: '1' },
    basePath: '/api/',
    paths: {
      '/users/{userId}': {
        get: { operationId: 'getUser', responses: { 200: { schema: { $ref: '#/definitions/User' } } } },
        put: { responses: { 200: { schema: { $ref: 'http://example.com/user.json#/User' } } } },
      },
    },
    definitions: { User: { type: 'object' } },
  },
  null,
  2,
);

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['yaml'] });
});

describe('openApiFormatOf', () => {
  it('recognises YAML with openapi: or swagger: at the root, and JSON with a root openapi / swagger key', () => {
    expect(openApiFormatOf(['api/openapi.yaml'], YAML_SPEC)).toEqual({ format: 'openapi', syntax: 'yaml' });
    expect(openApiFormatOf(['spec.yml'], 'swagger: "2.0"\npaths: {}\n')).toEqual({ format: 'swagger', syntax: 'yaml' });
    expect(openApiFormatOf(['docs/swagger.json'], JSON_SPEC)).toEqual({ format: 'swagger', syntax: 'json' });
  });

  it('ignores YAML and JSON that are not OpenAPI documents, and other file types', () => {
    expect(openApiFormatOf(['.github/workflows/ci.yml'], 'name: ci\non: push\n')).toBeNull();
    // Indented, so not a root key.
    expect(openApiFormatOf(['x.yaml'], 'tools:\n  openapi: 3.0.0\n')).toBeNull();
    expect(openApiFormatOf(['package.json'], '{"name": "x", "scripts": {"openapi": "openapi-gen"}}')).toBeNull();
    expect(openApiFormatOf(['openapi.md'], 'openapi: 3.0.0\n')).toBeNull();
    expect(openApiFormatOf(['openapi.yaml'], null)).toBeNull();
  });
});

describe('extractOpenApi', () => {
  it('returns null for a file that is not an OpenAPI document', () => {
    expect(extractOpenApi({ text: 'name: ci\n', paths: ['ci.yml'], grammars })).toBeNull();
  });

  it('reads a YAML OpenAPI 3 file with the YAML grammar: operations, operation ids and lines', () => {
    const r = extractOpenApi({ text: YAML_SPEC, paths: ['api/openapi.yaml'], grammars });
    expect(r.status).toBe('parsed');
    expect(r.format).toBe('openapi');
    expect(r.specVersion).toBe('3.0.3');
    expect(r.operations).toEqual([
      { method: 'GET', path: '/orders', operationId: 'listOrders', line: 17 },
      { method: 'POST', path: '/orders', operationId: 'createOrder', line: 25 },
      // Path item behind a local $ref: resolved, lines where the operation is written.
      { method: 'GET', path: '/orders/{orderId}', operationId: 'getOrder', line: 37 },
      // An operation that is itself a local $ref.
      { method: 'DELETE', path: '/orders/{orderId}', operationId: 'removeOrder', line: 39 },
      { method: 'HEAD', path: '/health', operationId: null, line: 33 },
    ]);
  });

  it('takes path prefixes from servers (URL host dropped, variables from their defaults)', () => {
    const r = extractOpenApi({ text: YAML_SPEC, paths: ['api/openapi.yaml'], grammars });
    expect(r.basePaths).toEqual(['/v1', '/v2']);
  });

  it('skips and counts $refs that are not local (URLs and other files)', () => {
    const r = extractOpenApi({ text: YAML_SPEC, paths: ['api/openapi.yaml'], grammars });
    expect(r.remoteRefs).toBe(2);
  });

  it('reads a JSON Swagger 2 file as JSON, with basePath as the prefix', () => {
    const r = extractOpenApi({ text: JSON_SPEC, paths: ['docs/swagger.json'], grammars });
    expect(r.status).toBe('parsed');
    expect(r.format).toBe('swagger');
    expect(r.specVersion).toBe('2.0');
    expect(r.basePaths).toEqual(['/api']);
    expect(r.remoteRefs).toBe(1);
    const lines = JSON_SPEC.split('\n');
    const lineOf = (needle) => lines.findIndex((l) => l.includes(needle)) + 1;
    expect(r.operations).toEqual([
      { method: 'GET', path: '/users/{userId}', operationId: 'getUser', line: lineOf('"get"') },
      { method: 'PUT', path: '/users/{userId}', operationId: null, line: lineOf('"put"') },
    ]);
  });

  it('uses no prefix when there are no servers, or the server URL has no path', () => {
    const text = 'openapi: 3.1.0\nservers:\n  - url: http://localhost:8080\npaths:\n  /a:\n    get: {}\n';
    expect(extractOpenApi({ text, paths: ['openapi.yaml'], grammars }).basePaths).toEqual(['']);
    const none = 'openapi: 3.1.0\npaths:\n  /a:\n    get: {}\n';
    expect(extractOpenApi({ text: none, paths: ['openapi.yaml'], grammars }).basePaths).toEqual(['']);
  });

  it('skips and reports a file over the size limit without parsing it', () => {
    expect(OPENAPI_MAX_BYTES).toBeGreaterThan(0);
    const r = extractOpenApi({ text: YAML_SPEC, paths: ['api/openapi.yaml'], grammars, maxBytes: 100 });
    expect(r.status).toBe('too_large');
    expect(r.format).toBe('openapi');
    expect(r.operations).toEqual([]);
  });

  it('skips a YAML file over the grammar line limit as too large', () => {
    const many = `openapi: 3.0.0\npaths:\n  /a:\n    get: {}\n${'# x\n'.repeat(OPENAPI_MAX_YAML_LINES)}`;
    const r = extractOpenApi({ text: many, paths: ['openapi.yaml'], grammars });
    expect(r.status).toBe('too_large');
    expect(r.error).toMatch(/lines/);
    const atLimit = `openapi: 3.0.0\npaths:\n  /a:\n    get: {}\n${'# x\n'.repeat(OPENAPI_MAX_YAML_LINES - 4)}`;
    expect(extractOpenApi({ text: atLimit, paths: ['openapi.yaml'], grammars }).status).toBe('parsed');
  });

  it('finds JSON lines for operations behind a local $ref and for escaped keys', () => {
    const text = JSON.stringify(
      {
        openapi: '3.1.0',
        paths: { '/a/{id}': { $ref: '#/components/pathItems/A' }, '/b\\"q': { post: {} } },
        components: { pathItems: { A: { get: { operationId: 'getA' } } } },
      },
      null,
      2,
    );
    const lines = text.split('\n');
    const r = extractOpenApi({ text, paths: ['openapi.json'], grammars });
    expect(r.operations).toEqual([
      { method: 'GET', path: '/a/{id}', operationId: 'getA', line: lines.findIndex((l) => l.includes('"get"')) + 1 },
      { method: 'POST', path: '/b\\"q', operationId: null, line: lines.findIndex((l) => l.includes('"post"')) + 1 },
    ]);
  });

  it('reports a candidate that does not parse as unparsed, never throwing', () => {
    const yaml = extractOpenApi({ text: 'openapi: 3.0.0\npaths:\n  /a: [\n', paths: ['openapi.yaml'], grammars });
    expect(yaml.status).toBe('unparsed');
    expect(yaml.error).toMatch(/line/);
    const json = extractOpenApi({ text: '{"openapi": "3.0.0", "paths": {', paths: ['openapi.json'], grammars });
    expect(json.status).toBe('unparsed');
    expect(json.operations).toEqual([]);
  });
});
