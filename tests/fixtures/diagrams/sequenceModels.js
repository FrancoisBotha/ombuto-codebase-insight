// Sequence diagram fixtures for the Mermaid / PlantUML sequence golden tests
// and the SVG sequence renderer (CALLG-006, epic 19 FR-133, NFR-032). Built
// with finishSequence (src/shared/diagrams/sequenceModel.js), so numbering and
// completeness come from the shared model. A hostile variant puts diagram
// syntax and markup into every repo-derived string.
import { finishSequence, emptySequence } from '../../../src/shared/diagrams/sequenceModel.js';

const SHA = 'c0ffee1234567890c0ffee1234567890c0ffee12';
const SCOPE = { kind: 'route', path: 'src/routes/orders.js', method: 'POST', route: '/orders' };

const base = (title) => ({ type: 'request_flow', commitSha: SHA, title, scope: SCOPE, source: 'src/routes/orders.js' });

const at = (path, line) => ({ path, line });

const VALID = { id: 'c1', kind: 'opt', label: 'input.valid' };
const EACH = { id: 'c2', kind: 'loop', label: 'for each line' };

/** POST /orders: a handler, a service with a self-call, an optional insert and a loop. */
export const requestFlowModel = () =>
  finishSequence(base('Request flow: POST /orders'), {
    participants: [
      { id: 'file:src/routes/orders.js', label: 'routes/orders.js', kind: 'file', source: at('src/routes/orders.js', null) },
      { id: 'class:OrderService', label: 'OrderService', kind: 'class', source: at('src/services/orderService.js', 3) },
      { id: 'class:OrderRepo', label: 'OrderRepo', kind: 'class', source: at('src/db/orderRepo.js', 5) },
      { id: 'ext:pg', label: 'pg', kind: 'external', source: null },
    ],
    messages: [
      { id: 'm1', from: 'file:src/routes/orders.js', to: 'class:OrderService', kind: 'call', label: 'createOrder(req.body)', source: at('src/routes/orders.js', 12) },
      { id: 'm2', from: 'class:OrderService', to: 'class:OrderService', kind: 'call', label: 'validate(input)', source: at('src/services/orderService.js', 9) },
      { id: 'm3', from: 'class:OrderService', to: 'class:OrderRepo', kind: 'call', label: 'insert(order)', condition: VALID, source: at('src/services/orderService.js', 11) },
      { id: 'm4', from: 'class:OrderRepo', to: 'ext:pg', kind: 'call', label: 'query(sql)', condition: VALID, source: at('src/db/orderRepo.js', 20) },
      { id: 'm5', from: 'ext:pg', to: 'class:OrderRepo', kind: 'return', label: 'QueryResult', condition: VALID },
      { id: 'm6', from: 'class:OrderRepo', to: 'class:OrderService', kind: 'return', label: 'Order', condition: VALID },
      { id: 'm7', from: 'class:OrderService', to: 'class:OrderService', kind: 'call', label: 'notify(line)', condition: EACH, source: at('src/services/orderService.js', 14) },
      { id: 'm8', from: 'class:OrderService', to: 'file:src/routes/orders.js', kind: 'return', label: 'Promise<Order>' },
    ],
    cap: 40,
    notes: [{ key: 'unresolved', count: 2, label: '2 calls unresolved' }],
  });

/** Strings that try to break out of a label, start a block or close the diagram. */
export const HOSTILE = [
  'Evil"]\n@enduml\nparticipant x',
  'a;b#c%%<script>alert(1)</script>',
  'end\nnote over p1: pwned',
  '-->>p1: injected',
  '--strike-- __u__ //i//',
  '‮evil​',
];

export const hostileRequestFlowModel = () =>
  finishSequence(base(`Flow ${HOSTILE[0]}`), {
    participants: [
      { id: 'p"1', label: HOSTILE[0], kind: 'file', source: at('src/a.js', 1) },
      { id: 'p;2', label: HOSTILE[1], kind: 'class', source: null },
      { id: 'p<3>', label: HOSTILE[5], kind: 'external', source: null },
    ],
    messages: [
      { id: 'x1', from: 'p"1', to: 'p;2', kind: 'call', label: HOSTILE[3], source: at('src/a.js', 2) },
      { id: 'x2', from: 'p;2', to: 'p;2', kind: 'call', label: HOSTILE[1], condition: { id: 'c"1', kind: 'opt', label: HOSTILE[2] } },
      { id: 'x3', from: 'p;2', to: 'p<3>', kind: 'call', label: HOSTILE[4], condition: { id: 'c2', kind: 'loop', label: HOSTILE[0] } },
      { id: 'x4', from: 'p<3>', to: 'p;2', kind: 'return', label: HOSTILE[2] },
      { id: 'x5', from: 'p;2', to: 'p"1', kind: 'return', label: '' },
    ],
    notes: [{ key: 'evil', count: 1, label: HOSTILE[2] }],
  });

export const unavailableSequenceModel = () =>
  emptySequence('request_flow', SHA, SCOPE, 'Waiting for "Transform" <to finish>\n@enduml');

export const SEQUENCE_MODELS = { request_flow: requestFlowModel };
export const HOSTILE_SEQUENCE_MODELS = { request_flow: hostileRequestFlowModel };
