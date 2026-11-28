// Pure view-model for git history in the renderer (epic 3 FR-022, FR-023):
// the "History unavailable" copy shared by Indexing, Hotspots and the Files
// History tab, and the Files History tab's monthly bars and commit rows.
// No DOM, no IPC, no Vue (tests/unit/renderer/historyModel.test.js).
//
// Reasons come from two places, with the same text:
//   - HISTORY_STATUS (src/main/queries/historyQueries.js getHistoryStatus):
//     { available, reason: 'shallow'|'git_error'|'not_analysed'|null, message };
//   - the run model (src/renderer/lib/indexingModel.js): the extract_history
//     stage skipped with a reason, or failed.
// The worker's reason (src/worker/stages/extractHistory.js) starts with
// "History unavailable: "; the views show that as the title, so it is
// stripped from the reason.
import { authorKindBadge } from './authorKindModel.js';

export const HISTORY_UNAVAILABLE = 'History unavailable';

/** STAGE_SKIPPED reason the stage runner uses for a stage with no implementation. */
const NOT_IMPLEMENTED = 'not implemented';

const FALLBACK = {
  shallow:
    'This repository is a shallow clone, so only part of its git history is present. Complexity results are still available.',
  git_error: 'Git could not read this repository’s history. Complexity results are still available.',
  not_analysed: 'Git history has not been analysed for this commit yet.',
};

const stripTitle = (message) =>
  typeof message === 'string' ? message.replace(/^\s*History unavailable:\s*/i, '').trim() : '';

/**
 * "History unavailable" copy for a HISTORY_STATUS answer. Null while the
 * status is unknown (no bridge, still loading) or when history is available.
 * @param {{available: boolean, reason: string|null, message: string|null}|null|undefined} status
 * @returns {{title: string, reason: string, kind: 'shallow'|'git_error'|'not_analysed'}|null}
 */
export function historyUnavailable(status) {
  if (!status || status.available) return null;
  const kind = status.reason === 'shallow' || status.reason === 'git_error' ? status.reason : 'not_analysed';
  return { title: HISTORY_UNAVAILABLE, kind, reason: stripTitle(status.message) || FALLBACK[kind] };
}

/**
 * Why the run could not read git history, from its extract_history stage:
 * skipped with a reason (shallow clone, git error) or failed. Null while the
 * stage is pending or running, when it completed, or when it is not built.
 * @param {{stages: Array<{id: string, status: string, message: string|null, error: string|null}>}|null} run
 * @returns {{title: string, reason: string, kind: 'shallow'|'git_error'}|null}
 */
export function historyIssue(run) {
  const stage = run?.stages?.find((s) => s.id === 'extract_history');
  if (!stage) return null;
  let text;
  if (stage.status === 'failed') text = stage.error;
  else if (stage.status === 'skipped' && stage.message && stage.message !== NOT_IMPLEMENTED) text = stage.message;
  else return null;
  const kind = /shallow/i.test(text || '') ? 'shallow' : 'git_error';
  return { title: HISTORY_UNAVAILABLE, kind, reason: stripTitle(text) || FALLBACK[kind] };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM' → "Mar ’26". */
export function formatMonth(key) {
  const [y, m] = String(key || '').split('-').map(Number);
  if (!Number.isInteger(y) || !(m >= 1 && m <= 12)) return String(key || '');
  return `${MONTHS[m - 1]} ’${String(y).slice(-2)}`;
}

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/**
 * Files History tab bars from getFileHistory's `months` (contiguous, oldest
 * first): height relative to the busiest month, a tooltip, and the first and
 * last month labels for the axis.
 * @param {Array<{month: string, commits: number}>|null|undefined} months
 */
export function monthBars(months) {
  const list = Array.isArray(months) ? months : [];
  if (list.length === 0) return { bars: [], first: '', last: '' };
  const max = Math.max(1, ...list.map((m) => m.commits || 0));
  const bars = list.map((m) => ({
    month: m.month,
    commits: m.commits,
    h: `${Math.round(((m.commits || 0) / max) * 100)}%`,
    tip: `${plural(m.commits || 0, 'commit', 'commits')} · ${formatMonth(m.month)}`,
  }));
  return { bars, first: formatMonth(list[0].month), last: formatMonth(list[list.length - 1].month) };
}

const isoDate = (seconds) => (Number.isFinite(seconds) ? new Date(seconds * 1000).toISOString().slice(0, 10) : '');

/**
 * Files History tab rows from getFileHistory's `commits` (newest first):
 * subject, short sha, author, date (UTC, authored), +added / −deleted
 * ("binary" when git reported no line counts), and the file's earlier path
 * when the commit touched it under another name.
 * @param {Array<object>|null|undefined} commits
 * @param {string} [currentPath]
 */
export function commitRows(commits, currentPath) {
  if (!Array.isArray(commits)) return [];
  return commits.map((c) => {
    const binary = c.linesAdded === null && c.linesDeleted === null;
    return {
      key: c.sha,
      subject: c.subject || '(no subject)',
      sha: String(c.sha || '').slice(0, 7),
      author: c.authorName || '',
      // Bot / AI agent badge (AUTHID-011, epic 46 FR-229); null for a human.
      badge: authorKindBadge(c.authorKind),
      date: isoDate(c.authoredAt ?? c.committedAt),
      added: binary ? 'binary' : `+${(c.linesAdded ?? 0).toLocaleString()}`,
      deleted: binary ? '' : `−${(c.linesDeleted ?? 0).toLocaleString()}`,
      isFix: Boolean(c.isFix),
      renamedFrom: currentPath && c.path && c.path !== currentPath ? c.path : null,
    };
  });
}
