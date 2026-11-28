// State machines of a commit (STAPI-003, epic 20 FR-137 / FR-138, NFR-039):
// declared machines (raw_state_machine / raw_state_transition, STAPI-001) and
// inferred machines (raw_status_assignment, STAPI-002), built into one list
// the Transform stage writes to metric_state_machine and
// metric_state_transition.
//
// Declared machines (inferred = false) are copied as they are: states,
// initial state, and one transition per raw_state_transition labelled with
// its event.
//
// Inferred machines (inferred = true):
//   - Grouping. raw_status_assignment rows of the commit's files are grouped
//     per (enum_name, field_name) as written; enum_name NULL (string literal
//     values) is its own group per field. Groups span files.
//   - Transitions. Each assignment gives one transition per guard value,
//     guard value -> assigned value, labelled with the enclosing function
//     (NULL for top-level or anonymous code). An assignment with no guard
//     value gives source '*'. Identical rows are not repeated.
//   - THRESHOLD (NFR-039). A group becomes a machine only when it holds at
//     least MIN_INFERRED_TRANSITIONS (2) guarded assignments. A transition
//     here is one guarded assignment site: one assignment with several guard
//     values (`if (s === A || s === B) s = C`) still counts once, so a single
//     assignment never produces a diagram. Groups below the threshold are
//     counted in stats.belowThreshold and not stored.
//   - States, first source that matches at least one observed value:
//       1. enum: a raw_symbol of kind enum (or class, for Python Enum
//          subclasses) named enum_name. Members are its field / property /
//          variable children when it has any (Python), else read from its
//          declaration text (enumMembersFromText). The candidate covering
//          most observed values wins; ties go to the first by path and line.
//       2. sql: CHECK (col IN (...)), CHECK (col = 'a' OR col = 'b'),
//          col = ANY (ARRAY[...]), MySQL `col ENUM(...)` and Postgres
//          CREATE TYPE name AS ENUM (...) (plus columns of that type) in the
//          commit's SQL files (scanSqlStateValues). A candidate matches by
//          type name = enum_name or column = field_name, compared without
//          case and non-alphanumerics (`OrderStatus` = `order_status`).
//          Values match observed ones case-insensitively.
//       3. observed: the guard and assigned values in source order.
//     Observed values that the enum / SQL list lacks are appended, so every
//     transition endpoint is a state; observed values are written in the
//     enum / SQL spelling when they differ only in case.
//   - PRECISION (QFP-005, epic 51 FR-253). A machine whose states are only
//     the observed values (state source 'observed') is kept only when
//       (a) the assigned target is a member access (raw_status_assignment.
//           member_access on any of the group's rows) or the field name
//           matches STATUS_NAME_PATTERN,
//       (b) it has at least MIN_INFERRED_STATES (3) distinct states, and
//       (c) every state is longer than one character.
//     This keeps parser loops over a local (`cmd = "L"` in an SVG path
//     parser) out of the diagrams. Enum- and SQL-backed machines skip these
//     checks. Groups dropped here are counted in stats.imprecise.
//   - initial_state is always NULL: an assignment says nothing about where
//     an object starts.
//
// Isolated states (both kinds): states that no transition leaves or enters.
// A transition from '*' leaves every state, so a machine with one has none.
//
// Generated and vendored files (isExcludedPath) are left out everywhere.

/** NFR-039: guarded assignments a (enum, field) group needs before it is a machine. */
export const MIN_INFERRED_TRANSITIONS = 2;

/** FR-253: distinct states an observed-only inferred machine needs (QFP-005). */
export const MIN_INFERRED_STATES = 3;

const STATUS_WORDS = ['status', 'state', 'phase', 'stage', 'step', 'mode', 'lifecycle'];
const anyCase = (w) => [...w].map((c) => `[${c}${c.toUpperCase()}]`).join('');
const capitalised = (w) => w[0].toUpperCase() + w.slice(1);

/**
 * FR-253: a field name that looks like a status (QFP-005). Matches
 * status, state, phase, stage, step, mode or lifecycle as the whole name in
 * any case (`Status`, `STATE`), or as a camel-case / snake-case part
 * (`orderStatus`, `current_state`, `ORDER_PHASE`, `stepIndex`). A word inside
 * a longer word (`statement`, `estate`, `stepper`) does not count, and
 * neither do `cmd`, `type` or `kind`.
 */
export const STATUS_NAME_PATTERN = new RegExp(
  [
    `^(?:${STATUS_WORDS.map(anyCase).join('|')})$`,
    `(?<![A-Za-z])(?:${STATUS_WORDS.join('|')})(?![a-z])`,
    `(?:${STATUS_WORDS.map(capitalised).join('|')})(?![a-z])`,
    `(?<![A-Za-z])(?:${STATUS_WORDS.map((w) => w.toUpperCase()).join('|')})(?![A-Z])`,
  ].join('|'),
);

/** FR-253: whether an observed-only group is precise enough to be a machine. */
function preciseObserved(group, states) {
  const target = group.rows.some((r) => r.memberAccess === true) || STATUS_NAME_PATTERN.test(group.fieldName);
  return target && states.length >= MIN_INFERRED_STATES && states.every((s) => String(s).length > 1);
}

const ANY_STATE = '*';
const MEMBER_SYMBOL_KINDS = new Set(['field', 'property', 'variable']);
const comparePath = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const lower = (s) => String(s ?? '').toLowerCase();

function parseJsonArray(json) {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * States with no incoming and no outgoing transition, in state order.
 *
 * @param {string[]} states
 * @param {Array<{source: string, target: string|null}>} transitions
 * @returns {string[]}
 */
export function isolatedStatesOf(states, transitions) {
  if (transitions.some((t) => t.source === ANY_STATE)) return [];
  const touched = new Set();
  for (const t of transitions) {
    touched.add(t.source);
    if (t.target !== null && t.target !== undefined) touched.add(t.target);
  }
  return states.filter((s) => !touched.has(s));
}

// ---------------------------------------------------------------------------
// Enum members from declaration text

/** Replaces comments with spaces (newlines kept), leaving strings alone. */
function stripComments(text, { hash = false, dashes = false } = {}) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === '"' || ch === "'" || ch === '`') {
      let j = i + 1;
      while (j < text.length && text[j] !== ch && text[j] !== '\n') j += text[j] === '\\' && ch !== "'" ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    const lineComment = (ch === '/' && next === '/') || (hash && ch === '#') || (dashes && ch === '-' && next === '-');
    if (lineComment) {
      while (i < text.length && text[i] !== '\n') {
        out += ' ';
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** Splits a brace body at depth-0 commas, stopping at a depth-0 `;` (Java). */
function splitMembers(body) {
  const parts = [];
  let depth = 0;
  let cur = '';
  let quote = null;
  for (const ch of body) {
    if (quote) {
      cur += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') quote = ch;
    else if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (depth === 0 && ch === ';') break;
    if (depth === 0 && ch === ',') {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

function memberName(part) {
  let s = part.trim();
  // C# attributes and Java annotations before the member.
  for (;;) {
    const attr = /^\[[^\]]*\]\s*/.exec(s) ?? /^@[\w.]+(\s*\([^)]*\))?\s*/.exec(s);
    if (!attr) break;
    s = s.slice(attr[0].length);
  }
  const quoted = /^(['"])((?:(?!\1).)+)\1/.exec(s);
  if (quoted) return quoted[2];
  const ident = /^[A-Za-z_$][\w$]*/.exec(s);
  return ident ? ident[0] : null;
}

/**
 * Member names of an enum declared on lines startLine..endLine of `text`:
 * the comma-separated entries of a `{ ... }` body (TS / JS, Java up to the
 * first `;`, C#), or for a Python class the `NAME = ...` assignments at the
 * body's indentation (names starting with `_` skipped).
 *
 * @param {string} text
 * @param {number} startLine 1-based
 * @param {number} endLine   1-based, inclusive
 * @returns {string[]}
 */
export function enumMembersFromText(text, startLine, endLine) {
  if (typeof text !== 'string') return [];
  const lines = text.split('\n').slice(Math.max(0, startLine - 1), Math.max(startLine, endLine));
  const header = lines[0] ?? '';
  const isPython = /^\s*class\s+\w+\s*(\([^)]*\))?\s*:/.test(header) && !header.includes('{');
  const src = stripComments(lines.join('\n'), { hash: isPython });
  const out = [];
  const add = (n) => {
    if (n && !out.includes(n)) out.push(n);
  };
  if (!isPython) {
    const open = src.indexOf('{');
    if (open === -1) return [];
    let depth = 0;
    let close = src.length;
    for (let i = open; i < src.length; i++) {
      if (src[i] === '{') depth++;
      else if (src[i] === '}' && --depth === 0) {
        close = i;
        break;
      }
    }
    for (const part of splitMembers(src.slice(open + 1, close))) add(memberName(part));
    return out;
  }
  const body = src.split('\n').slice(1);
  const first = body.find((l) => l.trim() !== '');
  if (!first) return [];
  const indent = /^\s*/.exec(first)[0].length;
  for (const l of body) {
    if (l.trim() === '' || /^\s*/.exec(l)[0].length !== indent) continue;
    const m = /^\s*([A-Za-z]\w*)\s*(?::[^=]+)?=(?!=)/.exec(l);
    if (m) add(m[1]);
  }
  return out;
}

// ---------------------------------------------------------------------------
// SQL CHECK / enum values

function sqlStrings(list) {
  const out = [];
  for (const m of list.matchAll(/'((?:[^']|'')*)'/g)) {
    const v = m[1].replace(/''/g, "'");
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** Text inside the parentheses that open at `open` (quotes respected), or null. */
function parenGroup(text, open) {
  let depth = 0;
  let quote = null;
  for (let i = open; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return text.slice(open + 1, i);
  }
  return null;
}

const QUOTED_NAME = String.raw`[\`"\[]?(\w+)[\`"\]]?`;
const CHECK_IN = new RegExp(String.raw`^\s*\(*\s*${QUOTED_NAME}(?:::\w+)?\s+in\s*\(([^)]*)\)\s*\)*\s*$`, 'i');
const CHECK_ANY = new RegExp(String.raw`^\s*\(*\s*${QUOTED_NAME}(?:::\w+)?\s*=\s*any\s*\(\s*\(?\s*array\s*\[([^\]]*)\]`, 'i');
const CHECK_EQ = new RegExp(String.raw`^\s*\(*\s*${QUOTED_NAME}(?:::\w+)?\s*=\s*('(?:[^']|'')*')(?:::\w+)?\s*\)*\s*$`, 'i');

/** Column and values of a CHECK body that lists allowed values, or null. */
function checkValues(inner) {
  const m = CHECK_IN.exec(inner) ?? CHECK_ANY.exec(inner);
  if (m) return { column: m[1], values: sqlStrings(m[2]) };
  const parts = inner.trim().replace(/^\((.*)\)$/s, '$1').split(/\s+or\s+/i);
  let column = null;
  const values = [];
  for (const p of parts) {
    const eq = CHECK_EQ.exec(p);
    if (!eq || (column !== null && lower(column) !== lower(eq[1]))) return null;
    column = eq[1];
    for (const v of sqlStrings(eq[2])) if (!values.includes(v)) values.push(v);
  }
  return column ? { column, values } : null;
}

/**
 * Allowed-value lists in SQL text, in text order: Postgres
 * `CREATE TYPE name AS ENUM (...)` (typeName set) and columns declared with
 * such a type (typeName and column set), CHECK constraints listing values for
 * one column, and MySQL `col ENUM(...)` columns (column set). Lists with no
 * string value are dropped.
 *
 * @param {string} text
 * @returns {Array<{typeName: string|null, column: string|null, values: string[], line: number}>}
 */
export function scanSqlStateValues(text) {
  if (typeof text !== 'string' || text === '') return [];
  const src = stripComments(text, { dashes: true });
  const lineAt = (idx) => {
    let n = 1;
    for (let i = 0; i < idx; i++) if (src.charCodeAt(i) === 10) n++;
    return n;
  };
  const found = [];
  const push = (idx, entry) => {
    if (entry.values.length > 0) found.push({ idx, ...entry });
  };

  const types = [];
  for (const m of src.matchAll(/create\s+type\s+(?:[\w"]+\.)?"?(\w+)"?\s+as\s+enum\s*\(/gi)) {
    const list = parenGroup(src, m.index + m[0].length - 1);
    if (list === null) continue;
    const values = sqlStrings(list);
    types.push({ name: m[1], values });
    push(m.index, { typeName: m[1], column: null, values });
  }
  for (const t of types) {
    const re = new RegExp(String.raw`(^|[,(])\s*"?(\w+)"?\s+(?:[\w"]+\.)?"?${t.name}"?(?=[\s,)\[])`, 'gimd');
    for (const m of src.matchAll(re)) {
      if (/^(type|as)$/i.test(m[2])) continue;
      push(m.indices[2][0], { typeName: t.name, column: m[2], values: t.values });
    }
  }
  for (const m of src.matchAll(/\bcheck\s*\(/gi)) {
    const inner = parenGroup(src, m.index + m[0].length - 1);
    const cv = inner === null ? null : checkValues(inner);
    if (cv) push(m.index, { typeName: null, column: cv.column, values: cv.values });
  }
  for (const m of src.matchAll(/(^|[,(]|\badd\s+(?:column\s+)?)\s*[`"]?(\w+)[`"]?\s+enum\s*\(/gimd)) {
    if (/^as$/i.test(m[2])) continue;
    const list = parenGroup(src, m.index + m[0].length - 1);
    if (list === null) continue;
    push(m.indices[2][0], { typeName: null, column: m[2], values: sqlStrings(list) });
  }
  found.sort((a, b) => a.idx - b.idx);
  return found.map(({ idx, ...e }) => ({ ...e, line: lineAt(idx) }));
}

// ---------------------------------------------------------------------------
// Building machines

/** How many observed values a state list covers (exact, else case-insensitive). */
function coverage(states, observed) {
  const exact = new Set(states);
  const ci = new Set(states.map(lower));
  let n = 0;
  for (const v of observed) if (exact.has(v) || ci.has(lower(v))) n++;
  return n;
}

function bestCandidate(candidates, observed) {
  let best = null;
  let bestScore = 0;
  for (const c of candidates) {
    const score = coverage(c.values, observed);
    if (score > bestScore) {
      best = c;
      bestScore = score;
    }
  }
  return best;
}

/**
 * Builds declared and inferred machines. Pure.
 *
 * @param {{declared?: Array<{path: string, kind: string, name: string, initialState: string|null, states: string[],
 *                            line: number, transitions: Array<{event: string, source: string, target: string|null, line: number}>}>,
 *          assignments?: Array<{path: string, enumName: string|null, fieldName: string, memberAccess?: boolean,
 *                               guardValues: string[], assignedValue: string, functionName: string|null, line: number}>,
 *          enums?: Array<{name: string, path: string, line: number, members: string[]}>,
 *          sqlValues?: Array<{path: string, typeName: string|null, column: string|null, values: string[], line: number}>}} input
 */
export function buildStateMachines({ declared = [], assignments = [], enums = [], sqlValues = [] }) {
  const machines = [];

  const decl = [...declared].sort((a, b) => comparePath(a.path, b.path) || a.line - b.line);
  for (const d of decl) {
    const transitions = [...d.transitions]
      .sort((a, b) => a.line - b.line)
      .map((t) => ({ source: t.source, target: t.target ?? null, label: t.event, labelKind: 'event', path: d.path, line: t.line }));
    machines.push({
      inferred: false,
      kind: d.kind,
      name: d.name,
      enumName: null,
      fieldName: null,
      initialState: d.initialState ?? null,
      states: [...d.states],
      isolatedStates: isolatedStatesOf(d.states, transitions),
      stateSource: 'declared',
      statesPath: null,
      statesLine: null,
      assignmentCount: null,
      path: d.path,
      line: d.line,
      transitions,
    });
  }

  const groups = new Map();
  for (const a of assignments) {
    const key = JSON.stringify([a.enumName ?? null, a.fieldName]);
    if (!groups.has(key)) groups.set(key, { enumName: a.enumName ?? null, fieldName: a.fieldName, rows: [] });
    groups.get(key).rows.push(a);
  }
  const inferred = [];
  let belowThreshold = 0;
  let imprecise = 0;
  for (const g of groups.values()) {
    if (g.rows.length < MIN_INFERRED_TRANSITIONS) {
      belowThreshold++;
      continue;
    }
    const rows = [...g.rows].sort((a, b) => comparePath(a.path, b.path) || a.line - b.line);
    const observed = [];
    for (const r of rows) {
      for (const v of [...r.guardValues, r.assignedValue]) if (!observed.includes(v)) observed.push(v);
    }

    let source = { kind: 'observed', values: [], path: null, line: null };
    const enumHit = g.enumName
      ? bestCandidate(
          enums.filter((e) => e.name === g.enumName).map((e) => ({ values: e.members, path: e.path, line: e.line })),
          observed,
        )
      : null;
    if (enumHit) source = { kind: 'enum', ...enumHit };
    else {
      const sqlHit = bestCandidate(
        sqlValues.filter(
          (s) => (g.enumName && s.typeName && norm(s.typeName) === norm(g.enumName)) || (s.column && norm(s.column) === norm(g.fieldName)),
        ),
        observed,
      );
      if (sqlHit) source = { kind: 'sql', ...sqlHit };
    }

    const states = [...source.values];
    const canon = (v) => states.find((s) => s === v) ?? states.find((s) => lower(s) === lower(v)) ?? null;
    for (const v of observed) if (canon(v) === null) states.push(v);
    if (source.kind === 'observed' && !preciseObserved(g, states)) {
      imprecise++;
      continue;
    }

    const transitions = [];
    const seen = new Set();
    for (const r of rows) {
      const sources = r.guardValues.length > 0 ? r.guardValues.map(canon) : [ANY_STATE];
      for (const s of sources) {
        const t = { source: s, target: canon(r.assignedValue), label: r.functionName ?? null, labelKind: 'function', path: r.path, line: r.line };
        const key = JSON.stringify([t.source, t.target, t.label, t.path, t.line]);
        if (seen.has(key)) continue;
        seen.add(key);
        transitions.push(t);
      }
    }
    inferred.push({
      inferred: true,
      kind: 'status',
      name: g.enumName ? `${g.enumName}.${g.fieldName}` : g.fieldName,
      enumName: g.enumName,
      fieldName: g.fieldName,
      initialState: null,
      states,
      isolatedStates: isolatedStatesOf(states, transitions),
      stateSource: source.kind,
      statesPath: source.path,
      statesLine: source.line,
      assignmentCount: rows.length,
      path: rows[0].path,
      line: rows[0].line,
      transitions,
    });
  }
  inferred.sort((a, b) => comparePath(a.name, b.name) || comparePath(a.enumName ?? '', b.enumName ?? ''));
  machines.push(...inferred);
  machines.forEach((m, i) => {
    m.machineId = i + 1;
  });

  return {
    machines,
    stats: {
      declared: decl.length,
      inferred: inferred.length,
      assignments: assignments.length,
      belowThreshold,
      imprecise,
      transitions: machines.reduce((n, m) => n + m.transitions.length, 0),
    },
  };
}

/**
 * Reads the commit's declared machines, status assignments, and the enum
 * declarations and SQL value lists they may refer to, then builds the
 * machines (buildStateMachines).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, isExcludedPath?: (path: string) => boolean}} opts
 */
export function loadStateMachines(db, { commitSha, isExcludedPath = () => false }) {
  const keep = (r) => !isExcludedPath(r.path);

  const machineRows = db
    .prepare(
      `SELECT DISTINCT t.path, m.id, m.kind, m.name, m.initial_state, m.state_names, m.line
       FROM raw_tree_entry t
       JOIN raw_state_machine m ON m.blob_sha = t.blob_sha
       WHERE t.commit_sha = ?
       ORDER BY t.path, m.line, m.id`,
    )
    .all(commitSha)
    .filter(keep);
  const transitionsOf = db.prepare(
    `SELECT event, source_state, target_state, line FROM raw_state_transition WHERE machine_id = ? ORDER BY line, id`,
  );
  const declared = machineRows.map((m) => ({
    path: m.path,
    kind: m.kind,
    name: m.name,
    initialState: m.initial_state,
    states: parseJsonArray(m.state_names),
    line: m.line,
    transitions: transitionsOf
      .all(m.id)
      .map((t) => ({ event: t.event, source: t.source_state, target: t.target_state, line: t.line })),
  }));

  const assignments = db
    .prepare(
      `SELECT t.path, a.enum_name, a.field_name, a.member_access, a.guard_values, a.assigned_value, a.function_name, a.line
       FROM raw_tree_entry t
       JOIN raw_status_assignment a ON a.blob_sha = t.blob_sha
       WHERE t.commit_sha = ?
       ORDER BY t.path, a.line, a.id`,
    )
    .all(commitSha)
    .filter(keep)
    .map((a) => ({
      path: a.path,
      enumName: a.enum_name,
      fieldName: a.field_name,
      memberAccess: a.member_access === 1,
      guardValues: parseJsonArray(a.guard_values),
      assignedValue: a.assigned_value,
      functionName: a.function_name,
      line: a.line,
    }));

  // Only groups that pass the threshold need their states looked up.
  const counts = new Map();
  for (const a of assignments) {
    const key = JSON.stringify([a.enumName ?? null, a.fieldName]);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const live = [...counts].filter(([, n]) => n >= MIN_INFERRED_TRANSITIONS).map(([k]) => JSON.parse(k));
  const enumNames = [...new Set(live.map(([e]) => e).filter((e) => e !== null))];

  const enums = [];
  if (enumNames.length > 0) {
    const childrenOf = db.prepare('SELECT kind, name FROM raw_symbol WHERE parent_id = ? ORDER BY start_line, id');
    const rows = db
      .prepare(
        `SELECT s.id, s.name, s.start_line, s.end_line, t.path, c.content
         FROM raw_symbol s
         JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha
         LEFT JOIN raw_blob_content c ON c.blob_sha = s.blob_sha
         WHERE t.commit_sha = ? AND s.kind IN ('enum', 'class') AND s.name IN (SELECT value FROM json_each(?))
         ORDER BY t.path, s.start_line, s.id`,
      )
      .all(commitSha, JSON.stringify(enumNames))
      .filter(keep);
    for (const r of rows) {
      const children = childrenOf
        .all(r.id)
        .filter((c) => MEMBER_SYMBOL_KINDS.has(c.kind) && !c.name.startsWith('_'))
        .map((c) => c.name);
      const members = children.length > 0 ? [...new Set(children)] : enumMembersFromText(r.content, r.start_line, r.end_line);
      if (members.length > 0) enums.push({ name: r.name, path: r.path, line: r.start_line, members });
    }
  }

  const sqlValues = [];
  if (live.length > 0) {
    const files = db
      .prepare(
        `SELECT t.path, c.content
         FROM raw_tree_entry t
         JOIN raw_blob b ON b.blob_sha = t.blob_sha
         JOIN raw_blob_content c ON c.blob_sha = t.blob_sha
         WHERE t.commit_sha = ? AND b.language = 'sql' AND b.is_binary = 0
         ORDER BY t.path`,
      )
      .all(commitSha)
      .filter(keep);
    for (const f of files) {
      for (const v of scanSqlStateValues(f.content)) sqlValues.push({ path: f.path, ...v });
    }
  }

  return buildStateMachines({ declared, assignments, enums, sqlValues });
}
