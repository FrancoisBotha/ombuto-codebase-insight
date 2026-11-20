// Test helper (not a test) for the module API builder (STAPI-006, FR-141):
// seeds an analysed commit with the rows Extract files and Transform leave
// for a module's public API: exported raw_symbol rows (functions, a class, a
// constant, an interface) over real source text, raw_import names and
// metric_import_edge rows from consuming modules.
//
//   src/orders   the module under test
//     orderService.ts  createOrder (2 consumers), OrderService (1),
//                      MAX_ITEMS (no consumers), cancelOrder (no consumers,
//                      a long signature), helper (not exported)
//     types.ts         Order (interface, 1 consumer via whole-module import)
//   src/web      imports createOrder and OrderService
//   src/jobs     imports createOrder; imports types.ts as a whole module
//   src/orders/internal.ts imports createOrder from inside the module (not a consumer)
import { seedCommit, seedSymbol, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';

export const SERVICE_FILE = 'src/orders/orderService.ts';
export const TYPES_FILE = 'src/orders/types.ts';
export const INTERNAL_FILE = 'src/orders/internal.ts';
export const WEB_FILE = 'src/web/routes.ts';
export const JOBS_FILE = 'src/jobs/nightly.ts';
export const JOBS_FILE_2 = 'src/jobs/cleanup.ts';
export const GENERATED_FILE = 'src/orders/schema.generated.ts';

export const LONG_PARAMS =
  'customerId: string, items: ReadonlyArray<OrderLineInput>, options: { reason: string; notifyCustomer: boolean; refundShipping: boolean }';

const SERVICE_SRC = [
  "import { Order } from './types';", // 1
  '', // 2
  'export const MAX_ITEMS: number = 50;', // 3
  '', // 4
  '/** Creates an order. */', // 5
  'export async function createOrder(input: OrderInput, opts?: CreateOptions): Promise<Order> {', // 6
  '  return helper(input);', // 7
  '}', // 8
  '', // 9
  'export function cancelOrder(', // 10
  `  ${LONG_PARAMS}`, // 11
  '): Promise<CancellationResult> {', // 12
  '  return null;', // 13
  '}', // 14
  '', // 15
  'function helper(input) {', // 16
  '  return input;', // 17
  '}', // 18
  '', // 19
  'export class OrderService {', // 20
  '  create(input: OrderInput): Order {', // 21
  '    return createOrder(input);', // 22
  '  }', // 23
  '}', // 24
];

const TYPES_SRC = ['export interface Order {', '  id: string;', '}'];
const INTERNAL_SRC = ["import { createOrder } from './orderService';", 'export const go = () => createOrder({});'];
const WEB_SRC = ["import { createOrder, OrderService } from '../orders/orderService';", "import express from 'express';"];
const JOBS_SRC = ["import { createOrder } from '../orders/orderService';", "import * as types from '../orders/types';"];
const JOBS_2_SRC = ["import { createOrder } from '../orders/orderService';"];

const text = (lines) => `${lines.join('\n')}\n`;

/**
 * Seeds the fixture into `db`. `shuffle` inserts decoys first and rows in
 * another order, so row ids differ while the repo is the same.
 * @returns {Record<string, number>} symbol ids by name
 */
export function seedModuleApi(db, { commitSha = COMMIT_A, transform = 'done', shuffle = false } = {}) {
  const files = [
    { path: SERVICE_FILE, content: text(SERVICE_SRC) },
    { path: TYPES_FILE, content: text(TYPES_SRC) },
    { path: INTERNAL_FILE, content: text(INTERNAL_SRC) },
    { path: WEB_FILE, content: text(WEB_SRC) },
    { path: JOBS_FILE, content: text(JOBS_SRC) },
    { path: JOBS_FILE_2, content: text(JOBS_2_SRC) },
    { path: GENERATED_FILE, content: text(['export const SCHEMA = 1;']) },
  ];
  seedCommit(db, { commitSha, files, stages: { transform: { status: transform } } });
  const blob = (path) => fakeBlobSha(`${commitSha}:${path}`);

  if (shuffle) {
    for (let i = 0; i < 5; i++) seedSymbol(db, { blobSha: blob(WEB_FILE), kind: 'variable', name: `decoy${i}`, startLine: 100 + i });
  }

  const ids = {};
  const sym = (path, s) => {
    ids[s.name] = seedSymbol(db, { blobSha: blob(path), ...s, parentId: s.parent ? ids[s.parent] : null });
    if (s.typeText) db.prepare('UPDATE raw_symbol SET type_text = ? WHERE id = ?').run(s.typeText, ids[s.name]);
  };
  const declare = [
    () => sym(SERVICE_FILE, { kind: 'variable', name: 'MAX_ITEMS', startLine: 3, isExported: true, typeText: 'number' }),
    () => sym(SERVICE_FILE, { kind: 'function', name: 'createOrder', startLine: 6, endLine: 8, isExported: true, typeText: 'Promise<Order>', fn: { params: 2 } }),
    () => sym(SERVICE_FILE, { kind: 'function', name: 'cancelOrder', startLine: 10, endLine: 14, isExported: true, typeText: 'Promise<CancellationResult>', fn: { params: 3 } }),
    () => sym(SERVICE_FILE, { kind: 'function', name: 'helper', startLine: 16, endLine: 18, fn: { params: 1 } }),
    () => sym(SERVICE_FILE, { kind: 'class', name: 'OrderService', startLine: 20, endLine: 24, isExported: true }),
    () => sym(SERVICE_FILE, { kind: 'method', name: 'create', parent: 'OrderService', qualifiedName: 'OrderService.create', startLine: 21, endLine: 23, typeText: 'Order', fn: { params: 1 } }),
    () => sym(TYPES_FILE, { kind: 'interface', name: 'Order', startLine: 1, endLine: 3, isExported: true }),
    () => sym(INTERNAL_FILE, { kind: 'function', name: 'go', startLine: 2, isExported: true, fn: { params: 0 } }),
    () => sym(GENERATED_FILE, { kind: 'variable', name: 'SCHEMA', startLine: 1, isExported: true }),
  ];
  for (const d of shuffle ? [...declare].reverse() : declare) d();

  const imp = db.prepare('INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, ?, ?, ?)');
  const imports = [
    [SERVICE_FILE, './types', 'static', ['Order'], 1],
    [INTERNAL_FILE, './orderService', 'static', ['createOrder'], 1],
    [WEB_FILE, '../orders/orderService', 'static', ['createOrder', 'OrderService'], 1],
    [WEB_FILE, 'express', 'static', ['default'], 2],
    [JOBS_FILE, '../orders/orderService', 'static', ['createOrder'], 1],
    [JOBS_FILE, '../orders/types', 'static', null, 2],
    [JOBS_FILE_2, '../orders/orderService', 'static', ['createOrder'], 1],
  ];
  for (const [path, spec, kind, names, line] of shuffle ? [...imports].reverse() : imports) {
    imp.run(blob(path), spec, kind, names === null ? null : JSON.stringify(names), line);
  }

  const edge = db.prepare('INSERT INTO metric_import_edge (commit_sha, from_path, to_path, import_count) VALUES (?, ?, ?, ?)');
  const edges = [
    [SERVICE_FILE, TYPES_FILE, 1],
    [INTERNAL_FILE, SERVICE_FILE, 1],
    [WEB_FILE, SERVICE_FILE, 1],
    [JOBS_FILE, SERVICE_FILE, 1],
    [JOBS_FILE, TYPES_FILE, 1],
    [JOBS_FILE_2, SERVICE_FILE, 1],
  ];
  for (const [from, to, n] of shuffle ? [...edges].reverse() : edges) edge.run(commitSha, from, to, n);
  return ids;
}

export const ORDERS_SCOPE = Object.freeze({ kind: 'module', path: 'src/orders' });
