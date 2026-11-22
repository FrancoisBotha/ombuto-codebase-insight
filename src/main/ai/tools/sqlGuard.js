// The run_sql statement checks (TOOLS-003, epic 36 §3.3, FR-200, NFR-068).
//
// checkSql(db, sql, opts) decides, without running the query, whether run_sql
// may run it. It accepts one read-only SELECT, or one of the read pragmas,
// and answers { ok: true } or { ok: false, reason } with a plain reason:
// 1. load_extension and table-valued pragma functions are refused by name.
// 2. PRAGMA: only READ_PRAGMAS, in the form PRAGMA name(arg), with no schema
//    name and no `=`; the argument must be a Schema.ddl table (or index, for
//    index_info) in an enabled scope.
// 3. better-sqlite3's prepare must accept it, which refuses more than one
//    statement, and the statement must have stmt.reader and stmt.readonly.
//    That refuses INSERT, UPDATE, DELETE, REPLACE, upserts, CREATE, DROP,
//    ALTER, ATTACH, DETACH, VACUUM, REINDEX, ANALYZE, write pragmas,
//    transactions and DML in CTEs.
// 4. Every table the query names must be in Schema.ddl or be sqlite_schema,
//    and its scope (schemaCatalog.scopeOfTable) must be on; a refusal names
//    the table. EXPLAIN confirms that every b-tree the statement opens
//    belongs to such a table in the main database.
// 5. A masked column (maskedColumns.js) can't be named, and a query over its
//    table can't be a compound SELECT or use SELECT * in a subquery, so the
//    column only ever leaves as a plain result column, which is masked.
//
// The connection is the tools' read-only one; nothing here executes the
// statement (EXPLAIN lists its program without running it).
import { CATALOG_TABLES } from './schemaCatalog.js';
import { MASKED_COLUMNS } from './maskedColumns.js';

/** The pragmas run_sql allows (read-only, schema introspection only). */
export const READ_PRAGMAS = Object.freeze(['table_info', 'table_xinfo', 'index_list', 'index_info', 'foreign_key_list']);

const TEMP_SCHEMAS = new Set(['temp', 'temporary', 'sqlite_temp_schema', 'sqlite_temp_master']);
const COMPOUND = new Set(['union', 'intersect', 'except']);
const SELECT_LIST_START = new Set(['select', 'distinct', 'all', ',', '.']);

/**
 * Splits SQL into tokens, dropping comments and whitespace:
 *   { type: 'word', value }   bare words (keywords and identifiers), as written
 *   { type: 'ident', value }  "quoted", [bracketed] or `backticked` identifiers
 *   { type: 'string', value } '...' literals (and x'..' blobs, as word + string)
 *   { type: 'punct', value }  one character: ( ) ; . , = * and the rest
 *
 * @param {string} sql
 * @returns {Array<{type: string, value: string}>}
 */
export function tokenize(sql) {
  const tokens = [];
  const s = String(sql);
  let i = 0;
  const quoted = (close, type) => {
    let out = '';
    i += 1;
    while (i < s.length) {
      if (s[i] === close) {
        if (close !== ']' && s[i + 1] === close) {
          out += close;
          i += 2;
          continue;
        }
        i += 1;
        break;
      }
      out += s[i];
      i += 1;
    }
    tokens.push({ type, value: out });
  };
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      i += 1;
    } else if (c === '-' && s[i + 1] === '-') {
      const nl = s.indexOf('\n', i);
      i = nl === -1 ? s.length : nl + 1;
    } else if (c === '/' && s[i + 1] === '*') {
      const end = s.indexOf('*/', i + 2);
      i = end === -1 ? s.length : end + 2;
    } else if (c === "'") {
      quoted("'", 'string');
    } else if (c === '"') {
      quoted('"', 'ident');
    } else if (c === '`') {
      quoted('`', 'ident');
    } else if (c === '[') {
      quoted(']', 'ident');
    } else if (/[A-Za-z_\u0080-￿]/.test(c)) {
      let j = i + 1;
      while (j < s.length && /[A-Za-z0-9_$\u0080-￿]/.test(s[j])) j += 1;
      tokens.push({ type: 'word', value: s.slice(i, j) });
      i = j;
    } else if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < s.length && /[0-9A-Za-z_.]/.test(s[j])) j += 1;
      tokens.push({ type: 'number', value: s.slice(i, j) });
      i = j;
    } else {
      tokens.push({ type: 'punct', value: c });
      i += 1;
    }
  }
  return tokens;
}

const isName = (t) => t && (t.type === 'word' || t.type === 'ident');
const lower = (t) => t.value.toLowerCase();

function rejected(reason) {
  return { ok: false, reason };
}

/** Checks one table name against Schema.ddl and the scopes; null when it may be read. */
function tableProblem(name, { catalog, scopes }) {
  const t = name.toLowerCase();
  if (CATALOG_TABLES.includes(t)) return null;
  const entry = catalog.tables.get(t);
  if (!entry) return `table ${name} is not in Schema.ddl; run_sql reads only the Schema.ddl tables and sqlite_schema`;
  if (!scopes.has(entry.scope)) return `table ${entry.table} needs the ${entry.scope} scope, which is turned off in Settings`;
  return null;
}

function checkPragma(tokens, ctx) {
  const name = tokens[1];
  if (!isName(name)) return rejected('PRAGMA needs a name');
  if (tokens[2]?.value === '.') return rejected('PRAGMA with a schema name is not allowed; run_sql reads the main database only');
  const pragma = lower(name);
  if (!READ_PRAGMAS.includes(pragma)) {
    return rejected(`PRAGMA ${name.value} is not allowed; run_sql allows only PRAGMA ${READ_PRAGMAS.join(', ')}`);
  }
  const [open, arg, close, ...rest] = tokens.slice(2);
  const tail = rest.filter((t) => t.value !== ';');
  if (open?.value !== '(' || !(isName(arg) || arg?.type === 'string') || close?.value !== ')' || tail.length > 0) {
    return rejected(`PRAGMA ${pragma} must be written PRAGMA ${pragma}(table_name)`);
  }
  let table = arg.value;
  if (pragma === 'index_info') {
    const of = ctx.catalog.indexes.get(arg.value.toLowerCase());
    if (!of) return rejected(`index ${arg.value} is not in Schema.ddl`);
    table = of;
  }
  const problem = tableProblem(table, ctx);
  return problem ? rejected(problem) : null;
}

/** b-tree root page → table name, for the EXPLAIN check. */
function rootPages(db) {
  const pages = new Map([[1, 'sqlite_schema']]);
  for (const r of db.prepare("SELECT tbl_name, rootpage FROM sqlite_schema WHERE rootpage > 0").all()) pages.set(r.rootpage, r.tbl_name);
  return pages;
}

function checkProgram(db, sql, params, ctx) {
  let program;
  try {
    program = db.prepare(`EXPLAIN ${sql}`).all(params);
  } catch (err) {
    return rejected(`the statement can't be checked: ${err?.message ?? String(err)} (only the @commit parameter is supported)`);
  }
  const pages = rootPages(db);
  for (const op of program) {
    if (op.opcode === 'OpenWrite') return rejected('run_sql runs read-only statements only');
    if (op.opcode === 'OpenRead' || op.opcode === 'ReopenIdx') {
      if (op.p3 !== 0) return rejected('run_sql reads the main database only, not temp or attached databases');
      const table = pages.get(op.p2);
      if (table === undefined) return rejected('the statement reads a table run_sql does not know');
      const problem = tableProblem(table, ctx);
      if (problem) return rejected(problem);
    }
  }
  return null;
}

function checkMasked(tokens, named) {
  for (const { table, column } of MASKED_COLUMNS) {
    if (!named.has(table)) continue;
    if (tokens.some((t) => isName(t) && lower(t) === column)) {
      return rejected(`column ${table}.${column} is masked; it can't be named in a query (SELECT * shows it as [masked])`);
    }
    if (tokens.some((t) => t.type === 'word' && COMPOUND.has(lower(t)))) {
      return rejected(`compound SELECTs (UNION, INTERSECT, EXCEPT) over ${table} are not allowed, because ${table}.${column} is masked`);
    }
    let depth = 0;
    for (let k = 0; k < tokens.length; k += 1) {
      const t = tokens[k];
      if (t.value === '(' && t.type === 'punct') depth += 1;
      else if (t.value === ')' && t.type === 'punct') depth -= 1;
      else if (t.type === 'punct' && t.value === '*' && depth > 0) {
        const prev = tokens[k - 1];
        if (prev && SELECT_LIST_START.has(prev.value.toLowerCase())) {
          return rejected(`SELECT * inside a subquery over ${table} is not allowed, because ${table}.${column} is masked; name the columns`);
        }
      }
    }
  }
  return null;
}

/**
 * Decides whether run_sql may run `sql`.
 *
 * @param {import('better-sqlite3').Database} db  the tools' read-only connection
 * @param {string} sql
 * @param {{catalog: ReturnType<import('./schemaCatalog.js').loadSchemaCatalog>, scopes: Set<string>, commit?: string|null}} ctx
 * @returns {{ok: true, kind: 'select'|'pragma', tables: string[]} | {ok: false, reason: string}}
 */
export function checkSql(db, sql, ctx) {
  if (typeof sql !== 'string' || sql.trim() === '') return rejected('the SQL is empty');
  const tokens = tokenize(sql);
  if (tokens.length === 0) return rejected('the SQL is empty');
  if (tokens.some((t) => isName(t) && lower(t) === 'load_extension')) return rejected('load_extension is not allowed');
  const pragmaFn = tokens.find((t) => isName(t) && /^pragma_/i.test(t.value));
  if (pragmaFn) return rejected(`table-valued pragma functions such as ${pragmaFn.value} are not allowed; use PRAGMA table_info(table_name)`);

  const kind = tokens[0].type === 'word' && lower(tokens[0]) === 'pragma' ? 'pragma' : 'select';
  if (kind === 'pragma') {
    const problem = checkPragma(tokens, ctx);
    if (problem) return problem;
  }

  // Tables the query names, against Schema.ddl and the scopes.
  const live = new Set(
    db
      .prepare("SELECT lower(name) AS name FROM sqlite_schema WHERE type IN ('table', 'view')")
      .all()
      .map((r) => r.name),
  );
  const named = new Set();
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (!isName(t)) continue;
    const name = lower(t);
    if (TEMP_SCHEMAS.has(name) && (tokens[k + 1]?.value === '.' || name.startsWith('sqlite_'))) {
      return rejected('run_sql reads the main database only, not temp or attached databases');
    }
    if (CATALOG_TABLES.includes(name)) {
      named.add(name);
      continue;
    }
    if (ctx.catalog.tables.has(name) || live.has(name)) {
      const problem = tableProblem(t.value, ctx);
      if (problem) return rejected(problem);
      named.add(name);
    }
  }

  let stmt;
  try {
    stmt = db.prepare(sql);
  } catch (err) {
    const msg = err?.message ?? String(err);
    if (/more than one statement/i.test(msg)) return rejected('run_sql accepts one statement only');
    if (/syntax error|incomplete input/i.test(msg)) return rejected(`syntax error: ${msg}`);
    return rejected(`SQL error: ${msg}`);
  }
  if (stmt.reader !== true || stmt.readonly !== true) {
    return rejected(`run_sql runs one read-only SELECT (or PRAGMA ${READ_PRAGMAS.join(', ')}) only; this statement would change the database or returns no rows`);
  }

  const masked = checkMasked(tokens, named);
  if (masked) return masked;

  if (kind === 'select') {
    const problem = checkProgram(db, sql, { commit: ctx.commit ?? null }, ctx);
    if (problem) return problem;
  }
  return { ok: true, kind, tables: [...named] };
}
