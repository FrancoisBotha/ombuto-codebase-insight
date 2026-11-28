// AUTHID-002 (epic 46 §6): raw_author mailmap facts, the metric_author identity
// table and metric_file machine / assisted lines. All additive: a version 48
// database migrates in place, keeps its rows and reads NULL / no rows.
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { migrateInPlace, canMigrateInPlace, DEFAULT_DDL_PATH, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';

const ddl = fs.readFileSync(DEFAULT_DDL_PATH, 'utf8');
const tableInfo = (db, table) => db.prepare(`SELECT name, type, "notnull", pk FROM pragma_table_info('${table}')`).all();
const columns = (db, table) => tableInfo(db, table).map((c) => c.name);

/** The CREATE TABLE block of `table`, for comment checks. */
const block = (table) => new RegExp(`^CREATE TABLE ${table} \\([\\s\\S]*?^\\);`, 'm').exec(ddl)?.[0] ?? '';
const line = (table, column) => block(table).split(/\r?\n/).find((l) => new RegExp(`^\\s+${column}\\s`).test(l)) ?? '';

/** Schema.ddl as it was at version 48: without this ticket's columns and table. */
function version48Ddl() {
  return ddl
    .replace(/^[ \t]+mailmap_(?:name|email)[ \t][^\n]*\n/gm, '')
    .replace(/^[ \t]+(?:machine|assisted)_lines[ \t][^\n]*\n/gm, '')
    .replace(/^CREATE TABLE metric_author \([\s\S]*?^\);\r?\n/m, '')
    .replace(/^CREATE (?:UNIQUE )?INDEX \w+ ON metric_author\([^\n]*\n/gm, '');
}

describe('author identity schema (AUTHID-002)', () => {
  it('raw_author gains nullable mailmap_name and mailmap_email TEXT', () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      const cols = tableInfo(db, 'raw_author');
      expect(cols.find((c) => c.name === 'mailmap_name')).toMatchObject({ type: 'TEXT', notnull: 0 });
      expect(cols.find((c) => c.name === 'mailmap_email')).toMatchObject({ type: 'TEXT', notnull: 0 });
    } finally {
      db.close();
    }
  });

  it('metric_author maps each author to an identity, cascading on author delete, indexed on identity_id', () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      expect(tableInfo(db, 'metric_author')).toEqual([
        { name: 'author_id', type: 'INTEGER', notnull: 0, pk: 1 },
        { name: 'identity_id', type: 'INTEGER', notnull: 1, pk: 0 },
        { name: 'kind', type: 'TEXT', notnull: 1, pk: 0 },
        { name: 'merge_rule', type: 'TEXT', notnull: 1, pk: 0 },
        { name: 'display_name', type: 'TEXT', notnull: 1, pk: 0 },
      ]);
      const fks = db.prepare("SELECT \"from\", \"table\", \"to\", on_delete FROM pragma_foreign_key_list('metric_author')").all();
      expect(fks).toEqual(expect.arrayContaining([
        { from: 'author_id', table: 'raw_author', to: 'id', on_delete: 'CASCADE' },
        expect.objectContaining({ from: 'identity_id', table: 'raw_author', to: 'id' }),
      ]));
      const indexed = db
        .prepare("SELECT ii.name FROM pragma_index_list('metric_author') il, pragma_index_info(il.name) ii WHERE il.origin = 'c'")
        .pluck()
        .all();
      expect(indexed).toContain('identity_id');
    } finally {
      db.close();
    }
  });

  it('metric_file gains nullable machine_lines and assisted_lines INTEGER', () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      const cols = tableInfo(db, 'metric_file');
      expect(cols.find((c) => c.name === 'machine_lines')).toMatchObject({ type: 'INTEGER', notnull: 0 });
      expect(cols.find((c) => c.name === 'assisted_lines')).toMatchObject({ type: 'INTEGER', notnull: 0 });
    } finally {
      db.close();
    }
  });

  it('owner and author-count comments say they hold identities and count humans', () => {
    expect(line('metric_ownership', 'author_id')).toMatch(/identity/i);
    expect(line('metric_file', 'top_owner_id')).toMatch(/identity/i);
    expect(line('metric_file', 'top_owner_id')).toMatch(/human/i);
    expect(line('metric_file', 'author_count')).toMatch(/human/i);
    expect(line('metric_file', 'author_count')).toMatch(/identit/i);
    expect(line('metric_file', 'bus_factor')).toMatch(/human/i);
    expect(line('metric_file', 'bus_factor')).toMatch(/0 = no human owner/);
    expect(line('report_hotspot', 'top_owner_id')).toMatch(/identity/i);
    expect(line('report_hotspot', 'top_owner_id')).toMatch(/human/i);
  });

  it('migrates a v48 database in place: keeps rows, new columns read NULL and metric_author is empty', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(49);
    expect(canMigrateInPlace(48)).toBe(true);
    const db = new Database(':memory:');
    try {
      db.exec(version48Ddl());
      expect(columns(db, 'raw_author')).not.toContain('mailmap_name');
      expect(columns(db, 'metric_file')).not.toContain('machine_lines');
      expect(db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'metric_author'").get()).toBeUndefined();
      db.pragma('foreign_keys = OFF');
      db.exec(`INSERT INTO schema_meta VALUES ('schema_version', '48');
        INSERT INTO raw_author (id, name, email) VALUES (1, 'Ada', 'ada@example.com');
        INSERT INTO metric_file (commit_sha, path, module_path, loc, function_count, complexity_sum, complexity_max, is_test, author_count)
          VALUES ('c', 'a.js', '.', 10, 1, 1, 1, 0, 1);`);

      expect(migrateInPlace(db, '48', DEFAULT_DDL_PATH)).toBe(true);

      expect(db.prepare('SELECT id, name, mailmap_name, mailmap_email FROM raw_author').all()).toEqual([
        { id: 1, name: 'Ada', mailmap_name: null, mailmap_email: null },
      ]);
      expect(db.prepare('SELECT path, author_count, machine_lines, assisted_lines FROM metric_file').all()).toEqual([
        { path: 'a.js', author_count: 1, machine_lines: null, assisted_lines: null },
      ]);
      expect(db.prepare('SELECT count(*) FROM metric_author').pluck().get()).toBe(0);
      expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").pluck().get()).toBe(String(SCHEMA_VERSION));
    } finally {
      db.close();
    }
  });
});
