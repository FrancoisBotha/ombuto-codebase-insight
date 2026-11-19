// A diagrams:getAi result for kind 'c4' (epic 18 AIDIAG-005 shape), used by the
// Architecture C4 · Containers tests (AIDIAG-007).
export const C4_SKELETON = {
  kind: 'c4',
  scopeRef: '',
  title: 'C4 context and containers',
  elements: [
    { id: 'external:stripe', kind: 'external', label: 'Stripe', detail: 'npm stripe', path: 'package.json', startLine: 12, endLine: 12 },
    { id: 'infra:docker-compose.yml#1', kind: 'infra', label: 'db', detail: 'service, image postgres:15', path: 'docker-compose.yml', startLine: 4, endLine: 4 },
    { id: 'module:src/api', kind: 'module', label: 'src/api', path: 'src/api/index.js', startLine: 1, endLine: 1 },
    { id: 'module:src/billing', kind: 'module', label: 'src/billing', path: 'src/billing/index.js', startLine: 1, endLine: 1 },
    { id: 'module:src/worker', kind: 'module', label: 'src/worker', path: 'src/worker/index.js', startLine: 1, endLine: 1 },
  ],
  edges: [],
};

export function c4Result(over = {}) {
  return {
    id: 7,
    kind: 'c4',
    scopeRef: '',
    question: null,
    commitSha: 'abcdef1234567890',
    provider: 'embedded',
    model: 'qwen2.5-coder-3b',
    createdAt: Date.UTC(2026, 10, 19, 10, 0, 0) / 1000,
    diagram: {
      title: 'Harbor containers',
      containers: [
        { id: 'api', name: 'API', technology: 'Node.js', description: 'REST API for orders', members: ['module:src/api', 'module:src/billing'] },
        { id: 'worker', name: 'Job Worker', technology: 'Node.js', description: 'Runs background jobs', members: ['module:src/worker'] },
        { id: 'db', name: 'Orders DB', technology: 'PostgreSQL', description: 'Orders and users', members: ['infra:docker-compose.yml#1'] },
      ],
      externals: [{ id: 'external:stripe', name: 'Stripe', description: 'Payments' }],
      relationships: [
        { from: 'api', to: 'db', label: 'Reads / writes' },
        { from: 'module:src/billing', to: 'external:stripe', label: 'Charges' },
        { from: 'worker', to: 'db', label: 'Writes' },
      ],
    },
    dropped: 0,
    citations: [],
    skeletonSha256: 'sha',
    skeleton: C4_SKELETON,
    guard: { guarded: false, guardLogId: null, action: null, findingCount: 0 },
    outOfDate: false,
    ...over,
  };
}

/** The full diagrams:getAi answer around a result (null = nothing stored yet). */
export function getAiAnswer(result = c4Result(), over = {}) {
  return { ok: true, kind: 'c4', scopeRef: '', available: true, code: null, reason: null, result, ...over };
}
