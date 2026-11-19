// SQL DDL extraction for the ERD (CDIAG-002, FR-106, epic 17 §3).
//
// Reads the table DDL of one SQL blob: CREATE TABLE (columns with name, type,
// primary key, unique, not null; column-level and table-level PRIMARY KEY,
// UNIQUE and FOREIGN KEY constraints), ALTER TABLE (add / drop / alter /
// rename column, add / drop constraint, rename table), RENAME TABLE and
// DROP TABLE. Extract files stores the result in raw_sql_statement; the
// Transform stage replays it into the effective schema
// (src/worker/transform/sqlSchema.js).
//
// Why not the tree-sitter SQL grammar: the vendored DerekStride grammar
// (src/worker/parse/languages/sql.js) turns very common DDL into ERROR nodes,
// among them `CONSTRAINT name FOREIGN KEY ...` inside CREATE TABLE, MySQL
// column options (COLLATE, ON UPDATE) and multi-table DROP TABLE. A file
// with one such statement would lose its whole schema. This module is a small
// dialect-tolerant tokenizer and recursive-descent reader for the DDL subset
// above (Postgres, SQLite and MySQL first, epic 17 §10), so one statement it
// cannot read costs only that statement.
//
// Statements:
//   - Split on `;` outside strings, quoted identifiers and comments. `$tag$`
//     dollar quotes (Postgres bodies) are strings. Inside CREATE TRIGGER /
//     FUNCTION / PROCEDURE / EVENT, `;` between BEGIN and END does not split.
//     A MySQL `DELIMITER x` line switches the terminator until the next
//     DELIMITER line.
//   - Only CREATE TABLE, ALTER TABLE, RENAME TABLE and DROP TABLE are read.
//     Everything else (INSERT, CREATE INDEX / VIEW / VIRTUAL TABLE, PRAGMA,
//     SET ...) is ignored and not counted. ALTER TABLE actions that do not
//     change tables, columns or keys (OWNER TO, SET DEFAULT, ADD INDEX ...)
//     are ignored too.
//   - A table statement this module cannot read (truncated, malformed, or a
//     form with no column list such as CREATE TABLE ... AS SELECT / LIKE)
//     becomes one `unparsed` row with the error, and is counted. Never throws.
//
// Output rows, in document order. `ordinal` numbers the rows of the blob
// from 0; an ALTER TABLE with several actions and a multi-table DROP TABLE
// produce one row per action / table, each with its own ordinal, at the line
// of the action / statement. `line` is 1-based.
//   operation        detail
//   create_table     { ifNotExists, columns: [Column], constraints: [Constraint] }
//   add_column       { column: Column }
//   drop_column      { column: name }
//   alter_column     { column: name, type? , notNull? }      (Postgres / T-SQL ALTER COLUMN)
//                    { column: name, definition: Column }    (MySQL MODIFY / CHANGE: full redefinition)
//   rename_column    { from, to }                            (MySQL CHANGE emits rename_column then alter_column)
//   add_constraint   { constraint: Constraint }
//   drop_constraint  { name, kind }   kind: primary_key | foreign_key | null (by name)
//   rename_table     { to: { schema, table } }
//   drop_table       {}
//   unparsed         { error }
//   Column     { name, type, primaryKey, unique, notNull, line,
//                references: { schema, table, columns, name } | null }
//              `type` is the declared type text with whitespace collapsed
//              (`varchar(255)`, `timestamp with time zone`, `int(11) unsigned`),
//              null when the column has none (SQLite). `notNull` is true for
//              NOT NULL and for column-level PRIMARY KEY. `references.columns`
//              is null when REFERENCES names no columns (the target's key).
//   Constraint { name, kind: primary_key | unique | foreign_key, columns,
//                references: { schema, table, columns } | null, line }
//              CHECK, EXCLUDE and plain MySQL KEY / INDEX entries are skipped.
// Names have their quoting ("x", `x`, [x]) removed and keep their case.
// Schema qualifiers (`public.users`) go to schemaName / references.schema.

const COLUMN_STOP = new Set([
  'NOT', 'NULL', 'PRIMARY', 'UNIQUE', 'REFERENCES', 'DEFAULT', 'CHECK', 'CONSTRAINT', 'COLLATE',
  'GENERATED', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'IDENTITY', 'COMMENT', 'ON', 'AS', 'AFTER', 'FIRST',
  'CHARSET', 'VISIBLE', 'INVISIBLE', 'STORED', 'VIRTUAL', 'USING', 'COLUMN_FORMAT', 'STORAGE', 'KEY',
]);
const TABLE_CONSTRAINT_START = new Set(['CONSTRAINT', 'PRIMARY', 'UNIQUE', 'FOREIGN', 'CHECK', 'EXCLUDE']);
const INDEX_START = new Set(['KEY', 'INDEX', 'FULLTEXT', 'SPATIAL']);
const BLOCK_STATEMENTS = new Set(['TRIGGER', 'FUNCTION', 'PROCEDURE', 'EVENT', 'PACKAGE']);
const END_SUFFIXES = new Set(['IF', 'LOOP', 'WHILE', 'REPEAT', 'FOR']);

class DdlError extends Error {}

// --- tokens -------------------------------------------------------------------

const isIdentStart = (c) => /[A-Za-z_]/.test(c) || c.charCodeAt(0) > 127;
const isIdentPart = (c) => /[A-Za-z0-9_$]/.test(c) || c.charCodeAt(0) > 127;

/**
 * Splits `text` into statements of tokens. Token: { t, v, up?, line, start, end }
 * with t = word | ident (quoted identifier) | string | number | punct | op.
 *
 * @param {string} text
 * @returns {Array<Array<object>>}
 */
export function splitStatements(text) {
  const statements = [];
  let current = [];
  let line = 1;
  let i = 0;
  const n = text.length;
  let delimiter = ';';
  let depth = 0; // BEGIN ... END depth inside a block statement
  let isBlock = null; // null = not decided yet for the current statement
  let afterEnd = false; // the previous word was END (END IF / END LOOP / END CASE)

  const finish = () => {
    if (current.length > 0) statements.push(current);
    current = [];
    depth = 0;
    isBlock = null;
    afterEnd = false;
  };
  const push = (tok) => {
    current.push(tok);
    if (tok.t !== 'word') return;
    if (isBlock === null && current.length >= 2 && current[0].up === 'CREATE') {
      if (BLOCK_STATEMENTS.has(tok.up)) isBlock = true;
      else if (tok.up === 'TABLE' || tok.up === 'VIEW' || tok.up === 'INDEX' || current.length > 8) isBlock = false;
    }
    if (!isBlock) return;
    const wasEnd = afterEnd;
    afterEnd = false;
    if (wasEnd && END_SUFFIXES.has(tok.up)) depth++; // END IF / END LOOP close no BEGIN: undo
    else if (wasEnd && tok.up === 'CASE') return; // END CASE: already closed by END
    else if (tok.up === 'BEGIN' || tok.up === 'CASE') depth++;
    else if (tok.up === 'END' && depth > 0) {
      depth--;
      afterEnd = true;
    }
  };
  const advance = (to) => {
    for (let k = i; k < to; k++) if (text.charCodeAt(k) === 10) line++;
    i = to;
  };
  const atLineStart = (pos) => {
    for (let k = pos - 1; k >= 0; k--) {
      const c = text[k];
      if (c === '\n') return true;
      if (c !== ' ' && c !== '\t' && c !== '\r') return false;
    }
    return true;
  };

  while (i < n) {
    const c = text[i];
    if (c === '\n' || c === ' ' || c === '\t' || c === '\r' || c === '\f' || c === '\v') {
      advance(i + 1);
      continue;
    }
    // MySQL client DELIMITER command (a whole line).
    if ((c === 'D' || c === 'd') && atLineStart(i) && /^delimiter[ \t]+\S/i.test(text.slice(i, i + 12))) {
      const eol = text.indexOf('\n', i);
      const lineText = text.slice(i, eol === -1 ? n : eol);
      finish();
      delimiter = lineText.replace(/^delimiter[ \t]+/i, '').trim().split(/\s+/)[0] || ';';
      advance(eol === -1 ? n : eol);
      continue;
    }
    if (delimiter !== ';' && text.startsWith(delimiter, i)) {
      advance(i + delimiter.length);
      finish();
      continue;
    }
    if (c === '-' && text[i + 1] === '-') {
      const eol = text.indexOf('\n', i);
      advance(eol === -1 ? n : eol);
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const close = text.indexOf('*/', i + 2);
      advance(close === -1 ? n : close + 2);
      continue;
    }
    const start = i;
    const tokLine = line;
    if (c === "'") {
      let k = i + 1;
      while (k < n) {
        if (text[k] === '\\') k += 2;
        else if (text[k] === "'" && text[k + 1] === "'") k += 2;
        else if (text[k] === "'") break;
        else k++;
      }
      advance(Math.min(k + 1, n));
      push({ t: 'string', v: text.slice(start, i), line: tokLine, start, end: i });
      continue;
    }
    if (c === '"' || c === '`') {
      let k = i + 1;
      let v = '';
      while (k < n) {
        if (text[k] === c && text[k + 1] === c) {
          v += c;
          k += 2;
        } else if (text[k] === c) break;
        else v += text[k++];
      }
      advance(Math.min(k + 1, n));
      push({ t: 'ident', v, line: tokLine, start, end: i });
      continue;
    }
    if (c === '[') {
      const close = text.indexOf(']', i + 1);
      const inner = close === -1 ? '' : text.slice(i + 1, close);
      // `[name]` (T-SQL) but not `text[]` or `int[3]` (Postgres arrays).
      if (close !== -1 && inner !== '' && !/^\d*$/.test(inner) && !/[\n[]/.test(inner)) {
        advance(close + 1);
        push({ t: 'ident', v: inner, line: tokLine, start, end: i });
        continue;
      }
    }
    if (c === '$') {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(text.slice(i, i + 64));
      if (m) {
        const close = text.indexOf(m[0], i + m[0].length);
        advance(close === -1 ? n : close + m[0].length);
        push({ t: 'string', v: text.slice(start, i), line: tokLine, start, end: i });
        continue;
      }
    }
    if (isIdentStart(c)) {
      let k = i + 1;
      while (k < n && isIdentPart(text[k])) k++;
      const v = text.slice(i, k);
      advance(k);
      push({ t: 'word', v, up: v.toUpperCase(), line: tokLine, start, end: i });
      continue;
    }
    if (c >= '0' && c <= '9') {
      let k = i + 1;
      while (k < n && /[0-9.eE]/.test(text[k])) k++;
      advance(k);
      push({ t: 'number', v: text.slice(start, i), line: tokLine, start, end: i });
      continue;
    }
    if (c === ';' && delimiter === ';') {
      advance(i + 1);
      if (isBlock && depth > 0) {
        push({ t: 'op', v: ';', line: tokLine, start, end: i });
        continue;
      }
      finish();
      continue;
    }
    advance(i + 1);
    push({ t: c === '(' || c === ')' || c === ',' || c === '.' ? 'punct' : 'op', v: c, line: tokLine, start, end: i });
  }
  finish();
  return statements;
}

// --- reader -------------------------------------------------------------------

/** Cursor over one statement's tokens. */
class Reader {
  constructor(tokens, text) {
    this.toks = tokens;
    this.text = text;
    this.pos = 0;
  }

  peek(k = 0) {
    return this.toks[this.pos + k] ?? null;
  }

  done() {
    return this.pos >= this.toks.length;
  }

  next() {
    const tok = this.toks[this.pos];
    if (!tok) throw new DdlError(`unexpected end of statement (line ${this.toks.at(-1)?.line ?? 1})`);
    this.pos++;
    return tok;
  }

  isWord(word, k = 0) {
    const tok = this.peek(k);
    return Boolean(tok && tok.t === 'word' && tok.up === word);
  }

  isPunct(v, k = 0) {
    const tok = this.peek(k);
    return Boolean(tok && tok.t === 'punct' && tok.v === v);
  }

  acceptWord(...words) {
    if (words.every((w, k) => this.isWord(w, k))) {
      this.pos += words.length;
      return true;
    }
    return false;
  }

  acceptPunct(v) {
    if (this.isPunct(v)) {
      this.pos++;
      return true;
    }
    return false;
  }

  expectPunct(v) {
    const tok = this.next();
    if (tok.t !== 'punct' || tok.v !== v) throw new DdlError(`expected "${v}" at line ${tok.line}, found ${describe(tok)}`);
  }

  /** An identifier: a word or a quoted identifier. */
  name() {
    const tok = this.next();
    if (tok.t !== 'word' && tok.t !== 'ident') throw new DdlError(`expected a name at line ${tok.line}, found ${describe(tok)}`);
    return tok.v;
  }

  isName(k = 0) {
    const tok = this.peek(k);
    return Boolean(tok && (tok.t === 'word' || tok.t === 'ident'));
  }

  /** `a`, `s.a` or `db.s.a` → { schema, table }. */
  tableRef() {
    const parts = [this.name()];
    while (this.isPunct('.') && this.isName(1)) {
      this.pos++;
      parts.push(this.name());
    }
    return { schema: parts.length > 1 ? parts[parts.length - 2] : null, table: parts[parts.length - 1] };
  }

  /** Skips one balanced parenthesised group starting at `(`. */
  skipGroup() {
    this.expectPunct('(');
    let level = 1;
    while (level > 0) {
      const tok = this.next();
      if (tok.t === 'punct' && tok.v === '(') level++;
      else if (tok.t === 'punct' && tok.v === ')') level--;
    }
  }

  /** `(a, b DESC, c(10))` → ['a', 'b', 'c']. */
  columnList() {
    this.expectPunct('(');
    const cols = [];
    for (;;) {
      cols.push(this.name());
      // Skip ASC / DESC / prefix length / COLLATE ... up to the next , or ).
      while (!this.isPunct(',') && !this.isPunct(')')) {
        if (this.isPunct('(')) this.skipGroup();
        else this.next();
      }
      if (this.acceptPunct(')')) return cols;
      this.expectPunct(',');
    }
  }

  /**
   * Tokens up to the next `,` or `)` at this level (or the end), as a
   * sub-reader; the separator itself is not consumed.
   */
  element() {
    const startPos = this.pos;
    let level = 0;
    while (!this.done()) {
      const tok = this.peek();
      if (tok.t === 'punct' && tok.v === '(') level++;
      else if (tok.t === 'punct' && tok.v === ')') {
        if (level === 0) break;
        level--;
      } else if (tok.t === 'punct' && tok.v === ',' && level === 0) break;
      this.pos++;
    }
    return new Reader(this.toks.slice(startPos, this.pos), this.text);
  }

  /** Source text from token `from` to token `to` (inclusive), whitespace collapsed. */
  sourceText(from, to) {
    return this.text.slice(from.start, to.end).replace(/\s+/g, ' ').trim();
  }
}

function describe(tok) {
  return tok ? JSON.stringify(tok.v) : 'end of statement';
}

/** REFERENCES t [(cols)] [MATCH ...] [ON DELETE ...] ... (the actions are skipped by the caller). */
function readReferences(r) {
  const ref = r.tableRef();
  const columns = r.isPunct('(') ? r.columnList() : null;
  return { schema: ref.schema, table: ref.table, columns };
}

/** Skips a DEFAULT value: its first token (or group), the rest is skipped by the caller. */
function skipValue(r) {
  if (r.isPunct('(')) r.skipGroup();
  else {
    const tok = r.next();
    if (tok.t === 'op' && (tok.v === '-' || tok.v === '+') && !r.done()) r.next();
    if (r.isPunct('(')) r.skipGroup(); // now(), gen_random_uuid()
  }
}

/**
 * One column definition: name [type] [constraints...]. `r` holds exactly the
 * element's tokens.
 */
function readColumn(r) {
  const nameTok = r.peek();
  const name = r.name();
  // Type: everything up to the first column option at this level.
  let typeFrom = null;
  let typeTo = null;
  while (!r.done()) {
    const tok = r.peek();
    if (tok.t === 'word' && COLUMN_STOP.has(tok.up)) break;
    if (tok.t === 'word' && tok.up === 'CHARACTER' && r.isWord('SET', 1)) break;
    if (tok.t === 'punct' && tok.v === '(') {
      const from = tok;
      r.skipGroup();
      typeFrom ??= from;
      typeTo = r.toks[r.pos - 1];
      continue;
    }
    if (tok.t === 'punct' && (tok.v === ',' || tok.v === ')')) break;
    r.next();
    typeFrom ??= tok;
    typeTo = tok;
  }
  const column = {
    name,
    type: typeFrom ? r.sourceText(typeFrom, typeTo) : null,
    primaryKey: false,
    unique: false,
    notNull: false,
    line: nameTok.line,
    references: null,
  };
  let constraintName = null;
  while (!r.done()) {
    if (r.acceptWord('CONSTRAINT')) {
      constraintName = r.name();
      continue;
    }
    if (r.acceptWord('NOT', 'NULL')) column.notNull = true;
    else if (r.acceptWord('NULL')) column.notNull = false;
    else if (r.acceptWord('PRIMARY', 'KEY')) column.primaryKey = true;
    else if (r.acceptWord('UNIQUE')) {
      column.unique = true;
      r.acceptWord('KEY');
    } else if (r.acceptWord('REFERENCES')) {
      column.references = { ...readReferences(r), name: constraintName };
    } else if (r.acceptWord('DEFAULT')) skipValue(r);
    else if (r.acceptWord('CHECK')) {
      if (r.isPunct('(')) r.skipGroup();
    } else if (r.isPunct('(')) r.skipGroup();
    else r.next();
    constraintName = null;
  }
  if (column.primaryKey) column.notNull = true;
  return column;
}

/**
 * A table constraint, or null for one the ERD does not use (CHECK, EXCLUDE,
 * MySQL KEY / INDEX). `r` holds exactly the element's tokens.
 */
function readTableConstraint(r) {
  const line = r.peek().line;
  let name = null;
  if (r.acceptWord('CONSTRAINT')) {
    // `CONSTRAINT PRIMARY KEY (...)` is not valid, so a name always follows.
    name = r.name();
  }
  if (r.acceptWord('PRIMARY', 'KEY')) {
    skipToGroup(r);
    return { name, kind: 'primary_key', columns: r.columnList(), references: null, line };
  }
  if (r.acceptWord('UNIQUE')) {
    if (!r.acceptWord('KEY')) r.acceptWord('INDEX');
    if (r.isName() && !r.isWord('USING')) name = r.name();
    skipToGroup(r);
    return { name, kind: 'unique', columns: r.columnList(), references: null, line };
  }
  if (r.acceptWord('FOREIGN', 'KEY')) {
    if (r.isName()) {
      const indexName = r.name(); // MySQL: FOREIGN KEY index_name (cols)
      name ??= indexName;
    }
    const columns = r.columnList();
    if (!r.acceptWord('REFERENCES')) throw new DdlError(`expected REFERENCES at line ${r.peek()?.line ?? line}`);
    return { name, kind: 'foreign_key', columns, references: readReferences(r), line };
  }
  if (r.isWord('CHECK') || r.isWord('EXCLUDE')) return null;
  throw new DdlError(`unknown table constraint at line ${line}`);
}

/** Skips index options (USING BTREE, CLUSTERED) up to the column list. */
function skipToGroup(r) {
  while (!r.done() && !r.isPunct('(')) r.next();
}

/** CREATE TABLE body after the name: `( element, ... )`. */
function readCreateBody(r) {
  if (!r.isPunct('(')) {
    const tok = r.peek();
    throw new DdlError(`no column list (found ${describe(tok)}${tok ? ` at line ${tok.line}` : ''})`);
  }
  r.expectPunct('(');
  const columns = [];
  const constraints = [];
  for (;;) {
    const el = r.element();
    if (el.done()) throw new DdlError(`empty table element at line ${r.peek()?.line ?? '?'}`);
    const first = el.peek();
    const isIndex =
      first.t === 'word' && INDEX_START.has(first.up) && (el.isPunct('(', 1) || el.isPunct('(', 2) || el.isWord('KEY', 1) || el.isWord('INDEX', 1));
    if (isIndex) {
      // MySQL KEY / INDEX / FULLTEXT KEY: an index, not a constraint.
    } else if (first.t === 'word' && TABLE_CONSTRAINT_START.has(first.up)) {
      const c = readTableConstraint(el);
      if (c) constraints.push(c);
    } else if (first.t === 'word' && first.up === 'LIKE') {
      throw new DdlError(`LIKE in a table body is not supported (line ${first.line})`);
    } else {
      columns.push(readColumn(el));
    }
    if (r.acceptPunct(')')) break;
    r.expectPunct(',');
  }
  return { columns, constraints };
}

/** CREATE [OR REPLACE] [TEMP|...] TABLE ...; null when it is not a plain table. */
function readCreate(r, emit) {
  r.acceptWord('CREATE');
  r.acceptWord('OR', 'REPLACE');
  for (;;) {
    if (r.acceptWord('GLOBAL') || r.acceptWord('LOCAL') || r.acceptWord('TEMP') || r.acceptWord('TEMPORARY') || r.acceptWord('UNLOGGED')) continue;
    break;
  }
  if (!r.acceptWord('TABLE')) return false;
  const line = r.toks[0].line;
  const ifNotExists = r.acceptWord('IF', 'NOT', 'EXISTS');
  const ref = r.tableRef();
  try {
    const body = readCreateBody(r);
    emit({ line, operation: 'create_table', schemaName: ref.schema, tableName: ref.table, detail: { ifNotExists, ...body } });
  } catch (err) {
    err.tableName = ref.table;
    throw err;
  }
  return true;
}

/** DROP TABLE [IF EXISTS] a, b [CASCADE]. */
function readDrop(r, emit) {
  r.acceptWord('DROP');
  r.acceptWord('TEMPORARY');
  if (!r.acceptWord('TABLE')) return false;
  const line = r.toks[0].line;
  r.acceptWord('IF', 'EXISTS');
  const refs = [r.tableRef()];
  while (r.acceptPunct(',')) refs.push(r.tableRef());
  for (const ref of refs) emit({ line, operation: 'drop_table', schemaName: ref.schema, tableName: ref.table, detail: {} });
  return true;
}

/** MySQL RENAME TABLE a TO b [, c TO d]. */
function readRename(r, emit) {
  r.acceptWord('RENAME');
  if (!r.acceptWord('TABLE')) return false;
  const line = r.toks[0].line;
  do {
    const from = r.tableRef();
    if (!r.acceptWord('TO')) throw new DdlError(`expected TO at line ${r.peek()?.line ?? line}`);
    const to = r.tableRef();
    emit({ line, operation: 'rename_table', schemaName: from.schema, tableName: from.table, detail: { to } });
  } while (r.acceptPunct(','));
  return true;
}

/** One ALTER TABLE action; pushes zero or more { operation, detail, line } onto `out`. */
function readAlterAction(a, out) {
  const line = a.peek().line;
  const add = (operation, detail) => out.push({ line, operation, detail });

  if (a.acceptWord('ADD')) {
    if (a.isWord('CONSTRAINT') || a.isWord('PRIMARY') || a.isWord('UNIQUE') || a.isWord('FOREIGN') || a.isWord('CHECK') || a.isWord('EXCLUDE')) {
      const c = readTableConstraint(a);
      if (c) add('add_constraint', { constraint: c });
      return;
    }
    if (a.peek() && a.peek().t === 'word' && INDEX_START.has(a.peek().up)) return; // ADD INDEX / KEY
    a.acceptWord('COLUMN');
    a.acceptWord('IF', 'NOT', 'EXISTS');
    add('add_column', { column: readColumn(a) });
    return;
  }
  if (a.acceptWord('DROP')) {
    if (a.acceptWord('CONSTRAINT')) {
      a.acceptWord('IF', 'EXISTS');
      add('drop_constraint', { name: a.name(), kind: null });
      return;
    }
    if (a.acceptWord('PRIMARY', 'KEY')) {
      add('drop_constraint', { name: null, kind: 'primary_key' });
      return;
    }
    if (a.acceptWord('FOREIGN', 'KEY')) {
      add('drop_constraint', { name: a.name(), kind: 'foreign_key' });
      return;
    }
    if (a.acceptWord('INDEX') || a.acceptWord('KEY')) {
      add('drop_constraint', { name: a.name(), kind: null });
      return;
    }
    if (a.isWord('CHECK') || a.isWord('PARTITION') || a.isWord('DEFAULT')) return;
    a.acceptWord('COLUMN');
    a.acceptWord('IF', 'EXISTS');
    add('drop_column', { column: a.name() });
    return;
  }
  if (a.acceptWord('ALTER')) {
    if (a.isWord('CONSTRAINT') || a.isWord('INDEX') || a.isWord('CHECK')) return;
    a.acceptWord('COLUMN');
    const column = a.name();
    if (a.acceptWord('SET', 'DATA', 'TYPE') || a.acceptWord('TYPE')) {
      const from = a.peek();
      if (!from) throw new DdlError(`expected a type at line ${line}`);
      let to = from;
      while (!a.done() && !a.isWord('USING') && !a.isWord('COLLATE')) {
        if (a.isPunct('(')) {
          a.skipGroup();
          to = a.toks[a.pos - 1];
        } else to = a.next();
      }
      add('alter_column', { column, type: a.sourceText(from, to) });
      return;
    }
    if (a.acceptWord('SET', 'NOT', 'NULL')) {
      add('alter_column', { column, notNull: true });
      return;
    }
    if (a.acceptWord('DROP', 'NOT', 'NULL')) {
      add('alter_column', { column, notNull: false });
      return;
    }
    if (a.isWord('SET') || a.isWord('DROP') || a.isWord('ADD') || a.isWord('RESET') || a.isWord('OPTIONS')) return;
    // T-SQL: ALTER COLUMN name type [NULL | NOT NULL].
    a.pos--;
    const def = readColumn(a);
    const detail = { column, type: def.type };
    if (def.notNull) detail.notNull = true;
    add('alter_column', detail);
    return;
  }
  if (a.acceptWord('MODIFY')) {
    a.acceptWord('COLUMN');
    const def = readColumn(a);
    add('alter_column', { column: def.name, definition: def });
    return;
  }
  if (a.acceptWord('CHANGE')) {
    a.acceptWord('COLUMN');
    const from = a.name();
    const def = readColumn(a);
    if (def.name !== from) add('rename_column', { from, to: def.name });
    add('alter_column', { column: def.name, definition: def });
    return;
  }
  if (a.acceptWord('RENAME')) {
    if (a.acceptWord('TO') || a.acceptWord('AS')) {
      add('rename_table', { to: a.tableRef() });
      return;
    }
    if (a.isWord('CONSTRAINT') || a.isWord('INDEX') || a.isWord('KEY')) return;
    a.acceptWord('COLUMN');
    const from = a.name();
    if (!a.acceptWord('TO')) throw new DdlError(`expected TO at line ${line}`);
    add('rename_column', { from, to: a.name() });
    return;
  }
  // OWNER TO, SET ..., ENABLE TRIGGER, ENGINE=..., and so on: not schema shape.
}

/** ALTER TABLE [IF EXISTS] [ONLY] name action [, action ...]. */
function readAlter(r, emit) {
  r.acceptWord('ALTER');
  r.acceptWord('ONLINE');
  r.acceptWord('IGNORE');
  if (!r.acceptWord('TABLE')) return false;
  r.acceptWord('IF', 'EXISTS');
  r.acceptWord('ONLY');
  const ref = r.tableRef();
  const actions = [];
  try {
    if (r.done()) throw new DdlError(`ALTER TABLE without an action at line ${r.toks[0].line}`);
    for (;;) {
      const a = r.element();
      if (a.done()) throw new DdlError(`empty ALTER TABLE action at line ${r.peek()?.line ?? r.toks[0].line}`);
      readAlterAction(a, actions);
      if (r.done()) break;
      r.expectPunct(',');
    }
  } catch (err) {
    err.tableName = ref.table;
    throw err;
  }
  for (const act of actions) emit({ ...act, schemaName: ref.schema, tableName: ref.table });
  return true;
}

const READERS = Object.freeze({ CREATE: readCreate, DROP: readDrop, ALTER: readAlter, RENAME: readRename });

/**
 * Extracts the table DDL of one SQL blob. Never throws.
 *
 * @param {string} text
 * @returns {{statements: Array<{ordinal: number, line: number, operation: string,
 *            schemaName: string|null, tableName: string|null, detail: object}>, unparsed: number}}
 */
export function extractSqlDdl(text) {
  const statements = [];
  let unparsed = 0;
  let tokens;
  try {
    tokens = splitStatements(typeof text === 'string' ? text : '');
  } catch (err) {
    return {
      statements: [{ ordinal: 0, line: 1, operation: 'unparsed', schemaName: null, tableName: null, detail: { error: errorText(err) } }],
      unparsed: 1,
    };
  }
  for (const toks of tokens) {
    const head = toks[0];
    if (head.t !== 'word' || !READERS[head.up]) continue;
    const pending = [];
    const emit = (row) => pending.push(row);
    try {
      READERS[head.up](new Reader(toks, text), emit);
    } catch (err) {
      unparsed++;
      statements.push({
        ordinal: statements.length,
        line: head.line,
        operation: 'unparsed',
        schemaName: null,
        tableName: err?.tableName ?? null,
        detail: { error: errorText(err) },
      });
      continue;
    }
    for (const row of pending) {
      statements.push({
        ordinal: statements.length,
        line: row.line,
        operation: row.operation,
        schemaName: row.schemaName ?? null,
        tableName: row.tableName ?? null,
        detail: row.detail,
      });
    }
  }
  return { statements, unparsed };
}

function errorText(err) {
  return err instanceof Error ? err.message || String(err) : String(err);
}
