import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';

const ddl = readFileSync(new URL('../../../docs/Data Model/Schema.ddl', import.meta.url), 'utf8');
describe('CMAP-001 schema', () => {
  it('adds the full code map contract, constraints, index and cascading snapshot link', () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      const columns = db.prepare('PRAGMA table_info(ai_code_map)').all();
      expect(columns.map((c) => c.name)).toEqual(['id', 'commit_sha', 'mode', 'provider', 'model', 'created_at', 'duration_ms', 'worktree_dirty', 'status', 'map_json', 'map_html', 'lock_json', 'validation_json', 'dropped_count', 'raw_output', 'guard_log_id']);
      for (const name of ['map_html', 'raw_output']) expect(columns.find((c) => c.name === name).notnull).toBe(0);
      expect(db.prepare('PRAGMA foreign_key_list(ai_code_map)').all()).toEqual(expect.arrayContaining([
        expect.objectContaining({ table: 'raw_snapshot', from: 'commit_sha', on_delete: 'CASCADE' }),
        expect.objectContaining({ table: 'guard_log', from: 'guard_log_id' }),
      ]));
      const indexes = db.prepare('PRAGMA index_list(ai_code_map)').all().map((i) => db.prepare(`PRAGMA index_info(${i.name})`).all().map((c) => c.name));
      expect(indexes).toContainEqual(['commit_sha', 'created_at']);
      db.exec("INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES ('c', 'main', 1, 2)");
      const insert = db.prepare("INSERT INTO ai_code_map (commit_sha, mode, provider, model, created_at, duration_ms, worktree_dirty, status, map_json, lock_json, validation_json) VALUES ('c', ?, 'cli:claude', 'model', 1, 2, 0, ?, '{}', '{}', '{}')");
      insert.run('full', 'ok'); insert.run('update', 'failed');
      expect(() => insert.run('other', 'ok')).toThrow(/CHECK/);
      expect(() => insert.run('full', 'other')).toThrow(/CHECK/);
      db.exec("DELETE FROM raw_snapshot WHERE commit_sha = 'c'");
      expect(db.prepare('SELECT COUNT(*) AS n FROM ai_code_map').get().n).toBe(0);
    } finally { db.close(); }
  });
  it('documents codemap logging and invalidates older database schemas', () => {
    expect(ddl).toMatch(/request_kind[^\n]*--[^\n]*\bcodemap\b/);
    expect(SCHEMA_VERSION).toBeGreaterThan(26);
  });
});
