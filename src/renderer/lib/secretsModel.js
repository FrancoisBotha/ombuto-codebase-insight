// View-model for the Dependencies screen's Secrets tab (SECRT-006, epic 9
// FR-058). Pure functions over the secrets:list payload (SECRT-005,
// src/main/queries/secretQueries.js): severity badge from the shared severity
// system (CRITICAL for provider keys, WARNING for entropy-only hits), file:line,
// masked preview, first-seen commit, filter pills, search, sorting and the
// empty-state copy. Only masked previews ever reach here (NFR-015).
//
// Dismissals (QFP-008, epic 51 FR-255, over the QFP-007 payload): each finding
// carries its fingerprint, `dismissed` and `reason`. The default list (All /
// Critical / Warning) shows active findings only and its counts are active
// counts; the "Dismissed" filter shows the dismissed ones, with Restore.
import { SEV } from './constants.js';

/** The reasons a user can give (user_finding_dismissal.reason), in button order. */
export const SECRET_DISMISS_REASONS = Object.freeze([
  Object.freeze({ k: 'not_a_problem', l: 'Not a problem', tip: 'Hide this finding: it is not a secret' }),
  Object.freeze({ k: 'intended', l: 'Intended', tip: 'Hide this finding: the value is here on purpose' }),
]);

const REASON_LABEL = Object.freeze(Object.fromEntries(SECRET_DISMISS_REASONS.map((r) => [r.k, r.l])));

/** The filter key of the Dismissed view. */
export const SECRET_DISMISSED = 'dismissed';

/** Shown after a dismiss or restore: the score is computed by the reporting stage. */
export const SECRET_SCORE_NOTE =
  'The Secrets score on the Overview updates when the reporting stage re-runs. Re-analyse to apply it now.';

/** Severity pills: key, label, count field in `counts` (null: active total). */
export const SECRET_FILTERS = Object.freeze([
  { k: 'all', l: 'All', count: null },
  { k: 'critical', l: 'Critical', count: 'critical' },
  { k: 'warning', l: 'Warning', count: 'warning' },
]);

/** Table columns: key, header label, first-click direction. */
export const SECRET_COLUMNS = Object.freeze([
  { k: 'sev', l: 'Severity', dir: -1 },
  { k: 'rule', l: 'Rule', dir: 1 },
  { k: 'loc', l: 'Location', dir: 1 },
  { k: 'preview', l: 'Masked Preview', dir: 1 },
  { k: 'first', l: 'First Seen', dir: -1 },
]);

const toneOf = (f) => (f?.tone === 'critical' || (f?.tone === undefined && f?.severity === 'provider') ? 'critical' : 'warning');

const fmtDay = (s) => (Number.isFinite(s) ? new Date(s * 1000).toISOString().slice(0, 10) : '');

/** One table row for a finding. `first` is null without blame for the line. */
export function secretRow(f) {
  const tone = toneOf(f);
  const sev = SEV[tone];
  const fs = f.firstSeen;
  return {
    key: f.id ?? `${f.path}:${f.line}:${f.ruleId}`,
    ruleId: f.ruleId,
    rule: f.ruleLabel || f.ruleId,
    tone,
    sev: { label: sev.label, tone: sev.tone, icon: sev.icon, rank: sev.rank },
    path: f.path,
    line: f.line,
    loc: `${f.path}:${f.line}`,
    preview: f.maskedPreview ?? '',
    first: fs?.sha
      ? { sha: fs.shortSha || fs.sha.slice(0, 7), full: fs.sha, subject: fs.subject ?? '', date: fmtDay(fs.committedAt), at: Number.isFinite(fs.committedAt) ? fs.committedAt : null }
      : null,
    fingerprint: typeof f.fingerprint === 'string' && f.fingerprint ? f.fingerprint : null,
    dismissed: f.dismissed === true,
    reason: f.dismissed === true ? (f.reason ?? null) : null,
    reasonLabel: f.dismissed === true ? (REASON_LABEL[f.reason] ?? '') : '',
  };
}

/** Active findings in a secrets:list answer (an older payload without `active`: the total). */
const activeCount = (res) => (Number.isFinite(res?.active) ? res.active : (res?.total ?? 0) - (res?.dismissed ?? 0));

/** All / Critical / Warning pills with active counts from the query. */
export function secretPills(res, active) {
  return SECRET_FILTERS.map((p) => ({
    k: p.k,
    l: p.l,
    n: p.count ? (res?.counts?.[p.count] ?? 0) : activeCount(res),
    active: p.k === (active || 'all'),
  }));
}

/** The "Dismissed" filter, with the dismissed count beside it. */
export function secretDismissedFilter(res, active) {
  return { k: SECRET_DISMISSED, l: 'Dismissed', n: Number.isFinite(res?.dismissed) ? res.dismissed : 0, active: active === SECRET_DISMISSED };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The tab's summary line over active findings, e.g. "2 active findings · 1 critical, 1 warning"; '' without an answer. */
export function secretSummary(res) {
  if (!res) return '';
  const c = res.counts ?? {};
  return `${plural(activeCount(res), 'active finding', 'active findings')} · ${c.critical ?? 0} critical, ${c.warning ?? 0} warning`;
}

/** The line under an empty filtered list. */
export function secretNoMatch(res, filter, q) {
  const searching = String(q ?? '').trim() !== '';
  if (filter === SECRET_DISMISSED) return searching ? 'No dismissed findings match this search.' : 'No dismissed findings.';
  const dismissed = Number.isFinite(res?.dismissed) ? res.dismissed : 0;
  if (!searching && activeCount(res) === 0 && dismissed > 0) {
    return `No active findings. ${dismissed} dismissed: see the Dismissed filter.`;
  }
  return 'No findings match this filter.';
}

/**
 * Severity pill (or the Dismissed view) plus a case-insensitive search over
 * path, rule and preview. Every view but Dismissed shows active findings only.
 */
export function filterSecrets(rows, filter, q) {
  const needle = String(q ?? '').trim().toLowerCase();
  const dismissedView = filter === SECRET_DISMISSED;
  return rows.filter((r) => {
    if (!!r.dismissed !== dismissedView) return false;
    if (!dismissedView && filter && filter !== 'all' && r.tone !== filter) return false;
    if (!needle) return true;
    return [r.loc, r.rule, r.ruleId, r.preview].some((s) => String(s ?? '').toLowerCase().includes(needle));
  });
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byLoc = (a, b) => cmp(a.path, b.path) || a.line - b.line;
const KEYS = {
  sev: (a, b) => a.sev.rank - b.sev.rank,
  rule: (a, b) => cmp(a.rule.toLowerCase(), b.rule.toLowerCase()),
  loc: () => 0,
  preview: (a, b) => cmp(a.preview, b.preview),
  first: (a, b) => (a.first?.at ?? -Infinity) - (b.first?.at ?? -Infinity),
};

/**
 * Sorted copy. `dir` 1 ascending, -1 descending on the chosen key; ties break
 * on location ascending (for 'loc' the direction applies to location itself).
 */
export function sortSecrets(rows, key, dir) {
  const k = KEYS[key] ? key : 'sev';
  const d = dir < 0 ? -1 : 1;
  return [...rows].sort((a, b) => (k === 'loc' ? d * byLoc(a, b) : d * KEYS[k](a, b) || byLoc(a, b)));
}

/** Empty-state copy: the scan was turned off in Settings, or nothing was found. */
export function secretEmpty({ scanEnabled }) {
  if (scanEnabled === false) {
    return {
      k: 'off',
      title: 'The secret scan is turned off.',
      body: 'Secrets are not scanned while the scan is off. Turn on "Secret scan" in Settings → Analysis, then re-analyse the repository.',
    };
  }
  return {
    k: 'none',
    title: 'No secrets found.',
    body: 'The text files at the analysed commit were scanned with the built-in provider and high-entropy rules. Nothing matched.',
  };
}
