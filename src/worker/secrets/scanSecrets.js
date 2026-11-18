// Secret scan for the deps_secrets stage (SECRT-003, FR-057, NFR-015).
//
// Reads the commit's tree from raw_tree_entry and each text blob from
// raw_blob_content (written by Extract files), runs the shared secret-rules
// module (src/shared/secretRules.js) over it and writes metric_secret_finding.
//
// - Skipped: paths matching the run's exclusions (ctx.isExcluded), lockfiles
//   (full of hashes the entropy rule would trip on), generated / vendored /
//   minified files (raw_blob.is_generated or the path heuristics), binary
//   blobs and blobs with no stored text.
// - first_seen_sha: the commit raw_blame_range blames for the finding's line
//   (blob + path), or NULL when there is no blame for it.
// - The commit's previous findings are always deleted first, so a re-run
//   replaces them and a run with ctx.secretScan === false leaves none behind.
// - NFR-015: the detector returns only a masked preview and the entropy. This
//   module never puts file content or an error's message (which might quote
//   content) into a row, warning, log line or progress message.
// - A blob that fails to scan is named in a warning and skipped; the stage
//   never fails because of it.
import { detect as defaultDetect } from '../../shared/secretRules.js';
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';
import { defaultLockfileRegistry } from '../deps/lockfiles/index.js';

/** Blobs named in the warning; the rest are only counted. */
const MAX_NAMED_FAILURES = 5;
/** Progress is reported every this many files (and at the end). */
const PROGRESS_EVERY = 50;

function buildWarning(failedPaths) {
  if (failedPaths.length === 0) return null;
  const named = failedPaths.slice(0, MAX_NAMED_FAILURES).join(', ');
  const more = failedPaths.length > MAX_NAMED_FAILURES ? ` and ${failedPaths.length - MAX_NAMED_FAILURES} more` : '';
  const noun = failedPaths.length === 1 ? 'file' : 'files';
  return `Secret scan skipped ${failedPaths.length} ${noun} it could not scan: ${named}${more}`;
}

/** Error kind only: the message itself might quote the scanned text. */
function errorKind(err) {
  return err && typeof err === 'object' && typeof err.name === 'string' && err.name !== '' ? err.name : 'Error';
}

/**
 * Scans the commit's text blobs for secrets. Runs inside the caller's transaction.
 *
 * @param {{db: import('better-sqlite3').Database, commitSha: string, secretScan?: boolean,
 *          isExcluded?: (path: string) => boolean,
 *          progress?: (p: {done?: number, total?: number, unit?: string, message?: string}) => void}} ctx
 * @param {{registry?: {formatForPath: (path: string) => object|null}, warn?: (message: string) => void,
 *          detectSecrets?: (text: string) => Array<object>}} [deps]
 *        registry: lockfile registry (lockfiles are skipped); detectSecrets: the detector (tests).
 * @returns {{rowsWritten: number, scanned: number, failures: string[], warning: string|null, skipped?: boolean}}
 */
export function scanSecrets(ctx, deps = {}) {
  const { db, commitSha } = ctx;
  const isExcluded = typeof ctx.isExcluded === 'function' ? ctx.isExcluded : () => false;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  const registry = deps.registry ?? defaultLockfileRegistry;
  const warn = deps.warn ?? ((message) => console.warn(message));
  const detect = deps.detectSecrets ?? defaultDetect;

  db.prepare('DELETE FROM metric_secret_finding WHERE commit_sha = ?').run(commitSha);

  if (ctx.secretScan === false) {
    progress({ message: 'Secret scan is off' });
    return { rowsWritten: 0, scanned: 0, failures: [], warning: null, skipped: true };
  }

  const q = {
    tree: db.prepare(`
      SELECT t.path, t.blob_sha, b.is_binary, b.is_generated
      FROM raw_tree_entry t JOIN raw_blob b ON b.blob_sha = t.blob_sha
      WHERE t.commit_sha = ? ORDER BY t.path`),
    content: db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?'),
    blame: db.prepare(`
      SELECT commit_sha FROM raw_blame_range
      WHERE blob_sha = ? AND path = ? AND start_line <= ? AND start_line + line_count > ?
      ORDER BY start_line DESC LIMIT 1`),
    insert: db.prepare(`
      INSERT INTO metric_secret_finding (commit_sha, path, line, rule_id, masked_preview, entropy, first_seen_sha)
      VALUES (?, ?, ?, ?, ?, ?, ?)`),
  };

  const candidates = q.tree
    .all(commitSha)
    .filter(
      (r) =>
        !r.is_binary &&
        !r.is_generated &&
        !isExcluded(r.path) &&
        !isGeneratedPath(r.path) &&
        !registry.formatForPath(r.path),
    );

  const total = candidates.length;
  progress({ done: 0, total, unit: 'files', message: `Scanning ${total} file${total === 1 ? '' : 's'} for secrets` });

  // Same blob at several paths: detect once, record per path.
  const byBlob = new Map();
  const failures = [];
  let rowsWritten = 0;
  let scanned = 0;
  candidates.forEach(({ path, blob_sha: blobSha }, idx) => {
    let found = byBlob.get(blobSha);
    if (found === undefined) {
      try {
        const text = q.content.get(blobSha)?.content;
        found = typeof text === 'string' && text.length > 0 ? detect(text) ?? [] : [];
      } catch (err) {
        found = null;
        warn(`deps_secrets: could not scan ${path} for secrets (${errorKind(err)})`);
      }
      byBlob.set(blobSha, found);
    }
    if (found === null) {
      failures.push(path);
    } else {
      scanned++;
      for (const f of found) {
        const firstSeen = q.blame.get(blobSha, path, f.line, f.line)?.commit_sha ?? null;
        const entropy = Number.isFinite(f.entropy) ? f.entropy : null;
        q.insert.run(commitSha, path, f.line, f.ruleId, f.maskedPreview, entropy, firstSeen);
        rowsWritten++;
      }
    }
    const done = idx + 1;
    if (done === total || done % PROGRESS_EVERY === 0) {
      progress({ done, total, unit: 'files', message: `Scanning for secrets ${done} / ${total}` });
    }
  });

  return { rowsWritten, scanned, failures, warning: buildWarning(failures) };
}
