// Guarded status assignment extraction (STAPI-002, epic 20 FR-137), one
// dialect per language family:
//   javascript.js  TS, JS, TSX
//   python.js      Python
//   java.js        Java
//   csharp.js      C#
// Each runs on the tree the symbol extractor already parsed (no extra parse)
// through the shared engine in common.js. An assignment is
//   { enumName, field, memberAccess, guardValues, assignedValue, functionName, line }
// and Extract files writes it to raw_status_assignment (Schema.ddl).
// memberAccess (QFP-005) is true when the target has a receiver
// (`this.status`, `self.status`, `o.status`) or is a Java setter call, false
// for a bare name.
//
// What is recorded: an assignment of an enum member (`Status.PAID`, whose
// qualifier starts with a capital) or a plain string literal to a field
// (`o.status = ...`, `this.status`, `self.status`, bare `status`; Java
// `setStatus(x)`), when the assignment sits under a guard on the SAME field
// (same name, same receiver, with `this` / `self` / no receiver alike):
//   - an if (or else-if / elif) whose condition tests the field with
//     == / === / is / equals(), where `a || b` gives the values of both
//     sides and `a && b` the side that tests the field;
//   - a multi-value test: Python `in (A, B)`, JS `[A, B].includes(f)`,
//     Java `EnumSet.of(A, B).contains(f)` / `List.of` / `Set.of` /
//     `Arrays.asList`, C# `f is A or B`;
//   - a switch / case (JS, Java, C#) or match / case (Python) on the field:
//     the case's labels plus the empty fall-through cases just before it;
//   - an arm of a Java or C# switch expression on the field whose result is
//     assigned back to the field (`status = switch (status) { case A -> B; }`).
// The nearest guard on the field wins; the search stops at the enclosing
// function. Being in an else branch, a default case or a `_` case is not a
// guard (the search goes on outwards).
//
// NOT recorded (deliberately): assignments with no guard on the same field
// (constructors, resets, `if (o.kind === A) o.status = B`), because they
// carry no "from" state and would add noise to the inferred machines.
// Assignments of anything other than an enum member or a string literal
// (variables, calls, computed values) are skipped too, and so are status
// changes made through ORMs, SQL or setters in other languages.
import { collectAssignments } from './common.js';
import { javascriptDialect } from './javascript.js';
import { pythonDialect } from './python.js';
import { javaDialect } from './java.js';
import { csharpDialect } from './csharp.js';

/** Dialect by language (raw_blob.language / grammar id). */
const DIALECTS = Object.freeze({
  javascript: javascriptDialect,
  typescript: javascriptDialect,
  tsx: javascriptDialect,
  python: pythonDialect,
  java: javaDialect,
  c_sharp: csharpDialect,
});

/** Languages with a status assignment rule. */
export const STATUS_ASSIGNMENT_LANGUAGES = Object.freeze(Object.keys(DIALECTS));

/**
 * Guarded status assignments in a parsed blob, by line. Never throws: a
 * failing rule yields no assignments, so the rest of the blob's facts are
 * still written.
 *
 * @param {{ language: string, root: object }} args
 * @returns {Array<{enumName: string|null, field: string, guardValues: string[], assignedValue: string,
 *                  functionName: string|null, line: number}>}
 */
export function extractStatusAssignments({ language, root }) {
  const dialect = DIALECTS[language];
  if (!dialect || !root) return [];
  try {
    return collectAssignments(root, dialect);
  } catch {
    return [];
  }
}
