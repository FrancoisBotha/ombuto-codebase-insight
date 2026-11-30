// Lockfile extraction for the deps_secrets stage (DEPHL-001, FR-049).
//
// Reads the commit's tree from raw_tree_entry and the text of each lockfile
// (and its sibling manifest) from raw_blob_content, both written by Extract
// files. Nothing is read from disk and no package manager is run; lockfiles
// are parsed as text by the format registry (./lockfiles/index.js).
//
// - Paths matching the run's exclusions (ctx.isExcluded) are ignored. Extract
//   files already leaves them out of raw_tree_entry; the check is repeated so
//   the stage holds on its own. Lockfiles inside vendored or build folders
//   (node_modules/, vendor/ …) belong to someone else's package and are
//   ignored too.
// - Lockfiles in test code (DEPFX-001, epic 52 FR-257: the fileRoles `test`
//   rule, see ./lockfileScope.js) are test data. They are not parsed and their
//   blobs are not returned, so they get no dependency rows and no registry or
//   advisory lookup; their paths are returned (testLockfilePaths) and counted.
//   A vendored lockfile is not counted as a test lockfile.
// - raw_lockfile is keyed by blob sha. A blob already in raw_lockfile was
//   parsed by an earlier run (or another path in this one) and is not parsed
//   again; its rows still count towards rowsWritten so the figure is stable.
// - A lockfile that fails to parse is logged as a warning and skipped (no
//   raw_lockfile row, so a later run tries again). The stage finishes with
//   `{ rowsWritten, warning }` rather than failing the run.
// - A format may name fallback manifests (manifestAlternatives); the first
//   sibling that exists is read and its name passed as manifestName. A format
//   with versionOptional keeps entries that have no version (as '').
import { defaultLockfileRegistry } from './lockfiles/index.js';
import { finaliseEntries } from './lockfiles/common.js';
import { lockfileScope, LOCKFILE_SCOPE } from './lockfileScope.js';
import { testLockfilesText } from '../../shared/report/dependencyCheckText.js';

/** Malformed lockfiles named in the warning; the rest are only counted. */
const MAX_NAMED_FAILURES = 5;

function siblingPath(path, fileName) {
  const slash = path.lastIndexOf('/');
  return slash === -1 ? fileName : `${path.slice(0, slash + 1)}${fileName}`;
}

function buildWarning(failures) {
  if (failures.length === 0) return null;
  const named = failures
    .slice(0, MAX_NAMED_FAILURES)
    .map((f) => `${f.path} (${f.message})`)
    .join('; ');
  const more = failures.length > MAX_NAMED_FAILURES ? ` and ${failures.length - MAX_NAMED_FAILURES} more` : '';
  const noun = failures.length === 1 ? 'lockfile' : 'lockfiles';
  return `Skipped ${failures.length} malformed ${noun}: ${named}${more}`;
}

/**
 * Finds and parses the commit's lockfiles. Runs inside the caller's transaction.
 *
 * @param {{db: import('better-sqlite3').Database, commitSha: string,
 *          isExcluded?: (path: string) => boolean,
 *          progress?: (p: {done?: number, total?: number, unit?: string, message?: string}) => void}} ctx
 * @param {{registry?: ReturnType<typeof import('./lockfiles/index.js').createLockfileRegistry>,
 *          warn?: (message: string) => void}} [deps]
 * @returns {{rowsWritten: number, lockfiles: number, parsed: number, reused: number, failures: Array<{path: string, message: string}>,
 *            warning: string|null, blobShas: string[], testLockfilesSkipped: number, testLockfilePaths: string[]}}
 *          blobShas: the commit's lockfile blobs now in raw_lockfile; testLockfilePaths: the lockfile paths in
 *          test code left out (sorted), testLockfilesSkipped their count
 */
export function extractLockfiles(ctx, deps = {}) {
  const { db, commitSha } = ctx;
  const isExcluded = typeof ctx.isExcluded === 'function' ? ctx.isExcluded : () => false;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  const registry = deps.registry ?? defaultLockfileRegistry;
  const warn = deps.warn ?? ((message) => console.warn(message));

  const q = {
    tree: db.prepare('SELECT path, blob_sha FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path'),
    content: db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?'),
    hasLockfile: db.prepare('SELECT 1 AS present FROM raw_lockfile WHERE blob_sha = ?'),
    countEntries: db.prepare('SELECT count(*) AS n FROM raw_lockfile_entry WHERE blob_sha = ?'),
    insertLockfile: db.prepare('INSERT INTO raw_lockfile (blob_sha, ecosystem, format) VALUES (?, ?, ?)'),
    insertEntry: db.prepare(
      'INSERT INTO raw_lockfile_entry (blob_sha, package, version, is_direct, is_dev) VALUES (?, ?, ?, ?, ?)',
    ),
  };

  const tree = q.tree.all(commitSha).filter((r) => !isExcluded(r.path));
  const blobAt = new Map(tree.map((r) => [r.path, r.blob_sha]));

  // One candidate per lockfile blob: the first path (in path order) it sits at.
  const candidates = [];
  const seenBlobs = new Set();
  const testLockfilePaths = [];
  for (const r of tree) {
    const def = registry.formatForPath(r.path);
    if (!def) continue;
    const scope = lockfileScope(r.path);
    if (scope === LOCKFILE_SCOPE.VENDORED) continue;
    if (scope === LOCKFILE_SCOPE.TEST) {
      testLockfilePaths.push(r.path);
      continue;
    }
    if (seenBlobs.has(r.blob_sha)) continue;
    seenBlobs.add(r.blob_sha);
    candidates.push({ path: r.path, blobSha: r.blob_sha, def });
  }

  const total = candidates.length;
  const testNote = testLockfilesText(testLockfilePaths.length);
  progress({
    done: 0,
    total,
    unit: 'lockfiles',
    message: `Found ${total} lockfile${total === 1 ? '' : 's'}${testNote ? ` (${testNote})` : ''}`,
  });

  let rowsWritten = 0;
  let parsed = 0;
  let reused = 0;
  const failures = [];
  const blobShas = [];
  candidates.forEach(({ path, blobSha, def }, idx) => {
    if (q.hasLockfile.get(blobSha)) {
      rowsWritten += 1 + q.countEntries.get(blobSha).n;
      reused++;
      blobShas.push(blobSha);
    } else {
      try {
        const text = q.content.get(blobSha)?.content;
        if (typeof text !== 'string') throw new Error('no text content (binary file?)');
        let manifestText = null;
        let manifestName = null;
        // The first sibling manifest that exists (CCPP-009: conanfile.txt, then conanfile.py).
        for (const name of def.manifest ? [def.manifest, ...(def.manifestAlternatives ?? [])] : []) {
          const manifestSha = blobAt.get(siblingPath(path, name));
          if (!manifestSha) continue;
          manifestText = q.content.get(manifestSha)?.content ?? null;
          manifestName = name;
          break;
        }
        const entries = finaliseEntries(def.parse(text, { path, manifestText, manifestName }) ?? [], {
          allowMissingVersion: def.versionOptional === true,
        });
        q.insertLockfile.run(blobSha, def.ecosystem, def.format);
        for (const e of entries) q.insertEntry.run(blobSha, e.package, e.version, e.isDirect ? 1 : 0, e.isDev ? 1 : 0);
        rowsWritten += 1 + entries.length;
        parsed++;
        blobShas.push(blobSha);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        failures.push({ path, message });
        warn(`deps_secrets: skipped malformed ${def.format} lockfile ${path}: ${message}`);
      }
    }
    progress({ done: idx + 1, total, unit: 'lockfiles', message: `Reading lockfiles ${idx + 1} / ${total}` });
  });

  return {
    rowsWritten,
    lockfiles: total,
    parsed,
    reused,
    failures,
    warning: buildWarning(failures),
    blobShas,
    testLockfilesSkipped: testLockfilePaths.length,
    testLockfilePaths,
  };
}
