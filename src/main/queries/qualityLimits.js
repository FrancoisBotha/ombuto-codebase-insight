// Row caps shared by the Code Quality list queries (qualityQueries.js and
// duplicationQueries.js). Every list response reports its cap.

/** Default and largest number of rows a list query returns. */
export const DEFAULT_QUALITY_LIMIT = 500;
export const MAX_QUALITY_LIMIT = 5000;

/** A requested row count as an integer in 1..MAX_QUALITY_LIMIT; the default when missing or not a number. */
export function clampLimit(value) {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n)) return DEFAULT_QUALITY_LIMIT;
  return Math.min(MAX_QUALITY_LIMIT, Math.max(1, Math.floor(n)));
}
