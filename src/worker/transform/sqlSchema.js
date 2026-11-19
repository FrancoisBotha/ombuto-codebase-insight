// Effective SQL schema of a commit (CDIAG-002, FR-107): replays the commit's
// raw_sql_statement rows (src/worker/parse/sqlDdl.js) and returns the tables,
// columns and resolved foreign keys that result. The Transform stage writes
// them to metric_sql_table, metric_sql_column and metric_sql_relation.
//
// Replay rules (best effort, epic 17 §10):
//   - Order: path (code-unit order, so 001_init.sql runs before 002_x.sql),
//     then line, then ordinal. All SQL files of the commit form one schema.
//   - Names match case-insensitively, by bare table name; schema qualifiers
//     are kept for display only (`public.users` and `users` are one table).
//   - create_table replaces an existing table of that name, except with
//     IF NOT EXISTS, which keeps the existing one. drop_table removes it;
//     foreign keys that pointed at it stay and become unresolved.
//   - rename_table moves the table and repoints foreign keys that named the
//     old name. rename_column renames in place (position kept) and follows
//     into the table's constraints and other tables' foreign keys.
//   - drop_column removes the column and every constraint of its table that
//     uses it. add_column appends (MySQL FIRST / AFTER are not applied).
//   - alter_column changes the type and / or NOT NULL; a full redefinition
//     (MySQL MODIFY / CHANGE) replaces type and NOT NULL and adds the
//     definition's inline PRIMARY KEY / UNIQUE / REFERENCES.
//   - add_constraint adds; a new primary key replaces the old one.
//     drop_constraint removes by name, falling back to Postgres default names
//     (<table>_pkey, <table>_<cols>_key, <table>_<cols>_fkey); MySQL
//     DROP PRIMARY KEY / DROP FOREIGN KEY say the kind.
//   - Statements about a table that does not exist (yet) change nothing.
//
// Derived flags: is_primary_key = the column is in the primary key;
// is_unique = a single-column UNIQUE constraint covers it; is_not_null =
// declared NOT NULL or in the primary key.
//
// A foreign key is resolved when its target table exists at the end and the
// target columns exist there; REFERENCES without columns targets the primary
// key. Unresolved keys keep the target as written and are counted.
//
// Pointers: a table row points at the statement that last created or renamed
// it; a column row at the last statement that defined or changed the column
// itself (create_table, add_column, alter_column, rename_column); a relation
// row at the statement that declared the foreign key. `line` is that
// statement's line, or for a column or key inside CREATE TABLE its own line.

const lower = (s) => String(s ?? '').toLowerCase();
const comparePath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * @typedef {{id: number, path: string, line: number, ordinal: number, operation: string,
 *            schemaName: string|null, tableName: string|null, detail: object}} SqlStatement
 */

/**
 * Replays statements into the effective schema. Pure; never throws on odd
 * input (statements it cannot apply are skipped).
 *
 * @param {SqlStatement[]} statements
 * @returns {{tables: Array<object>, columns: Array<object>, relations: Array<object>,
 *            stats: {statements: number, unparsed: number, tables: number, columns: number,
 *                    relations: number, unresolvedRelations: number}}}
 */
export function replaySqlSchema(statements) {
  const ordered = [...(statements ?? [])].sort(
    (a, b) => comparePath(a.path, b.path) || a.line - b.line || a.ordinal - b.ordinal || a.id - b.id,
  );
  /** lower(name) → table state */
  const tables = new Map();
  let unparsed = 0;

  for (const s of ordered) {
    if (s.operation === 'unparsed') {
      unparsed++;
      continue;
    }
    try {
      apply(tables, s);
    } catch {
      // A statement with an unexpected detail shape changes nothing.
    }
  }
  return output(tables, ordered.length, unparsed);
}

function pointer(s, line = s.line) {
  return { path: s.path, line: line ?? s.line, statementId: s.id };
}

function newColumn(def, s, line) {
  return { name: def.name, type: def.type ?? null, notNull: Boolean(def.notNull), ...pointer(s, line) };
}

/** Inline PRIMARY KEY / UNIQUE / REFERENCES of a column definition as table constraints. */
function inlineConstraints(def, s, line) {
  const out = [];
  if (def.primaryKey) out.push({ name: null, kind: 'primary_key', columns: [def.name], references: null, ...pointer(s, line) });
  if (def.unique) out.push({ name: null, kind: 'unique', columns: [def.name], references: null, ...pointer(s, line) });
  if (def.references) {
    out.push({
      name: def.references.name ?? null,
      kind: 'foreign_key',
      columns: [def.name],
      references: { schema: def.references.schema ?? null, table: def.references.table, columns: def.references.columns ?? null },
      ...pointer(s, line),
    });
  }
  return out;
}

function addConstraint(table, c) {
  if (c.kind === 'primary_key') table.constraints = table.constraints.filter((x) => x.kind !== 'primary_key');
  table.constraints.push(c);
}

function columnIndex(table, name) {
  const key = lower(name);
  return table.columns.findIndex((c) => lower(c.name) === key);
}

function defaultConstraintName(table, c) {
  const t = lower(table.name);
  const cols = c.columns.map(lower).join('_');
  if (c.kind === 'primary_key') return `${t}_pkey`;
  if (c.kind === 'unique') return `${t}_${cols}_key`;
  return `${t}_${cols}_fkey`;
}

function apply(tables, s) {
  const key = lower(s.tableName);
  const table = tables.get(key);
  const d = s.detail ?? {};
  switch (s.operation) {
    case 'create_table': {
      if (table && d.ifNotExists) return;
      const t = { name: s.tableName, schema: s.schemaName ?? null, ...pointer(s), columns: [], constraints: [] };
      for (const def of d.columns ?? []) {
        if (columnIndex(t, def.name) !== -1) continue;
        t.columns.push(newColumn(def, s, def.line));
        for (const c of inlineConstraints(def, s, def.line)) addConstraint(t, c);
      }
      for (const c of d.constraints ?? []) addConstraint(t, { ...c, ...pointer(s, c.line) });
      tables.set(key, t);
      return;
    }
    case 'drop_table':
      tables.delete(key);
      return;
    case 'rename_table': {
      if (!table || !d.to?.table) return;
      const toKey = lower(d.to.table);
      tables.delete(key);
      table.name = d.to.table;
      table.schema = d.to.schema ?? table.schema;
      Object.assign(table, pointer(s));
      tables.set(toKey, table);
      for (const t of tables.values()) {
        for (const c of t.constraints) {
          if (c.kind === 'foreign_key' && lower(c.references.table) === key) c.references = { ...c.references, table: d.to.table };
        }
      }
      return;
    }
    default:
      break;
  }
  if (!table) return;
  switch (s.operation) {
    case 'add_column': {
      const def = d.column;
      if (!def || columnIndex(table, def.name) !== -1) return;
      table.columns.push(newColumn(def, s));
      for (const c of inlineConstraints(def, s)) addConstraint(table, c);
      return;
    }
    case 'drop_column': {
      const idx = columnIndex(table, d.column);
      if (idx === -1) return;
      table.columns.splice(idx, 1);
      const gone = lower(d.column);
      table.constraints = table.constraints.filter((c) => !c.columns.some((col) => lower(col) === gone));
      return;
    }
    case 'alter_column': {
      const idx = columnIndex(table, d.column);
      if (idx === -1) return;
      const col = table.columns[idx];
      if (d.definition) {
        col.type = d.definition.type ?? null;
        col.notNull = Boolean(d.definition.notNull);
        for (const c of inlineConstraints({ ...d.definition, name: col.name }, s)) addConstraint(table, c);
      } else {
        if (d.type !== undefined) col.type = d.type;
        if (d.notNull !== undefined) col.notNull = Boolean(d.notNull);
      }
      Object.assign(col, pointer(s));
      return;
    }
    case 'rename_column': {
      const idx = columnIndex(table, d.from);
      if (idx === -1 || !d.to) return;
      const from = lower(d.from);
      const col = table.columns[idx];
      col.name = d.to;
      Object.assign(col, pointer(s));
      for (const c of table.constraints) c.columns = c.columns.map((x) => (lower(x) === from ? d.to : x));
      for (const t of tables.values()) {
        for (const c of t.constraints) {
          if (c.kind === 'foreign_key' && lower(c.references.table) === lower(table.name) && c.references.columns) {
            c.references = { ...c.references, columns: c.references.columns.map((x) => (lower(x) === from ? d.to : x)) };
          }
        }
      }
      return;
    }
    case 'add_constraint':
      if (d.constraint) addConstraint(table, { ...d.constraint, ...pointer(s) });
      return;
    case 'drop_constraint': {
      const name = d.name ? lower(d.name) : null;
      const kindOk = (c) => !d.kind || c.kind === d.kind;
      if (name === null) {
        table.constraints = table.constraints.filter((c) => !kindOk(c));
        return;
      }
      const byName = table.constraints.filter((c) => kindOk(c) && c.name && lower(c.name) === name);
      const victims = byName.length > 0 ? byName : table.constraints.filter((c) => kindOk(c) && !c.name && defaultConstraintName(table, c) === name);
      table.constraints = table.constraints.filter((c) => !victims.includes(c));
      return;
    }
    default:
      return;
  }
}

function output(tables, statementCount, unparsed) {
  const sorted = [...tables.values()].sort((a, b) => comparePath(lower(a.name), lower(b.name)) || comparePath(a.name, b.name));
  const outTables = [];
  const outColumns = [];
  const outRelations = [];
  let unresolved = 0;

  for (const t of sorted) {
    outTables.push({ name: t.name, schema: t.schema, path: t.path, line: t.line, statementId: t.statementId });
    const pk = t.constraints.find((c) => c.kind === 'primary_key');
    const pkCols = new Set((pk?.columns ?? []).map(lower));
    const uniqueCols = new Set(t.constraints.filter((c) => c.kind === 'unique' && c.columns.length === 1).map((c) => lower(c.columns[0])));
    t.columns.forEach((c, i) => {
      const isPk = pkCols.has(lower(c.name));
      outColumns.push({
        tableName: t.name,
        name: c.name,
        position: i + 1,
        type: c.type,
        isPrimaryKey: isPk,
        isUnique: uniqueCols.has(lower(c.name)),
        isNotNull: c.notNull || isPk,
        path: c.path,
        line: c.line,
        statementId: c.statementId,
      });
    });
  }
  for (const t of sorted) {
    for (const c of t.constraints) {
      if (c.kind !== 'foreign_key') continue;
      const target = tables.get(lower(c.references.table));
      let toColumns = c.references.columns ?? null;
      let resolved = false;
      if (target) {
        if (!toColumns) toColumns = target.constraints.find((x) => x.kind === 'primary_key')?.columns ?? null;
        resolved =
          Array.isArray(toColumns) &&
          toColumns.length === c.columns.length &&
          toColumns.every((col) => columnIndex(target, col) !== -1);
        if (resolved) toColumns = toColumns.map((col) => target.columns[columnIndex(target, col)].name);
      }
      if (!resolved) unresolved++;
      outRelations.push({
        relationId: outRelations.length + 1,
        name: c.name ?? null,
        fromTable: t.name,
        fromColumns: [...c.columns],
        toTable: target && resolved ? target.name : c.references.table,
        toColumns: toColumns ? [...toColumns] : null,
        isResolved: resolved,
        path: c.path,
        line: c.line,
        statementId: c.statementId,
      });
    }
  }
  return {
    tables: outTables,
    columns: outColumns,
    relations: outRelations,
    stats: {
      statements: statementCount,
      unparsed,
      tables: outTables.length,
      columns: outColumns.length,
      relations: outRelations.length,
      unresolvedRelations: unresolved,
    },
  };
}

/**
 * Reads the commit's SQL statements (raw_sql_statement through
 * raw_tree_entry) and replays them. Files under generated or vendored paths
 * (`isExcludedPath`) are left out of the schema.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, isExcludedPath?: (path: string) => boolean}} opts
 */
export function loadSqlSchema(db, { commitSha, isExcludedPath = () => false }) {
  const rows = db
    .prepare(
      `SELECT t.path, s.id, s.ordinal, s.line, s.operation, s.schema_name, s.table_name, s.detail
       FROM raw_tree_entry t
       JOIN raw_sql_statement s ON s.blob_sha = t.blob_sha
       WHERE t.commit_sha = ?
       ORDER BY t.path, s.line, s.ordinal`,
    )
    .all(commitSha);
  const statements = [];
  for (const r of rows) {
    if (isExcludedPath(r.path)) continue;
    let detail = {};
    try {
      detail = JSON.parse(r.detail) ?? {};
    } catch {
      detail = {};
    }
    statements.push({
      id: r.id,
      path: r.path,
      line: r.line,
      ordinal: r.ordinal,
      operation: r.operation,
      schemaName: r.schema_name,
      tableName: r.table_name,
      detail,
    });
  }
  return replaySqlSchema(statements);
}
