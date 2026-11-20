// Test helper (not a test) for the call graph and request flow builders
// (CALLG-007): seeds an analysed commit with the rows Extract files and
// Transform leave for calls and routes (raw_symbol, raw_call, raw_route,
// metric_call_edge, metric_call_external, metric_call_count) over small
// source files whose content the request flow reads for conditions.
import { seedCommit, seedSymbol, fakeBlobSha, COMMIT_A } from '../queries/seedInsightDb.js';

export const ROUTES_FILE = 'src/routes/orders.js';
export const SERVICE_FILE = 'src/services/orderService.js';
export const REPO_FILE = 'src/db/orderRepo.js';
export const CHAIN_FILE = 'src/chain.js';
export const FAN_FILE = 'src/fan.js';
export const LEGACY_FILE = 'legacy/old.js';

export const FAN_CALLS = 50;

const ROUTES_SRC = [
  "import { OrderService } from '../services/orderService.js';",
  'const svc = new OrderService();',
  'export async function createOrder(req, res) {',
  '  const order = await svc.create(req.body);',
  '  if (order.notify) {',
  '    svc.notify(order);',
  '  }',
  '  res.json(order);',
  '}',
  '',
  "app.post('/orders', createOrder);",
  "app.get('/health', (req, res) => res.send('ok'));",
];

const SERVICE_SRC = [
  "import { OrderRepo } from '../db/orderRepo.js';",
  'export class OrderService {',
  '  create(input) {',
  '    this.validate(input);',
  '    this.validate(input);',
  '    const o = this.repo.insert(input);',
  '    return o;',
  '  }',
  '  validate(input) {',
  '    if (input.child) {',
  '      return this.validate(input.child);',
  '    }',
  '    return true;',
  '  }',
  '  notify(order) {',
  '    for (const l of order.lines) {',
  '      this.send(l);',
  '    }',
  '  }',
  '  send(l) {',
  '    return mailer.send(l);',
  '  }',
  '}',
];

const REPO_SRC = ["import pg from 'pg';", 'export class OrderRepo {', '  insert(o) {', "    return pg.query('insert', o);", '  }', '}'];

const CHAIN_SRC = ['function a() { b(); }', 'function b() { c(); }', 'function c() { d(); }', 'function d() { e(); }', 'function e() { return 1; }'];

function fanSrc() {
  const lines = ['function fan() {'];
  for (let i = 1; i <= FAN_CALLS; i++) lines.push(`  f${i}();`);
  lines.push('}');
  for (let i = 1; i <= FAN_CALLS; i++) lines.push(`function f${i}() {}`);
  return lines;
}

const text = (lines) => `${lines.join('\n')}\n`;

/**
 * Seeds the fixture into `db` for `commitSha`. `shuffle` inserts decoy
 * symbols first and the rows in another order, so row ids differ while the
 * repo is the same.
 *
 * @returns {Record<string, number>} symbol ids by key
 */
export function seedCallGraph(db, { commitSha = COMMIT_A, transform = 'done', shuffle = false } = {}) {
  const files = [
    { path: ROUTES_FILE, content: text(ROUTES_SRC) },
    { path: SERVICE_FILE, content: text(SERVICE_SRC) },
    { path: REPO_FILE, content: text(REPO_SRC) },
    { path: CHAIN_FILE, content: text(CHAIN_SRC) },
    { path: FAN_FILE, content: text(fanSrc()) },
    { path: LEGACY_FILE, content: text(["app.get('/old', oldHandler);"]) },
  ];
  seedCommit(db, { commitSha, files, stages: { transform: { status: transform } } });
  db.prepare('UPDATE pipeline_run SET exclusions = ? WHERE commit_sha = ?').run('["legacy/**"]', commitSha);
  const blob = (path) => fakeBlobSha(`${commitSha}:${path}`);

  if (shuffle) {
    for (let i = 0; i < 7; i++) seedSymbol(db, { blobSha: blob(FAN_FILE), kind: 'variable', name: `decoy${i}`, startLine: 200 + i });
  }

  const ids = {};
  const sym = (key, path, s) => {
    ids[key] = seedSymbol(db, { blobSha: blob(path), ...s, parentId: s.parent ? ids[s.parent] : null });
    if (s.typeText) db.prepare('UPDATE raw_symbol SET type_text = ? WHERE id = ?').run(s.typeText, ids[key]);
  };
  const fn = { params: 1 };

  const declare = () => {
    sym('createOrder', ROUTES_FILE, { kind: 'function', name: 'createOrder', startLine: 3, endLine: 9, typeText: 'Promise<void>', fn });
    sym('OrderService', SERVICE_FILE, { kind: 'class', name: 'OrderService', startLine: 2, endLine: 23 });
    sym('create', SERVICE_FILE, { kind: 'method', name: 'create', qualifiedName: 'OrderService.create', parent: 'OrderService', startLine: 3, endLine: 8, typeText: 'Order', fn });
    sym('validate', SERVICE_FILE, { kind: 'method', name: 'validate', qualifiedName: 'OrderService.validate', parent: 'OrderService', startLine: 9, endLine: 14, typeText: 'boolean', fn });
    sym('notify', SERVICE_FILE, { kind: 'method', name: 'notify', qualifiedName: 'OrderService.notify', parent: 'OrderService', startLine: 15, endLine: 19, fn });
    sym('send', SERVICE_FILE, { kind: 'method', name: 'send', qualifiedName: 'OrderService.send', parent: 'OrderService', startLine: 20, endLine: 22, fn });
    sym('OrderRepo', REPO_FILE, { kind: 'class', name: 'OrderRepo', startLine: 2, endLine: 6 });
    sym('insert', REPO_FILE, { kind: 'method', name: 'insert', qualifiedName: 'OrderRepo.insert', parent: 'OrderRepo', startLine: 3, endLine: 5, typeText: 'Promise<Order>', fn });
    for (const [i, n] of ['a', 'b', 'c', 'd', 'e'].entries()) sym(n, CHAIN_FILE, { kind: 'function', name: n, startLine: i + 1, endLine: i + 1, fn });
    sym('fan', FAN_FILE, { kind: 'function', name: 'fan', startLine: 1, endLine: FAN_CALLS + 2, fn });
    for (let i = 1; i <= FAN_CALLS; i++) sym(`f${i}`, FAN_FILE, { kind: 'function', name: `f${i}`, startLine: FAN_CALLS + 2 + i, endLine: FAN_CALLS + 2 + i, fn });
  };
  declare();

  const call = db.prepare('INSERT INTO raw_call (blob_sha, caller_symbol_id, callee_name, receiver_text, kind, line) VALUES (?, ?, ?, ?, ?, ?)');
  const calls = [
    [ROUTES_FILE, 'createOrder', 'create', 'svc', 'await', 4],
    [ROUTES_FILE, 'createOrder', 'notify', 'svc', 'method', 6],
    [ROUTES_FILE, 'createOrder', 'json', 'res', 'method', 8],
    [SERVICE_FILE, 'create', 'validate', 'this', 'method', 4],
    [SERVICE_FILE, 'create', 'validate', 'this', 'method', 5],
    [SERVICE_FILE, 'create', 'insert', 'this.repo', 'method', 6],
    [SERVICE_FILE, 'validate', 'validate', 'this', 'method', 11],
    [SERVICE_FILE, 'notify', 'send', 'this', 'method', 17],
    [SERVICE_FILE, 'send', 'send', 'mailer', 'method', 21],
    [REPO_FILE, 'insert', 'query', 'pg', 'method', 4],
    [CHAIN_FILE, 'a', 'b', null, 'call', 1],
    [CHAIN_FILE, 'b', 'c', null, 'call', 2],
    [CHAIN_FILE, 'c', 'd', null, 'call', 3],
    [CHAIN_FILE, 'd', 'e', null, 'call', 4],
  ];
  for (let i = 1; i <= FAN_CALLS; i++) calls.push([FAN_FILE, 'fan', `f${i}`, null, 'call', i + 1]);
  for (const [path, caller, callee, recv, kind, line] of shuffle ? [...calls].reverse() : calls) call.run(blob(path), ids[caller], callee, recv, kind, line);

  const edge = db.prepare(
    `INSERT INTO metric_call_edge (commit_sha, from_symbol_id, to_symbol_id, call_count, resolution, from_path, to_path, line)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const edges = [
    ['createOrder', 'create', 1, 'typed_receiver', ROUTES_FILE, SERVICE_FILE, 4],
    ['createOrder', 'notify', 1, 'typed_receiver', ROUTES_FILE, SERVICE_FILE, 6],
    ['create', 'validate', 2, 'exact', SERVICE_FILE, SERVICE_FILE, 4],
    ['create', 'insert', 1, 'typed_receiver', SERVICE_FILE, REPO_FILE, 6],
    ['validate', 'validate', 1, 'exact', SERVICE_FILE, SERVICE_FILE, 11],
    ['notify', 'send', 1, 'exact', SERVICE_FILE, SERVICE_FILE, 17],
    ['a', 'b', 1, 'exact', CHAIN_FILE, CHAIN_FILE, 1],
    ['b', 'c', 1, 'import', CHAIN_FILE, CHAIN_FILE, 2],
    ['c', 'd', 1, 'name_only', CHAIN_FILE, CHAIN_FILE, 3],
    ['d', 'e', 1, 'exact', CHAIN_FILE, CHAIN_FILE, 4],
  ];
  for (let i = 1; i <= FAN_CALLS; i++) edges.push(['fan', `f${i}`, 1, 'exact', FAN_FILE, FAN_FILE, i + 1]);
  for (const [from, to, n, res, fp, tp, line] of shuffle ? [...edges].reverse() : edges) edge.run(commitSha, ids[from], ids[to], n, res, fp, tp, line);

  const ext = db.prepare('INSERT INTO metric_call_external (commit_sha, from_symbol_id, package, call_count, from_path, line) VALUES (?, ?, ?, ?, ?, ?)');
  ext.run(commitSha, ids.send, 'mailer', 1, SERVICE_FILE, 21);
  ext.run(commitSha, ids.insert, 'pg', 1, REPO_FILE, 4);

  const count = db.prepare(
    `INSERT INTO metric_call_count (commit_sha, symbol_id, path, call_count, resolved_count, external_count, unresolved_count)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  // createOrder: 87 calls, 12 unresolved (the epic's example footer).
  count.run(commitSha, ids.createOrder, ROUTES_FILE, 87, 75, 0, 12);
  count.run(commitSha, ids.create, SERVICE_FILE, 3, 3, 0, 0);
  count.run(commitSha, ids.validate, SERVICE_FILE, 1, 1, 0, 0);
  count.run(commitSha, ids.notify, SERVICE_FILE, 4, 1, 0, 3);
  count.run(commitSha, ids.send, SERVICE_FILE, 1, 0, 1, 0);
  count.run(commitSha, ids.insert, REPO_FILE, 1, 0, 1, 0);

  const route = db.prepare(
    'INSERT INTO raw_route (blob_sha, framework, method, path, handler_symbol_id, handler_text, line) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  route.run(blob(ROUTES_FILE), 'express', 'POST', '/orders', ids.createOrder, 'createOrder', 11);
  route.run(blob(ROUTES_FILE), 'express', 'GET', '/health', null, "(req, res) => res.send('ok')", 12);
  route.run(blob(LEGACY_FILE), 'express', 'GET', '/old', null, 'oldHandler', 1);
  return ids;
}

export const ORDERS_ROUTE = Object.freeze({ kind: 'route', path: ROUTES_FILE, method: 'POST', route: '/orders' });
export const fnScope = (path, name) => ({ kind: 'function', path, name });
