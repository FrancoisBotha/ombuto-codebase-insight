// STRAC-002 (epic 48 FR-235): metric_module_edge.test_only marks module edges
// that exist only because of test files. A version 47 database gains the
// column in place (default 0) and keeps its rows.
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { migrateInPlace, canMigrateInPlace, DEFAULT_DDL_PATH, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';

const ddl = fs.readFileSync(DEFAULT_DDL_PATH, 'utf8');
const columns = (db) => db.prepare("SELECT name FROM pragma_table_info('metric_module_edge')").pluck().all();

describe('metric_module_edge.test_only (STRAC-002)', () => {
  it('Schema.ddl has test_only INTEGER NOT NULL DEFAULT 0', () => {
    expect(ddl).toMatch(/^\s+test_only\s+INTEGER NOT NULL DEFAULT 0,/m);
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      expect(columns(db)).toContain('test_only');
    } finally {
      db.close();
    }
  });

  it('migrates a v47 database in place: adds the column (0) and keeps the rows', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(48);
    expect(canMigrateInPlace(47)).toBe(true);
    const db = new Database(':memory:');
    try {
      const old = ddl.replace(/^[ \t]+test_only[ \t]+INTEGER NOT NULL DEFAULT 0,[^\n]*\n/m, '');
      db.exec(old);
      expect(columns(db)).not.toContain('test_only');
      db.pragma('foreign_keys = OFF');
      db.exec(`INSERT INTO schema_meta VALUES ('schema_version', '47');
        INSERT INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle) VALUES ('c', 'a', 'b', 2, 0);`);
      expect(migrateInPlace(db, '47', DEFAULT_DDL_PATH)).toBe(true);
      expect(columns(db)).toContain('test_only');
      expect(db.prepare('SELECT from_module, import_count, test_only FROM metric_module_edge').all()).toEqual([
        { from_module: 'a', import_count: 2, test_only: 0 },
      ]);
      expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").pluck().get()).toBe(String(SCHEMA_VERSION));
    } finally {
      db.close();
    }
  });
});
