// Test map models and a diagrams:list answer with the test map group
// (STAPI-005, epic 20 FR-139), for the renderer tests. Shapes follow
// src/main/diagrams/builders/testMap.js.
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND, TYPE_SCOPES } from '../../../src/shared/diagrams/diagramModel.js';
import { NOT_COVERAGE_NOTE } from '../../../src/shared/diagrams/testMapModel.js';

const COMMIT = 'c0ffee1234567890';
const completeness = (nodes, edges, notes) => ({
  shown: nodes.length, total: nodes.length, limit: 300, truncated: false, edgesShown: edges.length, edgesTotal: edges.length, notes,
});
const coverageNote = { key: 'not_coverage', count: 1, label: NOT_COVERAGE_NOTE };

const fileNode = (path, kind, status, hasTest) => ({
  id: `file:${path}`, label: path, kind, source: { path, line: null }, ref: { kind: 'file', path }, size: kind === 'source' ? 1_000_010 : 10,
  attrs: { status, hasTest, modulePath: 'src/orders', loc: 10, links: 0 },
});

/** The test map of src/orders: tested, untested and not-analysed sources, two tests. */
export function testMapModuleModel() {
  const nodes = [
    fileNode('src/orders/bundle.min.js', 'source', 'not_analysed', null),
    fileNode('src/orders/legacy.js', 'source', 'untested', 0),
    fileNode('src/orders/repo.js', 'source', 'tested', 1),
    fileNode('src/orders/service.js', 'source', 'tested', 1),
    fileNode('src/orders/orders.test.js', 'test', 'test', null),
    fileNode('tests/orders/service.test.js', 'test', 'test', null),
  ];
  const edge = (t, s, byName, byImport, label) => ({
    id: `tests:file:${t}->file:${s}`, from: `file:${t}`, to: `file:${s}`, kind: 'tests', label, fromRow: null, toRow: null, weight: null,
    source: { path: t, line: null }, attrs: { byName, byImport },
  });
  const edges = [
    edge('tests/orders/service.test.js', 'src/orders/repo.js', false, true, 'imports'),
    edge('tests/orders/service.test.js', 'src/orders/service.js', true, true, 'by name, imports'),
  ];
  return {
    type: 'test_map', kind: 'graph', commitSha: COMMIT, title: 'Test map of src/orders', scope: { kind: 'module', path: 'src/orders' }, source: 'src/orders',
    available: true, reason: null, boxes: [], nodes, edges, commits: [],
    completeness: completeness(nodes, edges, [
      { key: 'tested_share', count: 3, label: '2 of 3 source files have a test (67%)' },
      { key: 'not_analysed', count: 1, label: '1 not analysed (generated or vendored)' },
      coverageNote,
    ]),
  };
}

const moduleNode = (path, status, tested, analysable, notAnalysed = 0) => ({
  id: `module:${path}`, label: path, kind: 'module', source: null, ref: { kind: 'module', path }, size: analysable + notAnalysed,
  attrs: { status, tested, untested: analysable - tested, notAnalysed, analysable, share: analysable ? tested / analysable : null, testFiles: 0 },
});

/** The repo view: one node per module with its tested share. */
export function testMapRepoModel() {
  const nodes = [
    moduleNode('lib/vendor', 'not_analysed', 0, 0, 1),
    moduleNode('src/auth', 'tested', 1, 1),
    moduleNode('src/billing', 'partial', 1, 2),
    moduleNode('src/orders', 'partial', 2, 3, 1),
    moduleNode('src/util', 'untested', 0, 1),
  ];
  return {
    type: 'test_map', kind: 'graph', commitSha: COMMIT, title: 'Test map', scope: { kind: 'repo', path: null }, source: 'Repository',
    available: true, reason: null, boxes: [], nodes, edges: [], commits: [],
    completeness: completeness(nodes, [], [{ key: 'tested_share', count: 7, label: '4 of 7 source files have a test (57%)' }, coverageNote]),
  };
}

const group = (type) => ({
  type, label: DIAGRAM_LABELS[type], kind: DIAGRAM_KIND[type], stage: 'transform', scopes: [...TYPE_SCOPES[type]], available: true, reason: null, diagrams: [],
});

/** diagrams:list with no Epic 17 cards and the test map group (repo card and the src/orders card). */
export function testMapList({ available = true, reason = 'Waiting for Transform structure & history' } = {}) {
  return {
    commitSha: 'c0ffee12',
    groups: DIAGRAM_TYPES.map((t) => group(t)),
    callGroups: [],
    routes: [],
    testGroups: [
      {
        type: 'test_map', label: 'Test map', kind: 'graph', stage: 'transform', scopes: ['repo', 'module', 'folder'], available, reason: available ? null : reason,
        diagrams: available
          ? [
            { type: 'test_map', scope: { kind: 'repo', path: null }, title: 'Test map', source: 'Repository', counts: { modules: 5, tested: 4, analysable: 7 } },
            { type: 'test_map', scope: { kind: 'module', path: 'src/orders' }, title: 'Test map of src/orders', source: 'src/orders', counts: { tested: 2, analysable: 3 } },
          ]
          : [],
      },
    ],
  };
}
