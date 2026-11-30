// The Pipeline partial-parse note (epic 53 D2, §6, CCPP-002): how many of the
// open commit's C/C++ files kept only the definitions that parsed cleanly,
// because macros left syntax errors, from the parse summary
// (pipeline:parse-summary), e.g. "3 C/C++ files parsed partially (macros)".
// null when there are none, so the note does not show. Pure.

/**
 * @param {{partialCFamilyFiles?: number}|null|undefined} summary
 * @returns {string|null}
 */
export function partialParseNote(summary) {
  const n = summary?.partialCFamilyFiles;
  if (!Number.isInteger(n) || n <= 0) return null;
  return `${n.toLocaleString()} C/C++ ${n === 1 ? 'file' : 'files'} parsed partially (macros)`;
}
