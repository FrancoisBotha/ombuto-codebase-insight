// Test helper (not a test) for the route surface builder (STAPI-008, epic 20
// FR-140, FR-142): seeds an analysed commit with the rows Extract files and
// Transform leave for detected routes and their OpenAPI documentation:
// raw_symbol handlers, raw_route (Epic 19), raw_openapi_file /
// raw_openapi_operation and metric_route_doc (STAPI-007).
//
//   src/orders/routes.ts            express
//     GET  /api/v1/orders           listOrders (handler symbol, line 10)   documented
//     POST /api/v1/orders           createOrder (handler symbol, line 20)  documented
//     GET  /api/v1/orders/:id       inline arrow (no symbol)               undocumented
//   src/users/users.controller.ts   nestjs
//     GET    /users/:id             UsersController.findOne (symbol)       documented
//     DELETE /users/:id             UsersController.remove (by name only)  undocumented
//   src/health.ts                   express
//     GET  /health                  health (symbol)                        undocumented
//   openapi.yaml                    declares the documented ones plus three
//                                   no route matches: PUT /api/v1/orders/{id}
//                                   (line 30), GET /api/v1/invoices (40),
//                                   DELETE /status (50)
import { seedCommit, seedSymbol, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';

export const ORDERS_FILE = 'src/orders/routes.ts';
export const USERS_FILE = 'src/users/users.controller.ts';
export const HEALTH_FILE = 'src/health.ts';
export const SPEC_FILE = 'openapi.yaml';

const lines = (n) => `${'x\n'.repeat(n)}`;

/**
 * Seeds the fixture into `db`.
 * @param {object} [opts]
 * @param {string} [opts.commitSha]
 * @param {string} [opts.transform]   Transform's stage status
 * @param {boolean} [opts.spec]       false: no OpenAPI file, so no metric_route_doc rows
 * @param {boolean} [opts.shuffle]    inserts rows in another order (and decoys first), so ids differ
 */
export function seedRouteSurface(db, { commitSha = COMMIT_A, transform = 'done', spec = true, shuffle = false } = {}) {
  const files = [
    { path: ORDERS_FILE, content: lines(40) },
    { path: USERS_FILE, content: lines(30) },
    { path: HEALTH_FILE, content: lines(10) },
  ];
  if (spec) files.push({ path: SPEC_FILE, content: lines(60) });
  seedCommit(db, { commitSha, files, stages: { transform: { status: transform } } });
  const blob = (path) => fakeBlobSha(`${commitSha}:${path}`);

  if (shuffle) {
    for (let i = 0; i < 4; i++) seedSymbol(db, { blobSha: blob(HEALTH_FILE), kind: 'variable', name: `decoy${i}`, startLine: 1 });
  }
  const ids = {};
  const symbols = [
    () => (ids.listOrders = seedSymbol(db, { blobSha: blob(ORDERS_FILE), kind: 'function', name: 'listOrders', startLine: 10, endLine: 14, fn: {} })),
    () => (ids.createOrder = seedSymbol(db, { blobSha: blob(ORDERS_FILE), kind: 'function', name: 'createOrder', startLine: 20, endLine: 26, fn: {} })),
    () => (ids.health = seedSymbol(db, { blobSha: blob(HEALTH_FILE), kind: 'function', name: 'health', startLine: 3, endLine: 5, fn: {} })),
    () => (ids.UsersController = seedSymbol(db, { blobSha: blob(USERS_FILE), kind: 'class', name: 'UsersController', startLine: 5, endLine: 25 })),
  ];
  for (const s of shuffle ? [...symbols].reverse() : symbols) s();
  ids.findOne = seedSymbol(db, {
    blobSha: blob(USERS_FILE), kind: 'method', name: 'findOne', qualifiedName: 'UsersController.findOne', parentId: ids.UsersController, startLine: 8, endLine: 11, fn: {},
  });
  ids.remove = seedSymbol(db, {
    blobSha: blob(USERS_FILE), kind: 'method', name: 'remove', qualifiedName: 'UsersController.remove', parentId: ids.UsersController, startLine: 15, endLine: 18, fn: {},
  });

  const insertRoute = db.prepare(
    'INSERT INTO raw_route (blob_sha, framework, method, path, handler_symbol_id, handler_text, line) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const routeRows = [
    ['listOrders', ORDERS_FILE, 'express', 'GET', '/api/v1/orders', ids.listOrders, 'listOrders', 5],
    ['createOrder', ORDERS_FILE, 'express', 'POST', '/api/v1/orders', ids.createOrder, 'createOrder', 6],
    ['orderById', ORDERS_FILE, 'express', 'GET', '/api/v1/orders/:id', null, '(req, res) => res.json(find(req.params.id))', 7],
    ['findOne', USERS_FILE, 'nestjs', 'GET', '/users/:id', ids.findOne, 'UsersController.findOne', 7],
    ['remove', USERS_FILE, 'nestjs', 'DELETE', '/users/:id', null, 'UsersController.remove', 14],
    ['health', HEALTH_FILE, 'express', 'GET', '/health', ids.health, 'health', 2],
  ];
  const routeIds = {};
  for (const [key, file, fw, method, path, sym, text, line] of shuffle ? [...routeRows].reverse() : routeRows) {
    routeIds[key] = Number(insertRoute.run(blob(file), fw, method, path, sym, text, line).lastInsertRowid);
  }
  if (!spec) return { ids, routeIds };

  db.prepare(
    `INSERT INTO raw_openapi_file (blob_sha, format, spec_version, status, base_paths, operation_count, remote_ref_count, error)
     VALUES (?, 'openapi', '3.0.3', 'parsed', '["/api/v1"]', 7, 0, NULL)`,
  ).run(blob(SPEC_FILE));
  const insertOp = db.prepare('INSERT INTO raw_openapi_operation (blob_sha, method, path, operation_id, line) VALUES (?, ?, ?, ?, ?)');
  const opRows = [
    ['listOrders', 'GET', '/orders', 'listOrders', 10],
    ['createOrder', 'POST', '/orders', 'createOrder', 15],
    ['findUser', 'GET', '/users/{id}', 'findUser', 20],
    ['updateOrder', 'PUT', '/orders/{id}', 'updateOrder', 30],
    ['listInvoices', 'GET', '/invoices', null, 40],
    ['status', 'DELETE', '/status', 'deleteStatus', 50],
  ];
  const opIds = {};
  for (const [key, method, path, opId, line] of shuffle ? [...opRows].reverse() : opRows) {
    opIds[key] = Number(insertOp.run(blob(SPEC_FILE), method, path, opId, line).lastInsertRowid);
  }

  const insertDoc = db.prepare(
    `INSERT INTO metric_route_doc (commit_sha, status, method, path, route_id, route_file, openapi_operation_id, openapi_file)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const docRows = [
    ['documented', 'GET', '/api/v1/orders', routeIds.listOrders, ORDERS_FILE, opIds.listOrders, SPEC_FILE],
    ['documented', 'POST', '/api/v1/orders', routeIds.createOrder, ORDERS_FILE, opIds.createOrder, SPEC_FILE],
    ['undocumented', 'GET', '/api/v1/orders/:id', routeIds.orderById, ORDERS_FILE, null, null],
    ['documented', 'GET', '/users/:id', routeIds.findOne, USERS_FILE, opIds.findUser, SPEC_FILE],
    ['undocumented', 'DELETE', '/users/:id', routeIds.remove, USERS_FILE, null, null],
    ['undocumented', 'GET', '/health', routeIds.health, HEALTH_FILE, null, null],
    ['declared_not_found', 'PUT', '/api/v1/orders/{id}', null, null, opIds.updateOrder, SPEC_FILE],
    ['declared_not_found', 'GET', '/api/v1/invoices', null, null, opIds.listInvoices, SPEC_FILE],
    ['declared_not_found', 'DELETE', '/status', null, null, opIds.status, SPEC_FILE],
  ];
  for (const r of shuffle ? [...docRows].reverse() : docRows) insertDoc.run(commitSha, ...r);
  return { ids, routeIds, opIds };
}

export const REPO_SCOPE = Object.freeze({ kind: 'repo', path: null });
