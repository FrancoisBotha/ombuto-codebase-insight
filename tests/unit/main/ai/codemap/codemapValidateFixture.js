// Test helper (not a test): the CMAP-002 flow fixture plus symbols, call and
// import edges and metric_file rows, and a code map reply that mixes real and
// invented paths, symbols, node ids, entry points, edges and step moves
// (NFR-051), so validation's verdicts are known exactly.
//
// Call graph (metric_call_edge, file level):
//   src/index.js main  -> src/routes.js listUsers   exact
//   src/routes.js      -> src/users.js getUsers     exact
//   src/users.js       -> src/db.js query           import
//   src/db.js          -> src/fmt.js format         name_only
// Import graph: index -> routes, routes -> users, bin/cli.py -> lib/util.py.
import { seedSymbol } from '../../queries/seedInsightDb.js';
import { seedFlowFixture, FILES, HTTP, MAIN, CLI, API } from './codemapFixture.js';

export const BLOBS = Object.fromEntries([...FILES, '.ombutocode/plan.md', 'vendor/lib.js'].map((p) => [p, `blob-${p}`]));

/** Seeds the analysed commit with everything validation reads. */
export function seedValidationFixture(db, commitSha) {
  seedFlowFixture(db, { commitSha, blobs: BLOBS, extraFiles: ['.ombutocode/plan.md', 'vendor/lib.js'] });
  // A symbol that only the file content names (no raw_symbol row).
  db.prepare('UPDATE raw_blob_content SET content = ? WHERE blob_sha = ?').run(
    'const CACHE_TTL = 60;\nexport function format(x) { return String(x); }\n',
    BLOBS['src/fmt.js'],
  );
  const sym = (path, name, qualifiedName = name) => seedSymbol(db, { blobSha: BLOBS[path], kind: 'function', name, qualifiedName, isExported: true });
  const main = sym('src/index.js', 'main');
  const listUsers = sym('src/routes.js', 'listUsers');
  const getUsers = sym('src/users.js', 'getUsers', 'UserService.getUsers');
  const query = sym('src/db.js', 'query');
  const format = sym('src/fmt.js', 'format');
  const call = db.prepare(
    `INSERT INTO metric_call_edge (commit_sha, from_symbol_id, to_symbol_id, call_count, resolution, from_path, to_path, line)
     VALUES (?, ?, ?, 1, ?, ?, ?, 1)`,
  );
  call.run(commitSha, main, listUsers, 'exact', 'src/index.js', 'src/routes.js');
  call.run(commitSha, listUsers, getUsers, 'exact', 'src/routes.js', 'src/users.js');
  call.run(commitSha, getUsers, query, 'import', 'src/users.js', 'src/db.js');
  call.run(commitSha, query, format, 'name_only', 'src/db.js', 'src/fmt.js');
  const imp = db.prepare('INSERT INTO metric_import_edge (commit_sha, from_path, to_path, import_count) VALUES (?, ?, ?, 1)');
  imp.run(commitSha, 'src/index.js', 'src/routes.js');
  imp.run(commitSha, 'src/routes.js', 'src/users.js');
  imp.run(commitSha, 'bin/cli.py', 'lib/util.py');
  // [path, is_test, has_test]
  const files = [
    ['src/index.js', 0, null],
    ['src/routes.js', 0, 1],
    ['src/users.js', 0, 1],
    ['src/db.js', 0, 0],
    ['src/fmt.js', 0, 0],
    ['bin/cli.py', 0, 1],
    ['lib/util.py', 0, 0],
    ['src/users.test.js', 1, null],
  ];
  const mf = db.prepare(
    `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max, is_test, has_test)
     VALUES (?, ?, ?, NULL, 1, 1, 1, 1, ?, ?)`,
  );
  for (const [p, isTest, hasTest] of files) mf.run(commitSha, p, p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.', isTest, hasTest);
}

const node = (id, path, extra = {}) => ({
  id,
  path,
  type: 'module',
  role: `${id} role`,
  summary: `What ${id} does.`,
  entrypoints: [],
  tests: [],
  constraints: [],
  evidence: [],
  ...extra,
});

export const INVENTED_ENTRY = 'main:src/invented.js#<module>';

/** A map with real and invented parts (NFR-051). */
export function fixtureMap(commitSha) {
  return {
    generated_at: '2026-11-22T00:00:00Z',
    generated_from_commit: commitSha,
    scope: ['.'],
    overview: { what_it_does: 'Serves users.', start_here: [{ path: 'src/index.js', why: 'The main.' }] },
    nodes: [
      node('entry', 'src/index.js', { evidence: [{ path: 'src/index.js', symbol: 'main' }] }),
      node('routes', './src/routes.js'),
      node('users', 'src/users.js', {
        evidence: [
          { path: 'src/users.js', symbol: 'getUsers' },
          { path: 'src/users.js', symbol: 'inventedSymbol' },
          { path: 'src/nowhere.js', symbol: 'getUsers' },
        ],
      }),
      node('data', 'src/db.js'),
      node('fmt', 'src/fmt.js', { evidence: [{ path: 'src/fmt.js', symbol: 'CACHE_TTL' }] }),
      node('cli', 'bin/'),
      node('lib', 'lib'),
      node('ghost', 'src/ghost'),
      node('plans', '.ombutocode/plan.md'),
      node('vendor', 'vendor/lib.js'),
    ],
    edges: [
      { from: 'entry', to: 'routes', type: 'calls', evidence: [{ path: 'src/index.js', symbol: 'main' }] },
      { from: 'routes', to: 'users', type: 'imports', evidence: [{ path: 'src/routes.js', symbol: 'listUsers' }] },
      { from: 'data', to: 'fmt', type: 'calls', evidence: [{ path: 'src/db.js', symbol: 'query' }] },
      { from: 'users', to: 'fmt', type: 'calls', evidence: [{ path: 'src/users.js', symbol: 'madeUpCall' }] },
      { from: 'cli', to: 'lib', type: 'imports', evidence: 'unknown' },
      { from: 'users', to: 'data', type: 'writes', evidence: [{ path: 'src/users.js', symbol: 'UserService.getUsers' }] },
      { from: 'fmt', to: 'entry', type: 'imports', evidence: [{ path: 'src/fmt.js', symbol: 'format' }] },
      { from: 'users', to: 'nope', type: 'calls', evidence: 'unknown' },
      { from: 'ghost', to: 'users', type: 'calls', evidence: 'unknown' },
    ],
    flows: [
      {
        id: 'startup',
        name: 'Start up',
        entry_point: MAIN,
        trigger: 'node src/index.js',
        narrative: 'Main lists users <b>fast</b>.',
        steps: [
          { node: 'entry', does: 'starts' },
          { node: 'routes', does: 'routes' },
          { node: 'users', does: 'loads users' },
          { node: 'ghost', does: 'haunts' },
          { node: 'data', does: 'queries' },
          { node: 'fmt', does: 'formats' },
        ],
        outcome: 'Users are listed.',
      },
      {
        id: 'invented',
        name: 'Invented',
        entry_point: INVENTED_ENTRY,
        trigger: 'none',
        narrative: 'Made up.',
        steps: [
          { node: 'fmt', does: 'formats' },
          { node: 'entry', does: 'starts' },
        ],
        outcome: 'Nothing.',
      },
      {
        id: 'http',
        name: 'GET /users',
        entry_point: HTTP,
        trigger: 'GET /users',
        narrative: 'A request.',
        steps: [
          { node: 'users', does: 'loads' },
          { node: 'routes', does: 'back to routes' },
        ],
        outcome: 'JSON.',
      },
    ],
  };
}

export { HTTP, MAIN, CLI, API };

/** The reply text of the agent: the two marked blocks. */
export function replyOf(map, html = '<div id="app"></div><script>render(window.CODEMAP)</script>') {
  const json = typeof map === 'string' ? map : JSON.stringify(map, null, 2);
  return `<<<CODEMAP_JSON\n${json}\nCODEMAP_JSON>>>\n<<<CODEMAP_HTML\n${html}\nCODEMAP_HTML>>>`;
}
