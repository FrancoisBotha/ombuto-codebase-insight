// Machine-authored and agent-assisted lines per file at HEAD (epic 46
// FR-226, AUTHID-006). Feeds metric_file.machine_lines and assisted_lines.
// Reported, not scored.
//
// From raw_blame_range for the file's exact (blob, path), each range's lines
// credited to the commit git blame named:
//   - machine: the commit's author identity (metric_author.kind) is bot or
//     agent;
//   - assisted: the author identity is human and the commit body's trailer
//     block has a Co-authored-by trailer naming an agent
//     (src/shared/history/commitTrailers.js).
// The two are disjoint, so machine + assisted never exceeds the blamed lines.
// Files without blame get NULL from the caller, never 0. Pure apart from
// `loadBlameCommitLines`, which reads raw_* only.
import { AUTHOR_KINDS } from '../../shared/history/authorIdentity.js';
import { hasAgentCoAuthor } from '../../shared/history/commitTrailers.js';

/**
 * @param {Iterable<{commitSha: string, authorId: number, body: string|null, lines: number}>} rows
 *   one file's blamed lines per commit
 * @param {Map<number, {kind: string}>} [identities]  author id -> identity (metric_author); missing = human
 * @param {Map<string, boolean>} [assistedCache]  commit sha -> hasAgentCoAuthor(body), shared across files
 * @returns {{machineLines: number, assistedLines: number, blamedLines: number}}
 */
export function computeMachineLines(rows, identities = new Map(), assistedCache = new Map()) {
  let machineLines = 0;
  let assistedLines = 0;
  let blamedLines = 0;
  for (const r of rows) {
    const lines = r.lines > 0 ? r.lines : 0;
    blamedLines += lines;
    const kind = identities.get(r.authorId)?.kind ?? AUTHOR_KINDS.HUMAN;
    if (kind !== AUTHOR_KINDS.HUMAN) {
      machineLines += lines;
      continue;
    }
    let assisted = assistedCache.get(r.commitSha);
    if (assisted === undefined) assistedCache.set(r.commitSha, (assisted = hasAgentCoAuthor(r.body)));
    if (assisted) assistedLines += lines;
  }
  return { machineLines, assistedLines, blamedLines };
}

/**
 * Blamed lines per commit per path for the files of `commitSha` that were
 * blamed, with each commit's author and body. Paths with no blame rows are
 * absent.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @returns {Map<string, Array<{commitSha: string, authorId: number, body: string|null, lines: number}>>}
 */
export function loadBlameCommitLines(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT t.path AS path, c.sha AS commitSha, c.author_id AS authorId, c.body AS body, SUM(r.line_count) AS lines
         FROM raw_tree_entry t
         JOIN raw_blame_range r ON r.blob_sha = t.blob_sha AND r.path = t.path
         JOIN raw_commit c ON c.sha = r.commit_sha
        WHERE t.commit_sha = ?
        GROUP BY t.path, c.sha`,
    )
    .all(commitSha);
  const byPath = new Map();
  for (const { path, ...row } of rows) {
    let list = byPath.get(path);
    if (!list) byPath.set(path, (list = []));
    list.push(row);
  }
  return byPath;
}
