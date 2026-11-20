// Test helper (not a test) for the test map builder (STAPI-005, epic 20
// FR-139): seeds an analysed commit with the metric_file and
// metric_import_edge rows Transform leaves, covering tested (has_test = 1, by
// name and by import), untested (0) and not-analysed (NULL) source files, test
// files inside and outside the scope, a non-code file and an excluded path.
import { seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';

export const ORDERS = 'src/orders';

// path, language, is_test, has_test, generated
export const TEST_MAP_FILES = [
  ['src/orders/service.js', 'javascript', 0, 1, false], // tested by name (tests/orders/service.test.js)
  ['src/orders/repo.js', 'javascript', 0, 1, false], // tested by import (tests/orders/service.test.js imports it)
  ['src/orders/legacy.js', 'javascript', 0, 0, false], // untested
  ['src/orders/bundle.min.js', 'javascript', 0, null, true], // generated: not analysed
  ['src/orders/README.md', 'markdown', 0, null, false], // not code: not shown
  ['src/orders/orders.test.js', 'javascript', 1, null, false], // a test in scope that maps to nothing
  ['src/billing/invoice.py', 'python', 0, 1, false], // tested by name (tests/test_invoice.py)
  ['src/billing/tax.py', 'python', 0, 0, false],
  ['src/auth/login.js', 'javascript', 0, 1, false], // tested by name (tests/auth/login.test.js)
  ['src/util/fmt.js', 'javascript', 0, 0, false],
  ['lib/vendor/jquery.js', 'javascript', 0, null, true], // vendored: not analysed
  ['tests/orders/service.test.js', 'javascript', 1, null, false],
  ['tests/auth/login.test.js', 'javascript', 1, null, false],
  ['tests/test_invoice.py', 'python', 1, null, false],
];

/** A metric_file row with no tree entry: excluded from the analysed tree, never shown. */
export const EXCLUDED_FILE = 'src/orders/ignored.js';

export const IMPORT_EDGES = [
  ['tests/orders/service.test.js', 'src/orders/service.js'],
  ['tests/orders/service.test.js', 'src/orders/repo.js'],
  ['src/orders/service.js', 'src/orders/repo.js'], // source to source: not a test link
];

/**
 * Seeds COMMIT_A. `transform` is the Transform stage status ('done' unlocks
 * the test map).
 */
export function seedTestMap(db, { transform = 'done' } = {}) {
  seedCommit(db, {
    commitSha: COMMIT_A,
    files: TEST_MAP_FILES.map(([path, language, , , generated]) => ({ path, language, generated, content: 'x\n' })),
    stages: { transform: { status: transform } },
  });
  const insertFile = db.prepare(
    `INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max, is_test, has_test)
     VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?)`,
  );
  const dir = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '.');
  for (const [path, language, isTest, hasTest] of TEST_MAP_FILES) insertFile.run(COMMIT_A, path, dir(path), language, 10, isTest, hasTest);
  insertFile.run(COMMIT_A, EXCLUDED_FILE, ORDERS, 'javascript', 10, 0, 0);
  const insertEdge = db.prepare('INSERT INTO metric_import_edge (commit_sha, from_path, to_path, import_count) VALUES (?, ?, ?, 1)');
  for (const [from, to] of IMPORT_EDGES) insertEdge.run(COMMIT_A, from, to);
}
