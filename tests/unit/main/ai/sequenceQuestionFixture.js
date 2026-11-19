// Fixtures for the sequence and question skeleton builders (AIDIAG-004): a
// small orders → invoices repo seeded into insight.db with symbols, resolved
// imports, a type edge and code-chunk vectors, plus a stub Epic 19 call graph
// (the call graph is not in insight.db yet, so it is injected).
import { seedCommit, seedSymbol, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';
import { encodeVector } from '../../../../src/shared/vectorBlob.js';

export const MODEL = 'test-embed-3d';

const ROUTES_JS = [
  "import { createInvoice } from '../billing/invoice.js';", // 1
  "import { Order } from './order.js';", // 2
  '', // 3
  'export function postOrder(req) {', // 4
  '  const order = new Order(req.body);', // 5
  '  return createInvoice(order);', // 6
  '}', // 7
  '',
].join('\n');

const ORDER_JS = [
  'export class Order {', // 1
  '  constructor(body) {', // 2
  '    this.items = body.items;', // 3
  '  }', // 4
  '}', // 5
  '',
].join('\n');

const INVOICE_JS = [
  "import { Order } from '../orders/order.js';", // 1
  '', // 2
  'export class Invoice {', // 3
  '  order;', // 4
  '}', // 5
  '', // 6
  'export function createInvoice(order) {', // 7
  '  const invoice = new Invoice(order);', // 8
  '  return audit(invoice);', // 9
  '}', // 10
  '', // 11
  'function audit(x) {', // 12
  '  return x;', // 13
  '}', // 14
  '',
].join('\n');

const README = ['# Shop', 'Unrelated words only.', ''].join('\n');

export const FILES = [
  { path: 'src/orders/routes.js', content: ROUTES_JS },
  { path: 'src/orders/order.js', content: ORDER_JS },
  { path: 'src/billing/invoice.js', content: INVOICE_JS },
  { path: 'README.md', content: README },
];

export const sha = (path) => fakeBlobSha(`${COMMIT_A}:${path}`);

/** Seeds the repo; returns raw_symbol ids by qualified name. */
export function seedShop(db) {
  seedCommit(db, { commitSha: COMMIT_A, files: FILES });
  const ids = {};
  const sym = (path, s) => (ids[s.qualifiedName ?? s.name] = seedSymbol(db, { blobSha: sha(path), isExported: true, ...s }));
  sym('src/orders/routes.js', { kind: 'function', name: 'postOrder', startLine: 4, endLine: 7 });
  sym('src/orders/order.js', { kind: 'class', name: 'Order', startLine: 1, endLine: 5 });
  sym('src/orders/order.js', { kind: 'method', name: 'constructor', qualifiedName: 'Order.constructor', parentId: ids.Order, startLine: 2, endLine: 4 });
  sym('src/billing/invoice.js', { kind: 'class', name: 'Invoice', startLine: 3, endLine: 5 });
  sym('src/billing/invoice.js', { kind: 'field', name: 'order', qualifiedName: 'Invoice.order', parentId: ids.Invoice, startLine: 4, endLine: 4 });
  sym('src/billing/invoice.js', { kind: 'function', name: 'createInvoice', startLine: 7, endLine: 10 });
  sym('src/billing/invoice.js', { kind: 'function', name: 'audit', isExported: false, startLine: 12, endLine: 14 });

  const imp = db.prepare('INSERT INTO raw_import (blob_sha, specifier, kind, imported_names, line) VALUES (?, ?, ?, ?, ?)');
  imp.run(sha('src/orders/routes.js'), '../billing/invoice.js', 'static', JSON.stringify(['createInvoice']), 1);
  imp.run(sha('src/orders/routes.js'), './order.js', 'static', JSON.stringify(['Order']), 2);
  imp.run(sha('src/billing/invoice.js'), '../orders/order.js', 'static', JSON.stringify(['Order']), 1);

  const edge = db.prepare('INSERT INTO metric_import_edge (commit_sha, from_path, to_path, import_count) VALUES (?, ?, ?, 1)');
  edge.run(COMMIT_A, 'src/orders/routes.js', 'src/billing/invoice.js');
  edge.run(COMMIT_A, 'src/orders/routes.js', 'src/orders/order.js');
  edge.run(COMMIT_A, 'src/billing/invoice.js', 'src/orders/order.js');

  db.prepare(
    `INSERT INTO metric_type_edge (commit_sha, from_symbol_id, to_symbol_id, kind, ref_count, from_path, to_path, line)
     VALUES (?, ?, ?, 'association', 1, 'src/billing/invoice.js', 'src/orders/order.js', 4)`,
  ).run(COMMIT_A, ids.Invoice, ids.Order);
  return ids;
}

/** Code-chunk vectors: invoice.js leans to [1,0,0], order.js to [0,1,0]. */
export function seedVectors(db) {
  const insert = db.prepare(
    `INSERT INTO raw_code_chunk (blob_sha, path, start_line, end_line, symbol_name, chunk_kind, model_id, dimensions, vector)
     VALUES (?, ?, ?, ?, ?, 'function', ?, 3, ?)`,
  );
  insert.run(sha('src/billing/invoice.js'), 'src/billing/invoice.js', 7, 10, 'createInvoice', MODEL, encodeVector([1, 0, 0]));
  insert.run(sha('src/orders/order.js'), 'src/orders/order.js', 1, 5, 'Order', MODEL, encodeVector([0, 1, 0]));
}

/**
 * The request flow of POST /orders as Epic 19 would trace it: participants are
 * files, messages are resolved calls in source order.
 */
export const POST_ORDERS_PATH = Object.freeze({
  target: { kind: 'route', label: 'POST /orders' },
  participants: [
    { id: 'file:src/orders/routes.js', label: 'routes.js', kind: 'file', path: 'src/orders/routes.js', startLine: 4, endLine: 7 },
    { id: 'file:src/orders/order.js', label: 'Order', kind: 'class', path: 'src/orders/order.js', startLine: 1, endLine: 5 },
    { id: 'file:src/billing/invoice.js', label: 'invoice.js', kind: 'file', path: 'src/billing/invoice.js', startLine: 7, endLine: 14 },
  ],
  messages: [
    { from: 'file:src/orders/routes.js', to: 'file:src/orders/order.js', label: 'new Order', path: 'src/orders/routes.js', line: 5, returnType: 'Order' },
    { from: 'file:src/orders/routes.js', to: 'file:src/billing/invoice.js', label: 'createInvoice', path: 'src/orders/routes.js', line: 6 },
    { from: 'file:src/billing/invoice.js', to: 'file:src/billing/invoice.js', label: 'audit', path: 'src/billing/invoice.js', line: 9, conditional: true },
  ],
});

/** A stub Epic 19 call graph: a call path for POST /orders, and call edges by symbol id. */
export function stubCallGraph({ ids = {}, paths = { 'route:POST /orders': POST_ORDERS_PATH } } = {}) {
  const requests = [];
  return {
    requests,
    callPath({ target }) {
      requests.push(target);
      return paths[target.ref] ? structuredClone(paths[target.ref]) : null;
    },
    callEdges({ symbolIds }) {
      const all = [
        { fromSymbolId: ids.postOrder, toSymbolId: ids.createInvoice, path: 'src/orders/routes.js', line: 6 },
        { fromSymbolId: ids.createInvoice, toSymbolId: ids.audit, path: 'src/billing/invoice.js', line: 9 },
      ];
      const want = new Set(symbolIds);
      return all.filter((e) => want.has(e.fromSymbolId) && want.has(e.toSymbolId));
    },
  };
}
