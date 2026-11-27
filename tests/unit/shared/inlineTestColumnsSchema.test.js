// TSAFE-007 (epic 40 §10.6, NFR-044): metric_file stores each Rust source
// file's inline test modules, so the Tests tab and report never read source
// text. A version 43 database gains the columns in place and keeps its rows.
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { migrateInPlace, canMigrateInPlace, DEFAULT_DDL_PATH, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';

const ddl = fs.readFileSync(DEFAULT_DDL_PATH, 'utf8');
const columns = (db) => db.prepare("SELECT name FROM pragma_table_info('metric_file')").pluck().all();
const INLINE = ['inline_test_modules', 'inline_test_start_line', 'inline_test_end_line'];

describe('metric_file inline test columns (TSAFE-007)', () => {
  it('Schema.ddl has the three nullable columns', () => {
    for (const c of INLINE) expect(ddl).toMatch(new RegExp(`^\\s+${c}\\s+INTEGER,`, 'm'));
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      expect(columns(db)).toEqual(expect.arrayContaining(INLINE));
    } finally { db.close(); }
  });

  it('migrates a v43 database in place: adds the columns (NULL) and keeps the rows', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(44);
    expect(canMigrateInPlace(43)).toBe(true);
    const db = new Database(':memory:');
    try {
      const old = ddl.replace(/^[ \t]+inline_test_\w+[ \t]+INTEGER,[^\n]*\n/gm, '');
      expect(old).not.toMatch(/inline_test_/);
      db.exec(old);
      db.pragma('foreign_keys = OFF');
      db.exec(`INSERT INTO schema_meta VALUES ('schema_version', '43');
        INSERT INTO metric_file (commit_sha, path, module_path, language, loc, function_count, complexity_sum, complexity_max, is_test, has_test)
        VALUES ('c', 'src/a.rs', 'src', 'rust', 10, 1, 1, 1, 0, 1);`);
      expect(migrateInPlace(db, '43', DEFAULT_DDL_PATH)).toBe(true);
      expect(columns(db)).toEqual(expect.arrayContaining(INLINE));
      expect(db.prepare('SELECT path, has_test, inline_test_modules FROM metric_file').all()).toEqual([
        { path: 'src/a.rs', has_test: 1, inline_test_modules: null },
      ]);
      expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").pluck().get()).toBe(String(SCHEMA_VERSION));
    } finally { db.close(); }
  });
});
