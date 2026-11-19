// ERD builder (CDIAG-007, FR-112): the effective SQL schema at the commit
// (metric_sql_table / metric_sql_column / metric_sql_relation, written by
// Transform, src/worker/transform/sqlSchema.js) as boxes of column rows.
//
//   box   one per table, id 'table:<lower-case name>', ordered by id; source
//         is the statement that created or last renamed the table; size is
//         the column count.
//   row   one per column in position order: type, flags pk / fk / unique /
//         not_null, source the statement that last defined the column.
//   edge  one per resolved foreign key between two shown tables, row to row
//         (first column of each side), id 'rel:<relation_id>'.
//   notes statements_unparsed (raw_sql_statement 'unparsed' rows in the
//         scope's SQL files) and relations_unresolved (foreign keys whose
//         target is not in the schema).
// Scope: the repo, or a folder (tables whose defining file is inside it).
import { inFolder } from '../diagramContext.js';
import { note, plural, sourceAt, compareStrings } from '../../../shared/diagrams/diagramModel.js';

function parseColumns(text) {
  if (text === null || text === undefined) return [];
  try {
    const v = JSON.parse(text);
    return Array.isArray(v) ? v.filter((c) => typeof c === 'string') : [];
  } catch {
    return [];
  }
}

const boxId = (table) => `table:${table.toLowerCase()}`;
const rowId = (box, column) => `${box}.${column.toLowerCase()}`;

function collect(ctx, scope) {
  const { db, commitSha } = ctx;
  const folder = scope.kind === 'folder' ? scope.path : '';
  const shown = (path) => ctx.isIncluded(path) && inFolder(path, folder);

  const tables = db
    .prepare('SELECT table_name, path, line FROM metric_sql_table WHERE commit_sha = ?')
    .all(commitSha)
    .filter((t) => shown(t.path));
  const boxes = new Map();
  for (const t of tables) {
    const id = boxId(t.table_name);
    if (boxes.has(id)) continue;
    boxes.set(id, { id, label: t.table_name, kind: 'table', stereotype: null, source: sourceAt(t.path, t.line), size: 0, rows: [] });
  }

  const relations = db
    .prepare(
      `SELECT relation_id, constraint_name, from_table, from_columns, to_table, to_columns, is_resolved, path, line
         FROM metric_sql_relation WHERE commit_sha = ? ORDER BY relation_id`,
    )
    .all(commitSha)
    .filter((r) => ctx.isIncluded(r.path) && boxes.has(boxId(r.from_table)));
  const fkColumns = new Set();
  for (const r of relations) for (const c of parseColumns(r.from_columns)) fkColumns.add(rowId(boxId(r.from_table), c));

  const columns = db
    .prepare(
      `SELECT table_name, column_name, position, data_type, is_primary_key, is_unique, is_not_null, path, line
         FROM metric_sql_column WHERE commit_sha = ? ORDER BY table_name, position, column_name`,
    )
    .all(commitSha);
  for (const c of columns) {
    const box = boxes.get(boxId(c.table_name));
    if (!box) continue;
    const id = rowId(box.id, c.column_name);
    const flags = [];
    if (c.is_primary_key) flags.push('pk');
    if (fkColumns.has(id)) flags.push('fk');
    if (c.is_unique) flags.push('unique');
    if (c.is_not_null || c.is_primary_key) flags.push('not_null');
    box.rows.push({ id, label: c.column_name, kind: 'column', type: c.data_type ?? null, visibility: null, flags, source: sourceAt(c.path, c.line) });
  }
  for (const box of boxes.values()) box.size = box.rows.length;

  const edges = [];
  let unresolved = 0;
  for (const r of relations) {
    const from = boxId(r.from_table);
    const to = boxId(r.to_table);
    if (!r.is_resolved || !boxes.has(to)) {
      if (!r.is_resolved) unresolved += 1;
      continue;
    }
    const fromCols = parseColumns(r.from_columns);
    const toCols = parseColumns(r.to_columns);
    edges.push({
      id: `rel:${r.relation_id}`,
      from,
      to,
      kind: 'foreign_key',
      label: r.constraint_name ?? null,
      fromRow: fromCols.length > 0 ? rowId(from, fromCols[0]) : null,
      toRow: toCols.length > 0 ? rowId(to, toCols[0]) : null,
      source: sourceAt(r.path, r.line),
      attrs: { fromColumns: fromCols, toColumns: toCols },
    });
  }

  const unparsed = db
    .prepare(
      `SELECT t.path FROM raw_tree_entry t JOIN raw_sql_statement s ON s.blob_sha = t.blob_sha
        WHERE t.commit_sha = ? AND s.operation = 'unparsed'`,
    )
    .all(commitSha)
    .filter((r) => shown(r.path) && !ctx.isGenerated(r.path)).length;

  const elements = [...boxes.values()].sort((a, b) => compareStrings(a.id, b.id));
  const files = new Set(elements.map((b) => b.source.path)).size;
  const columnCount = elements.reduce((n, b) => n + b.rows.length, 0);
  return {
    title: 'Database schema',
    source: plural(files, '.sql file'),
    elements,
    edges,
    notes: [
      note('statements_unparsed', unparsed, `${plural(unparsed, 'statement')} not parsed`),
      note('relations_unresolved', unresolved, `${plural(unresolved, 'foreign key')} unresolved`),
    ],
    counts: { tables: elements.length, columns: columnCount, relations: edges.length, unparsed },
  };
}

export const erdBuilder = {
  collect,
  /** One ERD card when the repo has SQL tables. */
  cards(ctx) {
    const scope = { kind: 'repo', path: null };
    const c = collect(ctx, scope);
    if (c.elements.length === 0) return [];
    return [{ type: 'erd', scope, title: c.title, source: c.source, counts: c.counts }];
  },
};
