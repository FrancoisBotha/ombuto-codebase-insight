// Test helper (not a test): a stored code map row as CODEMAP_LATEST returns it
// (validated map plus computed object, validation report), and the analysed
// tree, for the CMAP-005 tab tests. Model text carries markup that must stay
// escaped text.
export const SHA = 'a'.repeat(40);

export const TREE = {
  commitSha: SHA,
  children: [
    { type: 'dir', name: 'src', path: 'src', children: [
      { type: 'file', name: 'index.js', path: 'src/index.js' },
      { type: 'file', name: 'routes.js', path: 'src/routes.js' },
      { type: 'file', name: 'users.js', path: 'src/users.js' },
      { type: 'file', name: 'users.test.js', path: 'src/users.test.js' },
      { type: 'dir', name: 'db', path: 'src/db', children: [{ type: 'file', name: 'query.js', path: 'src/db/query.js' }] },
    ] },
  ],
};

export const HOSTILE = '<img src=x onerror=alert(1)>';

export function mapRow(over = {}) {
  return {
    id: 7,
    commitSha: SHA,
    mode: 'update',
    provider: 'cli:claude',
    model: 'claude-opus-5-5',
    createdAt: 1_700_000_000,
    durationMs: 754_000,
    worktreeDirty: true,
    status: 'ok',
    html: '<div id="app"></div><script>draw(window.CODEMAP)</script>',
    droppedCount: 3,
    rawOutput: null,
    map: {
      generated_at: '2026-11-22',
      generated_from_commit: SHA,
      scope: ['src'],
      overview: {
        what_it_does: `Serves users over HTTP ${HOSTILE}`,
        start_here: [{ path: 'src/routes.js', why: 'Every request starts here.' }, { path: 'src/db', why: 'The data layer.' }],
      },
      nodes: [
        { id: 'routes', path: 'src/routes.js', type: 'service', role: 'HTTP routes', summary: `Maps URLs to handlers ${HOSTILE}`, entrypoints: ['src/routes.js:listUsers'], tests: ['src/users.test.js'], constraints: [], evidence: [{ path: 'src/routes.js', symbol: 'listUsers' }, { path: 'src/routes.js', symbol: 'inventedThing' }] },
        { id: 'users', path: 'src/users.js', type: 'library', role: 'User service', summary: 'Loads users.', entrypoints: [], tests: [], constraints: [], evidence: [{ path: 'src/users.js', symbol: 'getUsers' }] },
        { id: 'db', path: 'src/db', type: 'store', role: 'Database access', summary: 'Runs queries.', entrypoints: [], tests: [], constraints: [], evidence: [] },
      ],
      edges: [{ from: 'routes', to: 'users', type: 'calls', evidence: [{ path: 'src/routes.js', symbol: 'listUsers' }] }],
      flows: [
        {
          id: 'list-users',
          name: `List users ${HOSTILE}`,
          entry_point: 'http_route:src/routes.js#listUsers GET /users',
          trigger: 'GET /users',
          narrative: 'A request comes in and the service reads the users.',
          steps: [
            { node: 'routes', does: 'Routes the request' },
            { node: 'users', does: 'Loads the users' },
            { node: 'db', does: 'Queries the table' },
          ],
          outcome: 'A JSON list of users.',
        },
        {
          id: 'nightly',
          name: 'Nightly cleanup',
          entry_point: 'job:src/invented.js#<module>',
          trigger: 'A cron job',
          narrative: 'Cleans up.',
          steps: [{ node: 'db', does: 'Deletes old rows' }],
          outcome: 'Fewer rows.',
        },
      ],
      computed: {
        label: 'Computed by Insight from static analysis of the analysed commit, not by the model.',
        commitSha: SHA,
        nodes: {
          routes: { evidence: [{ path: 'src/routes.js', symbol: 'listUsers', verified: true }, { path: 'src/routes.js', symbol: 'inventedThing', verified: false }], files: 1, reach: 4, reachWeak: 5, entryPoints: [], chokepoints: 2, chokepointFiles: 1, tested: 1, testable: 1, testedShare: 1 },
          users: { evidence: [{ path: 'src/users.js', symbol: 'getUsers', verified: true }], files: 1, reach: 3, reachWeak: 3, entryPoints: [], chokepoints: 0, chokepointFiles: 0, tested: 1, testable: 2, testedShare: 0.5 },
          db: { evidence: [], files: 1, reach: 0, reachWeak: 1, entryPoints: [], chokepoints: 0, chokepointFiles: 0, tested: 0, testable: 0, testedShare: null },
        },
        edges: [{ from: 'routes', to: 'users', type: 'calls', evidence: 'verified', evidenceItems: [], graph: 'graph-verified' }],
        flows: {
          'list-users': {
            anchor: 'anchored',
            entryPoint: { entryId: 'http_route:src/routes.js#listUsers GET /users', kind: 'http_route', label: 'GET /users', path: 'src/routes.js', line: 12 },
            entryMove: 'strong',
            steps: ['weak', 'unverified'],
          },
          nightly: { anchor: 'unanchored', entryPoint: null, entryMove: null, steps: [] },
        },
      },
    },
    validation: {
      status: 'ok',
      commitSha: SHA,
      excluded: ['.ombutocode/'],
      dropped: {
        nodes: [{ id: 'ghost', path: 'src/ghost.js', reason: 'the path "src/ghost.js" is not in the analysed commit' }],
        edges: [{ index: 1, from: 'routes', to: 'ghost', type: 'calls', reason: 'references a missing node: "ghost"' }],
        steps: [{ flow: 'list-users', index: 3, node: 'ghost', reason: 'references a missing node "ghost"' }],
        flows: [],
        startHere: [{ path: 'nowhere.md', reason: 'the path is not in the analysed commit (or excluded)' }],
      },
      unverified: [{ node: 'routes', path: 'src/routes.js', symbol: 'inventedThing', reason: 'symbol not found in raw_symbol or the file content' }],
      unknownEdges: [{ edge: 0, from: 'users', to: 'db', type: 'reads', reason: 'no verified evidence: the model gave none' }],
      graph: {
        weak: [{ edge: 2, from: 'users', to: 'db', type: 'calls', reason: 'only name-only (unresolved) calls support it' }],
        notInGraph: [{ edge: 3, from: 'db', to: 'routes', type: 'imports', reason: 'metric_import_edge has no import between the two nodes' }],
      },
      unanchoredFlows: [{ flow: 'nightly', entryPoint: 'job:src/invented.js#<module>', reason: 'the entry point is not one of the computed entry points' }],
      stepMoves: [
        { flow: 'list-users', index: 1, from: 'routes', to: 'users', status: 'weak', reason: 'only a path through name-only calls' },
        { flow: 'list-users', index: 2, from: 'users', to: 'db', status: 'unverified', reason: 'no call path in the static graph' },
      ],
      coverage: { top: 10, considered: 3, uncovered: [{ entryId: 'cli_command:src/index.js#main', kind: 'cli_command', label: 'insight serve', path: 'src/index.js', line: 3, reachFiles: 9, reason: 'no flow starts from this high-reach entry point' }] },
      droppedCount: 3,
      html: { stored: true, bytes: 60 },
      update: { stale: { changed: ['src'], added: [], removed: [] }, affectedFlows: [{ id: 'list-users', name: 'List users', entryPoint: 'http_route:src/routes.js#listUsers GET /users', files: ['src/users.js'] }] },
    },
    ...over,
  };
}
