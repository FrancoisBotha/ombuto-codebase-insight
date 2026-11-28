// The run_sql column mask list (TOOLS-003, epic 36 §3.2 / §3.3).
//
// MASKED_COLUMNS are secret-bearing columns. run_sql:
// - replaces their value with "[masked]" in every result (found through the
//   result column's origin, so SELECT * and subqueries are covered);
// - rejects a query that names one, so it can't be filtered on, computed
//   from or renamed;
// - rejects a compound SELECT or a computed result column over their table,
//   where the origin would be lost.
//
// On top of this list, every text cell of every run_sql result goes through
// the shared secret rules (src/shared/secretRules.js), so file content and
// literals show a secret's masked preview only.
//
// REVIEWED_NOT_SECRET are columns whose name looks secret-bearing but that
// hold no secret value. tests/unit/main/ai/tools/maskedColumns.test.js checks
// both lists against docs/Data Model/Schema.ddl, so a new secret-looking
// column fails the test until it is added to one of them.

/** @type {ReadonlyArray<{table: string, column: string, reason: string}>} */
export const MASKED_COLUMNS = Object.freeze([
  Object.freeze({ table: 'guard_log', column: 'sent_text', reason: 'the full payload sent to a remote provider; may hold code or blocked text' }),
]);

/** @type {ReadonlyArray<{table: string, column: string, reason: string}>} */
export const REVIEWED_NOT_SECRET = Object.freeze([
  Object.freeze({ table: 'guard_log', column: 'payload_sha256', reason: 'a hash of the payload, not the payload' }),
  Object.freeze({ table: 'guard_log', column: 'payload_bytes', reason: 'the payload size only' }),
  // Duplication detection: "token" here is a lexical token of source code, and every column is an integer position or count.
  Object.freeze({ table: 'raw_fingerprint', column: 'start_token', reason: 'an integer position in the lexical token stream' }),
  Object.freeze({ table: 'raw_fingerprint', column: 'end_token', reason: 'an integer position in the lexical token stream' }),
  Object.freeze({ table: 'raw_duplication_token', column: 'token_index', reason: 'an integer position in the lexical token stream' }),
  Object.freeze({ table: 'raw_duplication_syntax', column: 'token_index', reason: 'an integer position in the lexical token stream' }),
  Object.freeze({ table: 'metric_duplication_cluster', column: 'shared_tokens', reason: 'a count of shared lexical tokens' }),
  Object.freeze({ table: 'metric_duplication_instance', column: 'start_token', reason: 'an integer position in the lexical token stream' }),
  Object.freeze({ table: 'metric_duplication_instance', column: 'end_token', reason: 'an integer position in the lexical token stream' }),
  Object.freeze({ table: 'metric_duplication_evidence', column: 'shared_tokens', reason: 'a count of shared lexical tokens' }),
]);

/** The value a masked column shows. */
export const MASKED_VALUE = '[masked]';

const KEY = (table, column) => `${String(table).toLowerCase()}.${String(column).toLowerCase()}`;
const MASKED = new Set(MASKED_COLUMNS.map((c) => KEY(c.table, c.column)));

/** True when table.column is on the mask list (names compared case-insensitively, as SQLite does). */
export function isMaskedColumn(table, column) {
  if (typeof table !== 'string' || typeof column !== 'string') return false;
  return MASKED.has(KEY(table, column));
}
