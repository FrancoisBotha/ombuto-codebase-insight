// Matching OpenAPI operations to detected routes (STAPI-007, epic 20 FR-142;
// src/worker/transform/routeDocs.js): by method and normalised path, with
// path parameters written any way, and servers / basePath prefixes honoured.
import { describe, it, expect } from 'vitest';
import { matchRouteDocs, normaliseRoutePath } from '../../../../src/worker/transform/routeDocs.js';

describe('normaliseRoutePath', () => {
  it('treats /orders/{id}, /orders/:id and /orders/<id> as equal', () => {
    const key = normaliseRoutePath('/orders/{id}');
    expect(normaliseRoutePath('/orders/:id')).toBe(key);
    expect(normaliseRoutePath('/orders/<id>')).toBe(key);
  });

  it('ignores parameter names, types and constraints', () => {
    const key = normaliseRoutePath('/orders/{orderId}/items/{itemId}');
    for (const p of [
      '/orders/:id/items/:item',
      '/orders/<int:order_id>/items/<item_id>',
      '/orders/{id:int}/items/{itemId:guid}',
      '/orders/:id(\\d+)/items/:itemId?',
    ]) {
      expect(normaliseRoutePath(p), p).toBe(key);
    }
  });

  it('ignores a trailing slash, doubled slashes and letter case, and adds a leading slash', () => {
    expect(normaliseRoutePath('api/Orders/')).toBe(normaliseRoutePath('/api//orders'));
    expect(normaliseRoutePath('')).toBe('/');
    expect(normaliseRoutePath('/')).toBe('/');
  });

  it('keeps different literal segments apart', () => {
    expect(normaliseRoutePath('/orders/{id}')).not.toBe(normaliseRoutePath('/orders/latest'));
    expect(normaliseRoutePath('/orders')).not.toBe(normaliseRoutePath('/orders/{id}'));
  });
});

const route = (id, method, path, file = 'src/app.js') => ({ id, method, path, file });
const op = (id, method, path, basePaths = [''], file = 'openapi.yaml') => ({ id, method, path, basePaths, file });
const byStatus = (rows, status) => rows.filter((r) => r.status === status);

describe('matchRouteDocs', () => {
  it('tags documented, undocumented and declared-but-not-found routes', () => {
    const rows = matchRouteDocs({
      routes: [route(1, 'GET', '/orders'), route(2, 'GET', '/orders/:id'), route(3, 'DELETE', '/orders/:id')],
      operations: [op(10, 'GET', '/orders'), op(11, 'GET', '/orders/{orderId}'), op(12, 'POST', '/refunds')],
    });
    expect(byStatus(rows, 'documented').map((r) => [r.routeId, r.operationId])).toEqual([
      [1, 10],
      [2, 11],
    ]);
    expect(byStatus(rows, 'undocumented').map((r) => [r.routeId, r.operationId, r.method, r.path])).toEqual([
      [3, null, 'DELETE', '/orders/:id'],
    ]);
    expect(byStatus(rows, 'declared_not_found').map((r) => [r.routeId, r.operationId, r.method, r.path, r.specFile])).toEqual([
      [null, 12, 'POST', '/refunds', 'openapi.yaml'],
    ]);
    expect(rows.find((r) => r.routeId === 1)).toMatchObject({ routeFile: 'src/app.js', specFile: 'openapi.yaml', path: '/orders' });
  });

  it('matches by method as well as path', () => {
    const rows = matchRouteDocs({ routes: [route(1, 'POST', '/orders')], operations: [op(10, 'GET', '/orders')] });
    expect(rows.map((r) => r.status).sort()).toEqual(['declared_not_found', 'undocumented']);
  });

  it('lets an ALL route (Express app.all) document any method on its path', () => {
    const rows = matchRouteDocs({ routes: [route(1, 'ALL', '/ping')], operations: [op(10, 'GET', '/ping'), op(11, 'HEAD', '/ping')] });
    expect(byStatus(rows, 'documented')).toHaveLength(1);
    expect(byStatus(rows, 'declared_not_found')).toHaveLength(0);
  });

  it('matches path parameters written differently in code and spec', () => {
    const rows = matchRouteDocs({
      routes: [route(1, 'GET', '/users/<int:user_id>', 'app.py'), route(2, 'PUT', '/users/{id:int}', 'Users.cs')],
      operations: [op(10, 'GET', '/users/{userId}'), op(11, 'PUT', '/users/:userId')],
    });
    expect(byStatus(rows, 'documented').map((r) => [r.routeId, r.operationId])).toEqual([
      [1, 10],
      [2, 11],
    ]);
  });

  it('honours servers / basePath prefixes', () => {
    const rows = matchRouteDocs({
      routes: [route(1, 'GET', '/v1/orders'), route(2, 'GET', '/api/users/:id')],
      operations: [op(10, 'GET', '/orders', ['/v1', '/v2']), op(11, 'GET', '/users/{id}', ['/api'])],
    });
    expect(byStatus(rows, 'documented').map((r) => [r.routeId, r.operationId])).toEqual([
      [1, 10],
      [2, 11],
    ]);
  });

  it('falls back to the bare spec path for a route whose prefix is mounted in another file', () => {
    const rows = matchRouteDocs({ routes: [route(1, 'GET', '/orders')], operations: [op(10, 'GET', '/orders', ['/v1'])] });
    expect(byStatus(rows, 'documented').map((r) => [r.routeId, r.operationId])).toEqual([[1, 10]]);
  });

  it('reports a declared-but-not-found operation under its prefixed path', () => {
    const rows = matchRouteDocs({ routes: [], operations: [op(10, 'GET', '/orders', ['/v1'])] });
    expect(rows).toEqual([
      expect.objectContaining({ status: 'declared_not_found', method: 'GET', path: '/v1/orders', operationId: 10, routeId: null }),
    ]);
  });

  it('writes one row per route; an operation matching several routes documents them all', () => {
    const rows = matchRouteDocs({
      routes: [route(1, 'GET', '/a', 'x.js'), route(2, 'GET', '/a', 'y.js')],
      operations: [op(10, 'GET', '/a'), op(11, 'GET', '/a', [''], 'other.yaml')],
    });
    expect(rows.map((r) => [r.status, r.routeId, r.operationId])).toEqual([
      ['documented', 1, 10],
      ['documented', 2, 10],
    ]);
  });
});
