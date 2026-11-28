// DEPCK-001 (epic 47 FR-230, §6): metric_dependency.registry_status. Additive:
// a version 49 database migrates in place, keeps its rows and reads
// registry_status 'not_checked' (the safe reading).
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { migrateInPlace, canMigrateInPlace, DEFAULT_DDL_PATH, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';

const ddl = fs.readFileSync(DEFAULT_DDL_PATH, 'utf8');
const tableInfo = (db, table) => db.prepare(`SELECT name, type, "notnull", dflt_value FROM pragma_table_info('${table}')`).all();

/** Schema.ddl as it was at version 49: without registry_status. */
const version49Ddl = () => ddl.replace(/^[ \t]+registry_status[ \t][^\n]*\n/gm, '');

describe('metric_dependency.registry_status schema (DEPCK-001)', () => {
  it("metric_dependency has registry_status TEXT NOT NULL DEFAULT 'not_checked'", () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      expect(tableInfo(db, 'metric_dependency').find((c) => c.name === 'registry_status')).toEqual({
        name: 'registry_status',
        type: 'TEXT',
        notnull: 1,
        dflt_value: "'not_checked'",
      });
      expect(tableInfo(db, 'metric_dependency').find((c) => c.name === 'check_status')).toMatchObject({ type: 'TEXT', notnull: 1 });
    } finally {
      db.close();
    }
  });

  it("migrates a v49 database in place: keeps rows, registry_status reads 'not_checked'", () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(50);
    expect(canMigrateInPlace(49)).toBe(true);
    const db = new Database(':memory:');
    try {
      db.exec(version49Ddl());
      expect(tableInfo(db, 'metric_dependency').map((c) => c.name)).not.toContain('registry_status');
      db.pragma('foreign_keys = OFF');
      db.exec(`INSERT INTO schema_meta VALUES ('schema_version', '49');
        INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, latest_version)
          VALUES ('c', 'package-lock.json', 'npm', 'lodash', '4.17.15', 1, 0, 'checked', '4.17.21');`);

      expect(migrateInPlace(db, '49', DEFAULT_DDL_PATH)).toBe(true);

      expect(db.prepare('SELECT package, check_status, registry_status, latest_version FROM metric_dependency').all()).toEqual([
        { package: 'lodash', check_status: 'checked', registry_status: 'not_checked', latest_version: '4.17.21' },
      ]);
      expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").pluck().get()).toBe(String(SCHEMA_VERSION));
    } finally {
      db.close();
    }
  });
});
