// Module API diagram models (STAPI-006, FR-141) for the generator golden tests
// and the Diagrams view tests: the shape src/main/diagrams/builders/moduleApi.js
// returns from diagrams:get, written out by hand.
import { DIAGRAM_LABELS } from '../../../src/shared/diagrams/diagramModel.js';
import { shortSignature, signatureTail } from '../../../src/shared/diagrams/moduleApiModel.js';

export const API_FILE = 'src/orders/orderService.ts';
export const LONG_PARAMS =
  'customerId: string, items: ReadonlyArray<OrderLineInput>, options: { reason: string; notifyCustomer: boolean; refundShipping: boolean }';

function apiRow(path, s) {
  const sym = { name: s.name, kind: s.kind, params: s.params ?? null, returnType: s.returnType ?? null };
  const short = shortSignature(sym);
  return {
    id: `sym:${path}#${s.name}@${s.line}`,
    label: s.name,
    kind: s.kind,
    type: signatureTail(sym, short) || null,
    visibility: 'public',
    flags: [],
    source: { path, line: s.line },
    signature: short.full,
    shortSignature: short.text,
    truncated: short.truncated,
    params: sym.params,
    returnType: sym.returnType,
    consumers: s.consumers ?? [],
  };
}

const usesRow = (box, name, path) => ({
  id: `${box}.uses:${name}`,
  label: name,
  kind: 'uses',
  type: null,
  visibility: null,
  flags: [],
  source: { path, line: null },
});

/** A module API model for src/orders: functions, a class, a constant, an interface; two consumers. */
export function moduleApiModel({ name = (n) => n, module = 'src/orders' } = {}) {
  const rows = [
    apiRow(API_FILE, { name: name('MAX_ITEMS'), kind: 'variable', line: 3, returnType: 'number' }),
    apiRow(API_FILE, { name: name('createOrder'), kind: 'function', line: 6, params: 'input: OrderInput, opts?: CreateOptions', returnType: 'Promise<Order>', consumers: ['src/jobs', 'src/web'] }),
    apiRow(API_FILE, { name: name('cancelOrder'), kind: 'function', line: 10, params: LONG_PARAMS, returnType: 'Promise<CancellationResult>' }),
    apiRow(API_FILE, { name: name('OrderService'), kind: 'class', line: 20, consumers: ['src/web'] }),
    apiRow('src/orders/types.ts', { name: name('Order'), kind: 'interface', line: 1, consumers: ['src/jobs'] }),
  ];
  const api = `api:${module}`;
  return {
    type: 'module_api',
    kind: 'box',
    commitSha: 'a'.repeat(40),
    title: `Public API of ${module}`,
    scope: { kind: 'module', path: module },
    source: module,
    available: true,
    reason: null,
    boxes: [
      { id: api, label: name(module), kind: 'module', stereotype: 'module API', source: null, size: Number.MAX_SAFE_INTEGER, rows },
      {
        id: 'consumer:src/jobs',
        label: name('src/jobs'),
        kind: 'module',
        stereotype: 'consumer',
        source: null,
        size: 2,
        rows: [usesRow('consumer:src/jobs', name('createOrder'), 'src/jobs/cleanup.ts'), usesRow('consumer:src/jobs', name('Order'), 'src/jobs/nightly.ts')],
      },
      {
        id: 'consumer:src/web',
        label: name('src/web'),
        kind: 'module',
        stereotype: 'consumer',
        source: null,
        size: 2,
        rows: [usesRow('consumer:src/web', name('createOrder'), 'src/web/routes.ts'), usesRow('consumer:src/web', name('OrderService'), 'src/web/routes.ts')],
      },
    ],
    nodes: [],
    edges: [
      { id: `imports:consumer:src/jobs->${api}`, from: 'consumer:src/jobs', to: api, kind: 'imports', label: null, fromRow: null, toRow: null, weight: 3, source: null, attrs: { files: 2 } },
      { id: `imports:consumer:src/web->${api}`, from: 'consumer:src/web', to: api, kind: 'imports', label: null, fromRow: null, toRow: null, weight: 1, source: null, attrs: { files: 1 } },
    ],
    commits: [],
    completeness: {
      shown: 3,
      total: 3,
      limit: 150,
      truncated: false,
      edgesShown: 2,
      edgesTotal: 2,
      notes: [{ key: 'unused_exports', count: 2, label: '2 exported symbols not imported by another module' }],
    },
  };
}

/** diagrams:list with the Epic 17 groups empty and one module API card. */
export function moduleApiList() {
  return {
    commitSha: 'a'.repeat(40),
    groups: [],
    callGroups: [],
    routes: [],
    apiGroups: [
      {
        type: 'module_api',
        label: DIAGRAM_LABELS.module_api,
        kind: 'box',
        stage: 'transform',
        scopes: ['module'],
        available: true,
        reason: null,
        diagrams: [{ type: 'module_api', scope: { kind: 'module', path: 'src/orders' }, title: 'Public API of src/orders', source: 'src/orders', counts: { symbols: 5, consumers: 2 } }],
      },
    ],
  };
}
