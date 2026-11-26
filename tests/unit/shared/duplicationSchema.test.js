import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { migrateInPlace, DEFAULT_DDL_PATH, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';
import { rebuildIfExtractVersionChanged } from '../../../src/worker/exclusionsRebuild.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const ddl = fs.readFileSync(DEFAULT_DDL_PATH, 'utf8');
describe('duplication schema boundary', () => {
  it('stores tokens, aligned common-region pairs and completeness on fresh databases', () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      for (const table of ['raw_duplication_token', 'metric_duplication_evidence', 'metric_duplication_analysis']) {
        expect(db.prepare('SELECT name FROM sqlite_schema WHERE name = ?').get(table)?.name).toBe(table);
      }
      expect(db.prepare('PRAGMA table_info(raw_fingerprint)').all().map(c => c.name)).toContain('start_token');
      db.pragma('foreign_keys = OFF');
      db.exec("INSERT INTO raw_duplication_token VALUES ('b', 'duplication-v1', 0, 'literal', '\"hello\"', 2, 9, 1, 1)");
      expect(db.prepare('SELECT text, start_offset, end_offset FROM raw_duplication_token').get()).toEqual({ text: '"hello"', start_offset: 2, end_offset: 9 });
      db.exec("INSERT INTO metric_duplication_analysis VALUES ('c', 'duplication-v1', 'complete', 4, 2, 0, 3, 100, NULL)");
      expect(() => db.exec("UPDATE metric_duplication_analysis SET skipped_count = 1")).toThrow();
      db.exec("INSERT INTO metric_duplication_evidence VALUES ('c', 1, 1, 'duplication-v1', 'a.js', 'b.js', 'a', 'b', 0, 4, 50, 'structural', '{\"a\":\"b\"}', '[]')");
      expect(db.prepare('SELECT shared_tokens, identifier_map FROM metric_duplication_evidence').get()).toEqual({ shared_tokens: 50, identifier_map: '{"a":"b"}' });
    } finally { db.close(); }
  });
  it('migrates existing v38 data without blessing old results, then rebuilds extraction and metrics', () => {
    const db = new Database(':memory:');
    try {
      // Reconstruct the previous schema, including old positional inserts.
      const old = ddl.replace(/^CREATE TABLE (raw_duplication_token|raw_duplication_syntax|metric_duplication_evidence|metric_duplication_analysis) \([\s\S]*?^\);\r?\n/gm, '')
        .replace(/^    (start_token|end_token|start_offset|end_offset|shared_tokens|algorithm_version).*\r?\n/gm, '')
        .replace('PRIMARY KEY (commit_sha, cluster_id, path, start_line, start_token)', 'PRIMARY KEY (commit_sha, cluster_id, path, start_line)')
        .replace('PRIMARY KEY (blob_sha, start_line, hash, start_token)', 'PRIMARY KEY (blob_sha, start_line, hash)');
      db.exec(old);
      db.pragma('foreign_keys = OFF');
      db.exec("INSERT INTO schema_meta VALUES ('schema_version', '38'), ('extract_version', '26'); INSERT INTO raw_fingerprint VALUES ('blob', 1, 1, 6); INSERT INTO metric_duplication_cluster VALUES ('commit', 1, 6, 2)");
      expect(migrateInPlace(db, '38', DEFAULT_DDL_PATH)).toBe(true);
      expect(SCHEMA_VERSION).toBeGreaterThan(38);
      expect(db.prepare('SELECT count(*) n FROM raw_fingerprint').get().n).toBe(0);
      expect(db.prepare('SELECT count(*) n FROM metric_duplication_cluster').get().n).toBe(0);
      expect(EXTRACT_VERSION).toBeGreaterThan(26);
      expect(rebuildIfExtractVersionChanged(db)).toBe(true);
    } finally { db.close(); }
  });
});
