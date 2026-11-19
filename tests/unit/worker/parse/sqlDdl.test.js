// SQL DDL extraction (CDIAG-002, FR-106): CREATE TABLE columns (name, type,
// primary key, unique, not null) and foreign keys (column and table-level),
// ALTER TABLE add / drop / alter of columns and constraints, DROP TABLE, each
// with an ordinal and a line, and statements that fail to parse counted per
// blob instead of failing. Fixtures: tests/fixtures/sql/{postgres,sqlite,mysql}.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSqlDdl } from '../../../../src/worker/parse/sqlDdl.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/sql');
const read = (rel) => fs.readFileSync(path.join(FIXTURES, rel), 'utf8');

/** 1-based line of the first line containing `needle`. */
function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`fixture has no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

const ops = (r) => r.statements.map((s) => `${s.operation}:${s.tableName ?? ''}`);
const col = (create, name) => create.detail.columns.find((c) => c.name === name);

describe('extractSqlDdl · CREATE TABLE', () => {
  it('reads columns with type, primary key, unique and not null (Postgres)', () => {
    const text = read('postgres/001_init.sql');
    const r = extractSqlDdl(text);
    const orgs = r.statements.find((s) => s.operation === 'create_table' && s.tableName === 'organisations');
    expect(orgs.schemaName).toBe('public');
    expect(orgs.line).toBe(lineOf(text, 'CREATE TABLE public.organisations'));
    expect(orgs.detail.columns.map((c) => c.name)).toEqual(['id', 'name', 'created_at']);
    expect(col(orgs, 'id')).toMatchObject({ type: 'serial', primaryKey: true, notNull: true, unique: false });
    expect(col(orgs, 'name')).toMatchObject({ type: 'text', primaryKey: false, notNull: true, unique: true });
    expect(col(orgs, 'created_at')).toMatchObject({ type: 'timestamp with time zone', notNull: true });
    expect(col(orgs, 'created_at').line).toBe(lineOf(text, 'created_at timestamp'));
  });

  it('reads quoted names, multi-word and array types, and table-level constraints', () => {
    const text = read('postgres/001_init.sql');
    const users = extractSqlDdl(text).statements.find((s) => s.operation === 'create_table' && s.tableName === 'users');
    expect(users.detail.ifNotExists).toBe(true);
    expect(users.detail.columns.map((c) => c.name)).toEqual(['id', 'org_id', 'email', 'nickname', 'legacy_code', 'tags']);
    expect(col(users, 'email').type).toBe('character varying(255)');
    expect(col(users, 'tags').type).toBe('text[]');
    expect(col(users, 'nickname')).toMatchObject({ type: 'text', notNull: false, primaryKey: false });
    expect(users.detail.constraints).toEqual([
      { name: 'users_pkey', kind: 'primary_key', columns: ['id'], references: null, line: lineOf(text, 'users_pkey') },
      { name: 'users_email_key', kind: 'unique', columns: ['email'], references: null, line: lineOf(text, 'users_email_key') },
      {
        name: 'users_org_fk',
        kind: 'foreign_key',
        columns: ['org_id'],
        references: { schema: 'public', table: 'organisations', columns: ['id'] },
        line: lineOf(text, 'users_org_fk'),
      },
    ]);
  });

  it('reads column-level foreign keys, with and without a column list', () => {
    const sqlite = read('sqlite/001_init.sql');
    const books = extractSqlDdl(sqlite).statements.find((s) => s.tableName === 'books');
    expect(col(books, 'author_id')).toMatchObject({
      type: 'INTEGER',
      notNull: true,
      references: { schema: null, table: 'authors', columns: ['id'], name: null },
    });
    expect(col(books, 'isbn')).toMatchObject({ type: 'TEXT', unique: true });
    expect(col(books, 'draft')).toMatchObject({ type: null, notNull: false });

    const pg = read('postgres/001_init.sql');
    const audit = extractSqlDdl(pg).statements.find((s) => s.tableName === 'audit_log');
    expect(col(audit, 'user_id').references).toEqual({ schema: null, table: 'users', columns: null, name: null });
  });

  it('reads MySQL backquoted names, unsigned / enum types, keys and table options', () => {
    const text = read('mysql/001_init.sql');
    const r = extractSqlDdl(text);
    const customers = r.statements.find((s) => s.operation === 'create_table' && s.tableName === 'customers');
    expect(customers.detail.columns.map((c) => c.name)).toEqual(['id', 'email', 'status', 'created_at']);
    expect(col(customers, 'id')).toMatchObject({ type: 'int(11) unsigned', notNull: true });
    expect(col(customers, 'email')).toMatchObject({ type: 'varchar(191)', notNull: true });
    expect(col(customers, 'status').type).toBe("enum('active','closed')");
    expect(col(customers, 'created_at')).toMatchObject({ type: 'timestamp', notNull: true });
    expect(customers.detail.constraints.map((c) => [c.kind, c.name, c.columns])).toEqual([
      ['primary_key', null, ['id']],
      ['unique', 'uk_email', ['email']],
    ]);
    const orders = r.statements.find((s) => s.operation === 'create_table' && s.tableName === 'orders');
    expect(col(orders, 'total').type).toBe('decimal(10,2)');
    expect(orders.detail.constraints.find((c) => c.kind === 'foreign_key')).toMatchObject({
      name: 'fk_orders_customer',
      columns: ['customer_id'],
      references: { schema: null, table: 'customers', columns: ['id'] },
    });
  });

  it('ignores non-table statements, string and dollar-quoted bodies, triggers and virtual tables', () => {
    expect(ops(extractSqlDdl(read('postgres/001_init.sql')))).toEqual([
      'create_table:organisations',
      'create_table:users',
      'create_table:audit_log',
    ]);
    expect(ops(extractSqlDdl(read('sqlite/001_init.sql')))).toEqual(['create_table:authors', 'create_table:books', 'create_table:tags']);
    const mysql = extractSqlDdl(read('mysql/001_init.sql'));
    expect(ops(mysql)).toEqual(['drop_table:customers', 'create_table:customers', 'create_table:orders', 'create_table:legacy']);
    expect(mysql.unparsed).toBe(0);
    expect(ops(extractSqlDdl(read('sqlite/002_rebuild.sql'))).at(-1)).toBe('drop_table:tags');
  });
});

describe('extractSqlDdl · ALTER TABLE and DROP TABLE', () => {
  it('extracts add / drop / alter column and add / drop constraint with ordinal and line (Postgres)', () => {
    const text = read('postgres/002_changes.sql');
    const r = extractSqlDdl(text);
    expect(r.statements.map((s) => [s.ordinal, s.operation, s.tableName])).toEqual([
      [0, 'add_column', 'users'],
      [1, 'drop_column', 'users'],
      [2, 'alter_column', 'users'],
      [3, 'alter_column', 'users'],
      [4, 'drop_constraint', 'users'],
      [5, 'add_constraint', 'users'],
      [6, 'create_table', 'projects'],
      [7, 'add_constraint', 'projects'],
      [8, 'drop_table', 'audit_log'],
      [9, 'rename_column', 'users'],
      [10, 'unparsed', 'broken'],
    ]);
    const at = (i) => r.statements[i];
    expect(at(0).line).toBe(lineOf(text, 'ADD COLUMN updated_at'));
    expect(at(0).detail.column).toMatchObject({ name: 'updated_at', type: 'timestamptz', notNull: false });
    expect(at(1).detail).toEqual({ column: 'legacy_code' });
    expect(at(2).detail).toEqual({ column: 'nickname', type: 'varchar(50)' });
    expect(at(3).detail).toEqual({ column: 'nickname', notNull: true });
    expect(at(4).schemaName).toBe('public');
    expect(at(4).detail).toEqual({ name: 'users_email_key', kind: null });
    expect(at(5).detail.constraint).toMatchObject({ name: 'users_nickname_key', kind: 'unique', columns: ['nickname'] });
    expect(at(7).detail.constraint).toMatchObject({
      name: 'projects_owner_fk',
      kind: 'foreign_key',
      columns: ['owner_id'],
      references: { table: 'users', columns: ['id'] },
    });
    expect(at(8).line).toBe(lineOf(text, 'DROP TABLE audit_log'));
    expect(at(9).detail).toEqual({ from: 'nickname', to: 'handle' });
  });

  it('extracts SQLite column changes and the table-rebuild pattern', () => {
    const r = extractSqlDdl(read('sqlite/002_rebuild.sql'));
    expect(ops(r)).toEqual([
      'add_column:books',
      'drop_column:books',
      'rename_column:books',
      'create_table:authors_new',
      'drop_table:authors',
      'rename_table:authors_new',
      'drop_table:tags',
    ]);
    expect(r.statements[5].detail).toEqual({ to: { schema: null, table: 'authors' } });
  });

  it('extracts several MySQL actions per statement, MODIFY, CHANGE, DROP FOREIGN KEY / INDEX and RENAME TABLE', () => {
    const text = read('mysql/002_changes.sql');
    const r = extractSqlDdl(text);
    expect(ops(r)).toEqual([
      'add_column:orders',
      'alter_column:orders',
      'rename_column:orders',
      'alter_column:orders',
      'drop_constraint:orders',
      'add_constraint:orders',
      'drop_constraint:customers',
      'add_constraint:customers',
      'drop_table:legacy',
      'rename_table:orders',
      'unparsed:oops',
    ]);
    const [add, modify, rename, change, dropFk, , dropIdx, addUq] = r.statements;
    expect(add.line).toBe(modify.line);
    expect(add.ordinal).toBe(0);
    expect(modify.ordinal).toBe(1);
    expect(add.detail.column).toMatchObject({ name: 'shipped_at', type: 'datetime', notNull: false });
    expect(modify.detail.definition).toMatchObject({ name: 'note', type: 'varchar(500)', notNull: true });
    expect(rename.detail).toEqual({ from: 'total', to: 'amount' });
    expect(change.detail.definition).toMatchObject({ name: 'amount', type: 'decimal(12,2)', notNull: true });
    expect(dropFk.detail).toEqual({ name: 'fk_orders_customer', kind: 'foreign_key' });
    expect(dropIdx.detail).toEqual({ name: 'uk_email', kind: null });
    expect(addUq.detail.constraint).toMatchObject({ name: 'uk_email2', kind: 'unique', columns: ['email'] });
  });

  it('emits one drop_table per table of a multi-table DROP TABLE', () => {
    const r = extractSqlDdl('DROP TABLE IF EXISTS public.a, "B" CASCADE;\n');
    expect(r.statements.map((s) => [s.ordinal, s.operation, s.schemaName, s.tableName, s.line])).toEqual([
      [0, 'drop_table', 'public', 'a', 1],
      [1, 'drop_table', null, 'B', 1],
    ]);
  });
});

describe('extractSqlDdl · statements that fail to parse', () => {
  it('counts them per blob, records the line and an error, and keeps going', () => {
    const text = read('postgres/002_changes.sql');
    const r = extractSqlDdl(text);
    expect(r.unparsed).toBe(1);
    const bad = r.statements.find((s) => s.operation === 'unparsed');
    expect(bad.line).toBe(lineOf(text, 'CREATE TABLE broken'));
    expect(typeof bad.detail.error).toBe('string');
    expect(bad.detail.error.length).toBeGreaterThan(0);
    // The statements before and after the broken one are still extracted.
    expect(r.statements.filter((s) => s.operation !== 'unparsed')).toHaveLength(10);
  });

  it('never throws on hostile or truncated input', () => {
    for (const text of [
      '',
      ';;;',
      'CREATE TABLE',
      'CREATE TABLE t (',
      "CREATE TABLE t (a int DEFAULT 'unterminated",
      'ALTER TABLE t ADD CONSTRAINT',
      'CREATE TABLE t (a int); /* unterminated comment',
      'DROP TABLE ;',
      '$$ unterminated dollar',
      '\u0000￿ CREATE TABLE ((( )))',
    ]) {
      expect(() => extractSqlDdl(text)).not.toThrow();
    }
    const r = extractSqlDdl('CREATE TABLE t (\nCREATE TABLE u (id int);');
    expect(r.unparsed).toBeGreaterThanOrEqual(1);
  });

  it('counts CREATE TABLE ... AS SELECT as not parsed (no column list to read)', () => {
    const r = extractSqlDdl('CREATE TABLE copy AS SELECT * FROM users;\nCREATE TABLE ok (id int);\n');
    expect(r.unparsed).toBe(1);
    expect(ops(r)).toEqual(['unparsed:copy', 'create_table:ok']);
    expect(r.statements[1].line).toBe(2);
  });
});
