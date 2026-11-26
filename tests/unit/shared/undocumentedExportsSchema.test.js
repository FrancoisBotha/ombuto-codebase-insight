// DUPACC-008: the undocumented-exports metric is dropped end to end.
// metric_file has no undocumented_exports column, and an existing database
// that still has it migrates in place, keeping its metric_file rows.
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { migrateInPlace, canMigrateInPlace, DEFAULT_DDL_PATH, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';

const ddl = fs.readFileSync(DEFAULT_DDL_PATH, 'utf8');
const columns = (db) => db.prepare("SELECT name FROM pragma_table_info('metric_file')").pluck().all();

describe('metric_file without undocumented_exports (DUPACC-008)', () => {
  it('Schema.ddl has no undocumented_exports column; has_doc and route doc status stay', () => {
    expect(ddl).not.toMatch(/undocumented_exports/);
    expect(ddl).toMatch(/^\s+has_doc\s+INTEGER/m);
    expect(ddl).toMatch(/documented \| undocumented \| declared_not_found/);
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      expect(columns(db)).not.toContain('undocumented_exports');
      expect(columns(db)).toContain('todo_count');
    } finally { db.close(); }
  });

  it('migrates a v40 database in place: drops the column and keeps the rows', () => {
    expect(SCHEMA_VERSION).toBeGreaterThan(40);
    expect(canMigrateInPlace(40)).toBe(true);
    const db = new Database(':memory:');
    try {
      const old = ddl.replace(
        /^(\s+todo_count\s+INTEGER,[^\n]*\n)/m,
        '$1    undocumented_exports INTEGER,\n',
      );
      expect(old).toMatch(/undocumented_exports/);
      db.exec(old);
      db.pragma('foreign_keys = OFF');
      db.exec(`INSERT INTO schema_meta VALUES ('schema_version', '40');
        INSERT INTO metric_file (commit_sha, path, module_path, loc, function_count, complexity_sum, complexity_max,
          todo_count, undocumented_exports, is_test)
        VALUES ('c', 'src/a.js', 'src', 10, 1, 1, 1, 2, 5, 0);`);
      expect(migrateInPlace(db, '40', DEFAULT_DDL_PATH)).toBe(true);
      expect(columns(db)).not.toContain('undocumented_exports');
      expect(db.prepare('SELECT path, todo_count FROM metric_file').all()).toEqual([{ path: 'src/a.js', todo_count: 2 }]);
      expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").pluck().get()).toBe(String(SCHEMA_VERSION));
    } finally { db.close(); }
  });

  it('migrates a v40 database that already lacks the column', () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      db.exec("INSERT INTO schema_meta VALUES ('schema_version', '40')");
      expect(migrateInPlace(db, '40', DEFAULT_DDL_PATH)).toBe(true);
      expect(columns(db)).not.toContain('undocumented_exports');
    } finally { db.close(); }
  });
});
