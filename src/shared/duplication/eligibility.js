// The commit's paths as the duplication detector and the coverage numbers see
// them (DUPACC-005). One policy for both, so the duplicated-line numerator and
// denominator have the scope detection had:
//   - inScope: a text blob, not generated or vendored (blob flag or path), in
//     a contract language. Detection admits these paths' fingerprints; a path
//     that did not parse has no token evidence and verifies as unavailable.
//   - eligible: inScope and parsed (contract.eligibleFile). These are the
//     paths that can hold verified instances, and the coverage denominator.
// Paths excluded from analysis never reach raw_tree_entry. Test files take part.
import { isGeneratedPath } from '../files/fileHeuristics.js';
import { LANGUAGES, eligibleFile } from './contract.js';

const PATHS_SQL = `
  SELECT t.path, t.blob_sha, b.language, b.parse_status, b.line_count
  FROM raw_tree_entry t
  JOIN raw_blob b ON b.blob_sha = t.blob_sha
  WHERE t.commit_sha = ? AND b.is_binary = 0 AND b.is_generated = 0
  ORDER BY t.path`;

/** The parser registry uses c_sharp; the contract uses csharp. */
export const contractLanguage = (language) => (language === 'c_sharp' ? 'csharp' : language);

/**
 * In-scope paths of a commit, in path order.
 * @returns {Generator<{path: string, blobSha: string, language: string, lineCount: number, eligible: boolean}>}
 */
export function* duplicationPaths(db, commitSha) {
  for (const r of db.prepare(PATHS_SQL).iterate(commitSha)) {
    const language = contractLanguage(r.language);
    if (isGeneratedPath(r.path) || !LANGUAGES.includes(language)) continue;
    yield { path: r.path, blobSha: r.blob_sha, language: r.language, lineCount: r.line_count ?? 0,
      eligible: eligibleFile({ path: r.path, language, parseStatus: r.parse_status }) };
  }
}

/** Eligible paths → physical line count, plus the totals (the coverage denominator). */
export function eligibleScope(db, commitSha) {
  const lines = new Map();
  let eligibleLines = 0;
  for (const p of duplicationPaths(db, commitSha)) {
    if (!p.eligible) continue;
    lines.set(p.path, p.lineCount);
    eligibleLines += p.lineCount;
  }
  return { lines, eligibleFiles: lines.size, eligibleLines };
}
