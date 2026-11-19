// Effective-schema replay (CDIAG-002, FR-107): the SQL statements of a commit
// replayed in path then line order into tables, columns and resolved foreign
// keys, each pointing at the statement that last defined it. Fixtures:
// tests/fixtures/sql/{postgres,sqlite,mysql} (an initial schema plus a
// migration that adds, drops and alters columns and constraints, and drops a
// table).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractSqlDdl } from '../../../../src/worker/parse/sqlDdl.js';
import { replaySqlSchema } from '../../../../src/worker/transform/sqlSchema.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/sql');
const read = (rel) => fs.readFileSync(path.join(FIXTURES, rel), 'utf8');

/** Extracts each file and numbers its statements like raw_sql_statement ids. */
function statementsOf(files) {
  let id = 0;
  const out = [];
  for (const [p, text] of files) {
    for (const s of extractSqlDdl(text).statements) out.push({ id: ++id, path: p, ...s });
  }
  return out;
}

function lineOf(text, needle) {
  const idx = text.split('\n').findIndex((l) => l.includes(needle));
  if (idx === -1) throw new Error(`no line containing ${JSON.stringify(needle)}`);
  return idx + 1;
}

const tableNames = (r) => r.tables.map((t) => t.name);
const columnsOf = (r, table) =>
  r.columns
    .filter((c) => c.tableName === table)
    .map((c) => [c.name, c.type, c.isPrimaryKey, c.isUnique, c.isNotNull]);
const relationsOf = (r) => r.relations.map((x) => [x.fromTable, x.fromColumns, x.toTable, x.toColumns, x.isResolved]);
const stmt = (statements, pred) => {
  const s = statements.find(pred);
  if (!s) throw new Error('statement not found');
  return s;
};

describe('replaySqlSchema · Postgres migrations', () => {
  const init = read('postgres/001_init.sql');
  const changes = read('postgres/002_changes.sql');
  const files = [
    ['db/migrations/001_init.sql', init],
    ['db/migrations/002_changes.sql', changes],
  ];
  const statements = statementsOf(files);
  const r = replaySqlSchema(statements);

  it('keeps the tables that survive, without the dropped one', () => {
    expect(tableNames(r)).toEqual(['organisations', 'projects', 'users']);
    expect(r.tables.find((t) => t.name === 'organisations').schema).toBe('public');
  });

  it('applies added, dropped, altered and renamed columns and dropped / added constraints', () => {
    expect(columnsOf(r, 'users')).toEqual([
      ['id', 'uuid', true, false, true],
      ['org_id', 'integer', false, false, true],
      ['email', 'character varying(255)', false, false, true],
      ['handle', 'varchar(50)', false, true, true],
      ['tags', 'text[]', false, false, false],
      ['updated_at', 'timestamptz', false, false, false],
    ]);
    expect(columnsOf(r, 'organisations')).toEqual([
      ['id', 'serial', true, false, true],
      ['name', 'text', false, true, true],
      ['created_at', 'timestamp with time zone', false, false, true],
    ]);
    expect(r.columns.filter((c) => c.tableName === 'users').map((c) => c.position)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('resolves foreign keys (table-level, ALTER ADD CONSTRAINT) and drops those of a dropped table', () => {
    expect(relationsOf(r)).toEqual([
      ['projects', ['owner_id'], 'users', ['id'], true],
      ['users', ['org_id'], 'organisations', ['id'], true],
    ]);
    expect(r.relations.map((x) => x.name)).toEqual(['projects_owner_fk', 'users_org_fk']);
    expect(r.relations.map((x) => x.relationId)).toEqual([1, 2]);
  });

  it('points every row at the statement that last defined it', () => {
    const users = r.tables.find((t) => t.name === 'users');
    const createUsers = stmt(statements, (s) => s.operation === 'create_table' && s.tableName === 'users');
    expect(users).toMatchObject({ path: 'db/migrations/001_init.sql', line: createUsers.line, statementId: createUsers.id });

    const handle = r.columns.find((c) => c.tableName === 'users' && c.name === 'handle');
    const rename = stmt(statements, (s) => s.operation === 'rename_column');
    expect(handle).toMatchObject({ path: 'db/migrations/002_changes.sql', line: lineOf(changes, 'RENAME COLUMN'), statementId: rename.id });

    const email = r.columns.find((c) => c.tableName === 'users' && c.name === 'email');
    expect(email).toMatchObject({ path: 'db/migrations/001_init.sql', line: lineOf(init, 'email character varying'), statementId: createUsers.id });

    const fk = r.relations.find((x) => x.name === 'projects_owner_fk');
    const addFk = stmt(statements, (s) => s.operation === 'add_constraint' && s.tableName === 'projects');
    expect(fk).toMatchObject({ path: 'db/migrations/002_changes.sql', line: addFk.line, statementId: addFk.id });
  });

  it('counts statements and the ones not parsed', () => {
    expect(r.stats).toMatchObject({ statements: statements.length, unparsed: 1, tables: 3, relations: 2, unresolvedRelations: 0 });
  });

  it('replays in path then line order whatever order the statements arrive in', () => {
    const shuffled = [...statements].reverse();
    expect(replaySqlSchema(shuffled)).toEqual(r);
    // Swapping the paths' sort order runs the migration first: the table it
    // alters does not exist yet, so the initial schema wins untouched.
    const swapped = statementsOf([
      ['db/b_init.sql', init],
      ['db/a_changes.sql', changes],
    ]);
    const s = replaySqlSchema(swapped);
    expect(tableNames(s)).toEqual(['audit_log', 'organisations', 'projects', 'users']);
    expect(columnsOf(s, 'users').map((c) => c[0])).toEqual(['id', 'org_id', 'email', 'nickname', 'legacy_code', 'tags']);
  });
});

describe('replaySqlSchema · SQLite migrations', () => {
  const statements = statementsOf([
    ['migrations/001_init.sql', read('sqlite/001_init.sql')],
    ['migrations/002_rebuild.sql', read('sqlite/002_rebuild.sql')],
  ]);
  const r = replaySqlSchema(statements);

  it('applies the rebuild pattern and drops tags', () => {
    expect(tableNames(r)).toEqual(['authors', 'books']);
    expect(columnsOf(r, 'authors')).toEqual([
      ['id', 'INTEGER', true, false, true],
      ['name', 'TEXT', false, true, true],
      ['bio', 'TEXT', false, false, false],
    ]);
    expect(columnsOf(r, 'books')).toEqual([
      ['id', 'INTEGER', true, false, true],
      ['author_id', 'INTEGER', false, false, true],
      ['name', 'TEXT', false, false, true],
      ['isbn', 'TEXT', false, true, false],
      ['published_at', 'INTEGER', false, false, false],
    ]);
    const renamed = stmt(statements, (s) => s.operation === 'rename_table');
    expect(r.tables.find((t) => t.name === 'authors').statementId).toBe(renamed.id);
  });

  it('keeps the column-level foreign key resolved to the rebuilt table', () => {
    expect(relationsOf(r)).toEqual([['books', ['author_id'], 'authors', ['id'], true]]);
    expect(r.stats.unparsed).toBe(0);
  });
});

describe('replaySqlSchema · MySQL migrations', () => {
  const statements = statementsOf([
    ['sql/001_init.sql', read('mysql/001_init.sql')],
    ['sql/002_changes.sql', read('mysql/002_changes.sql')],
  ]);
  const r = replaySqlSchema(statements);

  it('applies MODIFY, CHANGE, ADD COLUMN, RENAME TABLE and DROP TABLE', () => {
    expect(tableNames(r)).toEqual(['customers', 'purchase_orders']);
    expect(columnsOf(r, 'purchase_orders')).toEqual([
      ['id', 'bigint', true, false, true],
      ['customer_id', 'int(11) unsigned', false, false, true],
      ['note', 'varchar(500)', false, false, true],
      ['amount', 'decimal(12,2)', false, false, true],
      ['shipped_at', 'datetime', false, false, false],
    ]);
    expect(columnsOf(r, 'customers')).toEqual([
      ['id', 'int(11) unsigned', true, false, true],
      ['email', 'varchar(191)', false, true, true],
      ['status', "enum('active','closed')", false, false, true],
      ['created_at', 'timestamp', false, false, true],
    ]);
  });

  it('replaces the dropped foreign key with the added one, following the table rename', () => {
    expect(relationsOf(r)).toEqual([['purchase_orders', ['customer_id'], 'customers', ['id'], true]]);
    expect(r.relations[0].name).toBe('fk_orders_customer2');
    expect(r.stats.unparsed).toBe(1);
  });
});

describe('replaySqlSchema · edge cases', () => {
  const run = (text, p = 'a.sql') => replaySqlSchema(statementsOf([[p, text]]));

  it('marks a foreign key to a table that is not in the schema as unresolved', () => {
    const r = run('CREATE TABLE a (id int PRIMARY KEY, b_id int REFERENCES b(id));\n');
    expect(relationsOf(r)).toEqual([['a', ['b_id'], 'b', ['id'], false]]);
    expect(r.stats.unresolvedRelations).toBe(1);
  });

  it("resolves a REFERENCES without columns to the target's primary key", () => {
    const r = run('CREATE TABLE b (code text PRIMARY KEY);\nCREATE TABLE a (b_code text REFERENCES b);\n');
    expect(relationsOf(r)).toEqual([['a', ['b_code'], 'b', ['code'], true]]);
  });

  it('matches names case-insensitively and drops constraints by their Postgres default names', () => {
    const r = run(
      [
        'CREATE TABLE Users (id int PRIMARY KEY, email text UNIQUE, org int REFERENCES orgs(id));',
        'CREATE TABLE orgs (id int PRIMARY KEY);',
        'ALTER TABLE users DROP CONSTRAINT users_email_key;',
        'ALTER TABLE USERS DROP CONSTRAINT users_org_fkey;',
        'ALTER TABLE users DROP CONSTRAINT users_pkey;',
      ].join('\n'),
    );
    expect(columnsOf(r, 'Users')).toEqual([
      // A column-level PRIMARY KEY implies NOT NULL, which outlives the dropped key (as in Postgres).
      ['id', 'int', false, false, true],
      ['email', 'text', false, false, false],
      ['org', 'int', false, false, false],
    ]);
    expect(r.relations).toEqual([]);
  });

  it('dropping a column drops the constraints on it', () => {
    const r = run(
      'CREATE TABLE o (id int PRIMARY KEY);\nCREATE TABLE t (id int, o_id int, CONSTRAINT fk FOREIGN KEY (o_id) REFERENCES o(id));\nALTER TABLE t DROP COLUMN o_id;\n',
    );
    expect(r.relations).toEqual([]);
    expect(columnsOf(r, 't').map((c) => c[0])).toEqual(['id']);
  });

  it('CREATE TABLE IF NOT EXISTS keeps an existing table; a plain CREATE TABLE replaces it', () => {
    const keep = run('CREATE TABLE t (a int);\nCREATE TABLE IF NOT EXISTS t (b int);\n');
    expect(columnsOf(keep, 't').map((c) => c[0])).toEqual(['a']);
    const replace = run('CREATE TABLE t (a int);\nCREATE TABLE t (b int);\n');
    expect(columnsOf(replace, 't').map((c) => c[0])).toEqual(['b']);
    expect(replace.tables[0].line).toBe(2);
  });

  it('ignores changes to tables that do not exist and returns empty output for no statements', () => {
    const r = run('ALTER TABLE ghost ADD COLUMN x int;\nDROP TABLE ghost;\n');
    expect(r.tables).toEqual([]);
    expect(r.columns).toEqual([]);
    expect(replaySqlSchema([])).toEqual({
      tables: [],
      columns: [],
      relations: [],
      stats: { statements: 0, unparsed: 0, tables: 0, columns: 0, relations: 0, unresolvedRelations: 0 },
    });
  });
});
