// Code map locks are computed from the analysed tree, never the working tree
// or model output. Callers supply the repo's Epic 15 exclusion patterns.
import { createHash } from 'node:crypto';
import { createPathMatcher, normalisePatterns } from '../../../shared/files/pathExclusions.js';

function normaliseScope(scope = '') {
  if (typeof scope !== 'string' || /^[A-Za-z]:|^[/\\]/.test(scope)) {
    throw new TypeError('Code map scope must be a repository-relative path');
  }
  const parts = scope.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.');
  if (parts.includes('..')) throw new TypeError('Code map scope must stay inside the repository');
  return parts.join('/');
}

const exclusions = (excluded = []) => normalisePatterns([...excluded, '.ombutocode/']).sort();

/**
 * SHA-256 of UTF-8 `path NUL blob_sha LF` records, in SQLite BINARY path
 * order. Scope is a repo-relative folder ('' or '.' means the whole repo).
 * Module keys are repo-relative paths of its immediate children: folders
 * group their descendants, and direct files each form their own module.
 * Exclusions remain relative to the repo root, even for a narrower scope.
 */
export function computeFingerprints(db, commit, { scope = '', excluded = [] } = {}) {
  const root = normaliseScope(scope);
  const isExcluded = createPathMatcher(exclusions(excluded));
  const hashes = new Map();
  const rows = db.prepare('SELECT path, blob_sha FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path COLLATE BINARY');
  for (const row of rows.iterate(commit)) {
    if (isExcluded(row.path)) continue;
    if (root && row.path !== root && !row.path.startsWith(`${root}/`)) continue;
    const relative = root && row.path !== root ? row.path.slice(root.length + 1) : row.path;
    const module = root && row.path !== root ? `${root}/${relative.split('/')[0]}` : relative.split('/')[0];
    if (!hashes.has(module)) hashes.set(module, createHash('sha256'));
    hashes.get(module).update(`${row.path}\0${row.blob_sha}\n`, 'utf8');
  }
  return Object.fromEntries([...hashes].map(([module, hash]) => [module, hash.digest('hex')]));
}

/** Build a serialisable lock; generated_at is epoch milliseconds. */
export function buildLock(db, commit, { scope = '', excluded = [], worktree_dirty = false, generated_at = Date.now() } = {}) {
  const root = normaliseScope(scope);
  const patterns = exclusions(excluded);
  return {
    commit,
    worktree_dirty: Boolean(worktree_dirty),
    generated_at,
    scope: root,
    excluded: patterns,
    algorithm: 'sha256',
    fingerprints: computeFingerprints(db, commit, { scope: root, excluded: patterns }),
  };
}

/** Compare locks without mutating either input. No previous lock means all added. */
export function staleModules(latestLock, currentFingerprints) {
  const previous = latestLock?.fingerprints ?? {};
  const current = Object.keys(currentFingerprints).sort();
  return {
    changed: current.filter((module) => Object.hasOwn(previous, module) && previous[module] !== currentFingerprints[module]),
    added: current.filter((module) => !Object.hasOwn(previous, module)),
    removed: Object.keys(previous).filter((module) => !Object.hasOwn(currentFingerprints, module)).sort(),
  };
}
