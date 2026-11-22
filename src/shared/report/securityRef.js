// report_risk.target_ref for a security finding (SECF-009, epic 29): the
// finding's location `path:start-end` (metric_security_finding path,
// start_line, end_line). A location rather than the row id, so Overview can
// open Files at the lines without a lookup and the ref stays the same across
// snapshots while the code does not move. Shared by the Load reporting
// provider (writes it) and the renderer's risk deep link (reads it).

/**
 * @param {{path: string, startLine: number, endLine: number}} f
 * @returns {string}
 */
export function formatSecurityRef({ path, startLine, endLine }) {
  return `${path}:${startLine}-${endLine}`;
}

/**
 * Parses `path:start-end` (the path may itself contain colons). Returns null
 * for anything else.
 *
 * @param {unknown} ref
 * @returns {{path: string, startLine: number, endLine: number} | null}
 */
export function parseSecurityRef(ref) {
  if (typeof ref !== 'string') return null;
  const m = /^(.+):(\d+)-(\d+)$/.exec(ref);
  if (!m) return null;
  const startLine = Number(m[2]);
  const endLine = Number(m[3]);
  if (startLine < 1 || endLine < startLine) return null;
  return { path: m[1], startLine, endLine };
}
