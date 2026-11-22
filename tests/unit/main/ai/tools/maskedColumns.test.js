// The run_sql column mask list (TOOLS-003, epic 36 §3.3) is checked against
// docs/Data Model/Schema.ddl so it cannot go stale: every entry names a real
// column, and every column that looks secret-bearing is either masked or
// listed as reviewed.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { MASKED_COLUMNS, REVIEWED_NOT_SECRET, isMaskedColumn } from '../../../../../src/main/ai/tools/maskedColumns.js';

const DDL_PATH = path.resolve(import.meta.dirname, '../../../../../docs/Data Model/Schema.ddl');
const ddl = fs.readFileSync(DDL_PATH, 'utf8');

/** Every Schema.ddl table (virtual ones included) → its column names. */
function schemaColumns() {
  const db = new Database(':memory:');
  try {
    db.exec(ddl);
    const names = [...ddl.matchAll(/^CREATE (?:VIRTUAL )?TABLE\s+(\w+)/gim)].map((m) => m[1]);
    return new Map(names.map((t) => [t, db.prepare(`PRAGMA table_xinfo("${t}")`).all().map((c) => c.name)]));
  } finally {
    db.close();
  }
}

/** Column names that suggest a secret or a raw outbound payload. */
const SECRET_LOOKING = /(secret|password|passwd|token|api_?key|credential|private_?key|sent_text|payload|matched|plaintext)/i;

describe('run_sql column mask list', () => {
  const schema = schemaColumns();

  it('masks guard_log.sent_text (the full sent payload)', () => {
    expect(isMaskedColumn('guard_log', 'sent_text')).toBe(true);
    expect(isMaskedColumn('GUARD_LOG', 'SENT_TEXT')).toBe(true);
    expect(isMaskedColumn('guard_log', 'id')).toBe(false);
  });

  it('names only columns that exist in Schema.ddl', () => {
    for (const { table, column, reason } of [...MASKED_COLUMNS, ...REVIEWED_NOT_SECRET]) {
      expect(schema.has(table), `${table} is not in Schema.ddl`).toBe(true);
      expect(schema.get(table), `${table}.${column} is not in Schema.ddl`).toContain(column);
      expect(typeof reason).toBe('string');
      expect(reason.length).toBeGreaterThan(5);
    }
  });

  it('covers every secret-looking column in Schema.ddl (masked or reviewed)', () => {
    const known = new Set([...MASKED_COLUMNS, ...REVIEWED_NOT_SECRET].map((c) => `${c.table}.${c.column}`));
    const missing = [];
    for (const [table, cols] of schema) {
      for (const c of cols) if (SECRET_LOOKING.test(c) && !known.has(`${table}.${c}`)) missing.push(`${table}.${c}`);
    }
    expect(missing).toEqual([]);
  });

  it('does not list a column both as masked and as reviewed', () => {
    const masked = new Set(MASKED_COLUMNS.map((c) => `${c.table}.${c.column}`));
    expect(REVIEWED_NOT_SECRET.filter((c) => masked.has(`${c.table}.${c.column}`))).toEqual([]);
  });
});
