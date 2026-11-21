// Test helper (not a test): a small analysed commit with hand-written
// metric_entry_point / metric_flow_entry_file / metric_flow_file rows shaped
// like FLOW-002 / FLOW-003 output (the FLOW-004 query fixture), so the code
// map's computed context and affected flows are known exactly.
import { seedCommit, COMMIT_A } from '../../queries/seedInsightDb.js';

export const HTTP = 'http_route:src/routes.js#listUsers GET /users';
export const MAIN = 'main:src/index.js#<module>';
export const CLI = 'cli_command:bin/cli.py:10';
export const API = 'public_api:src/db.js#unusedApi';
export const TEST = 'test:src/users.test.js#<module>';

export const FILES = ['src/index.js', 'src/routes.js', 'src/users.js', 'src/db.js', 'src/fmt.js', 'bin/cli.py', 'lib/util.py', 'src/users.test.js'];

// [entry_id, kind, rule, label, path, line, source, reach_files]
export const ENTRIES = [
  [HTTP, 'http_route', 'express', 'GET /users', 'src/routes.js', 4, 'raw_route', 3],
  [MAIN, 'main', 'package_json_main', 'src/index.js', 'src/index.js', 1, 'raw_entry_point', 4],
  [CLI, 'cli_command', 'click', 'cli sync', 'bin/cli.py', 10, 'raw_entry_point', 2],
  [API, 'public_api', 'exported_no_caller', 'unusedApi', 'src/db.js', 5, 'public_api', 2],
  [TEST, 'test', 'test_file', 'src/users.test.js', 'src/users.test.js', 1, 'test', 3],
];

// [entry_id, path, level, strong, dominated_files]
export const ENTRY_FILES = [
  [HTTP, 'src/routes.js', 'call', 1, 2],
  [HTTP, 'src/users.js', 'call', 1, 1],
  [HTTP, 'src/db.js', 'call', 1, 0],
  [MAIN, 'src/index.js', 'call', 1, 3],
  [MAIN, 'src/routes.js', 'call', 1, 2],
  [MAIN, 'src/users.js', 'call', 1, 1],
  [MAIN, 'src/db.js', 'call', 1, 0],
  [MAIN, 'src/fmt.js', 'call', 0, 0],
  [CLI, 'bin/cli.py', 'import', 1, 1],
  [CLI, 'lib/util.py', 'import', 1, 0],
  [API, 'src/db.js', 'call', 1, 1],
  [API, 'src/fmt.js', 'call', 1, 0],
  [TEST, 'src/users.test.js', 'call', 1, 2],
  [TEST, 'src/users.js', 'call', 1, 1],
  [TEST, 'src/db.js', 'call', 1, 0],
];

// [path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate]
export const FLOW_FILES = [
  ['src/index.js', 1, 1, 0, 0, '{"main":1}', 0],
  ['src/routes.js', 2, 2, 0, 1, '{"http_route":1,"main":1}', 0],
  ['src/users.js', 2, 2, 1, 1, '{"http_route":1,"main":1}', 0],
  ['src/db.js', 3, 3, 1, 0, '{"http_route":1,"main":1,"public_api":1}', 0],
  ['src/fmt.js', 1, 2, 0, 0, '{"public_api":1}', 1],
  ['bin/cli.py', 1, 1, 0, 0, '{"cli_command":1}', 1],
  ['lib/util.py', 1, 1, 0, 0, '{"cli_command":1}', 1],
  ['src/users.test.js', 0, 0, 1, 0, '{}', 0],
];

/** Seeds the fixture commit (files with the given blob shas, when `blobs` maps path → sha). */
export function seedFlowFixture(db, { commitSha = COMMIT_A, blobs = {}, entries = ENTRIES, entryFiles = ENTRY_FILES, flowFiles = FLOW_FILES, extraFiles = [] } = {}) {
  seedCommit(db, {
    commitSha,
    files: [...FILES, ...extraFiles].map((p) => ({ path: p, content: `// ${p}\n`, ...(blobs[p] ? { sha: blobs[p] } : {}) })),
  });
  const ep = db.prepare(
    `INSERT INTO metric_entry_point (commit_sha, entry_id, kind, rule, label, path, line, symbol_id, source, reach_files)
     VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`,
  );
  const ef = db.prepare('INSERT INTO metric_flow_entry_file (commit_sha, entry_id, path, level, strong, dominated_files) VALUES (?, ?, ?, ?, ?, ?)');
  const ff = db.prepare(
    `INSERT INTO metric_flow_file (commit_sha, path, reach_prod, reach_prod_weak, reach_test, chokepoint_count, by_kind, approximate)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    for (const e of entries) ep.run(commitSha, ...e);
    for (const r of entryFiles) ef.run(commitSha, ...r);
    for (const r of flowFiles) ff.run(commitSha, ...r);
  })();
}
