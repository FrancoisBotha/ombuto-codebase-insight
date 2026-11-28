// Pure view-model for the Commit History screen (epic 4 FR-027): the stat
// strip, the 26-week heatmap, the insight cards, the git graph geometry from
// the lane layout (src/shared/history/gitGraph.js), the commit list rows and
// the commit inspector. No DOM, no IPC, no Vue
// (tests/unit/renderer/commitHistoryModel.test.js).
//
// Inputs are the history:* query answers (src/main/queries/commitHistoryQueries.js).
// History is HEAD only and the schema stores no refs, so there are no branch
// or tag pills and the inspector's branch, the long-lived-branch card and the
// AI summary are '—'.
//
// Author kinds (AUTHID-011, epic 46 FR-229): list rows and the inspector carry
// a `badge` ("Bot" / "AI agent", lib/authorKindModel.js) for bot and agent
// commits, null for humans, and `authorTip` with the identity's name.
import { OFF_HOURS_END_HOUR, OFF_HOURS_START_HOUR } from '../../shared/history/commitNotes.js';
import { authorKindBadge } from './authorKindModel.js';

export const DASH = '—';

/** Row height of the commit list and git graph, px. */
export const ROW_HEIGHT = 34;

/** Heatmap colours, level 0 (no commits) to 4 (busiest). */
export const HEAT_COLORS = ['#232a31', '#1d4436', '#28694f', '#3f9068', '#6dd4a0'];

/** Lane colours, cycled; the overflow column is muted. */
export const LANE_COLORS = ['var(--om-mint)', 'var(--om-blue)', 'var(--om-tone-yellow-fg)', 'var(--om-tone-orange-fg)'];
const OVERFLOW_COLOR = 'var(--om-text-muted)';

const num = (n) => (Number.isFinite(n) ? Math.round(n).toLocaleString() : DASH);
const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const pct = (share) => `${Math.round(share * 100)}%`;
const hh = (h) => `${String(h).padStart(2, '0')}:00`;

/** A commit author's tooltip: the name and email git recorded, the identity's name when it differs, and the kind badge. */
function authorTip(c) {
  const badge = authorKindBadge(c.authorKind);
  const parts = [c.authorEmail ? `${c.authorName || ''} <${c.authorEmail}>` : c.authorName || ''];
  if (c.identityName && c.identityName !== c.authorName) parts.push(`identity: ${c.identityName}`);
  if (badge) parts.push(badge.label);
  return parts.filter(Boolean).join(' · ');
}

// --- stat strip ----------------------------------------------------------------------

/**
 * The six stat cells from history:stats. Every value is '—' without history.
 * @param {object|null|undefined} stats
 * @returns {Array<{key: string, label: string, value: string, sub: string, warn: boolean}>}
 */
export function statStrip(stats) {
  const s = stats && stats.historyAvailable !== false ? stats : null;
  const days = s?.windowDays ?? 90;
  const cell = (key, label, value, sub, warn = false) => ({ key, label, value, sub, warn });

  let trend = '';
  if (s && Number.isFinite(s.commits) && Number.isFinite(s.commitsPrior)) {
    if (s.commitsPrior === 0) trend = s.commits > 0 ? `no commits in prior ${days}d` : '';
    else {
      const change = Math.round(((s.commits - s.commitsPrior) / s.commitsPrior) * 100);
      trend = `${change >= 0 ? '▲' : '▼'} ${Math.abs(change)}% vs prior ${days}d`;
    }
  }
  const prs = s?.mergedPrs;
  const size = s?.avgSize;
  const off = s?.offHours;
  return [
    cell('commits', `Commits · ${days}d`, num(s?.commits), trend),
    cell('authors', 'Active Authors', num(s?.activeAuthors), Number.isFinite(s?.totalAuthors) ? `of ${s.totalAuthors.toLocaleString()} total` : ''),
    cell('prs', 'Merged PRs · est.', prs ? `~${prs.count.toLocaleString()}` : DASH,
      prs ? `estimate · ${plural(prs.merges, 'merge', 'merges')} + ${plural(prs.prSubjects, 'PR subject', 'PR subjects')}` : 'estimate from merges and PR subjects'),
    cell('reverts', 'Reverts', num(s?.reverts), s ? `in ${days} days` : '', (s?.reverts ?? 0) > 0),
    cell('size', 'Avg Size', size ? `+${num(size.added)} / −${num(size.deleted)}` : DASH, 'lines per commit'),
    cell('offHours', 'Off-Hours', off ? pct(off.share) : DASH, `after ${hh(OFF_HOURS_START_HOUR)}, before ${hh(OFF_HOURS_END_HOUR)} or weekends`),
  ];
}

// --- heatmap -------------------------------------------------------------------------

/**
 * The heatmap columns from history:heatmap: level 0..4 relative to the busiest
 * day, a tooltip, and `future` for HEAD's week's days after HEAD.
 * @param {object|null|undefined} heatmap
 */
export function heatmapWeeks(heatmap) {
  if (!heatmap || heatmap.historyAvailable === false || !Array.isArray(heatmap.weeks)) return [];
  const max = Math.max(1, heatmap.max || 0);
  return heatmap.weeks.map((w) => ({
    key: w.weekStart,
    days: w.days.map((d) => {
      if (d.commits === null || d.commits === undefined) return { date: d.date, commits: null, level: 0, future: true, bg: 'transparent', tip: d.date };
      const level = d.commits === 0 ? 0 : Math.max(1, Math.min(4, Math.ceil((d.commits / max) * 4)));
      return { date: d.date, commits: d.commits, level, future: false, bg: HEAT_COLORS[level], tip: `${d.date} · ${plural(d.commits, 'commit', 'commits')}` };
    }),
  }));
}

// --- insight cards -------------------------------------------------------------------

/**
 * Reverts, the long-lived-branch card (always disabled: no refs) and review
 * concentration, from history:insights.
 * @param {object|null|undefined} insights
 * @returns {Array<{key: string, icon: string, sev: 'warning'|'info', title: string, detail: string, disabled: boolean}>}
 */
export function insightCards(insights) {
  const ok = insights && insights.historyAvailable !== false;
  const days = insights?.windowDays ?? 90;
  const r = ok ? insights.reverts : null;
  const rc = ok ? insights.reviewConcentration : null;

  const reverts = {
    key: 'reverts', icon: 'mdi-undo-variant', disabled: false,
    sev: r?.count ? 'warning' : 'info',
    title: r ? (r.count ? `${plural(r.count, 'revert', 'reverts')} in ${days} days` : `No reverts in ${days} days`) : 'Reverts',
    detail: r?.topFile ? `${r.topFile.reverts.toLocaleString()} touch ${r.topFile.path}` : DASH,
  };
  const branch = {
    key: 'branch', icon: 'mdi-source-branch', sev: 'info', disabled: true,
    title: 'Long-lived branch', detail: DASH,
    note: 'Branch refs are not analysed; history is HEAD only.',
  };
  let detail = DASH;
  if (rc && rc.merges > 0 && rc.top.length > 0) {
    const names = rc.top.map((t) => t.name).join(', ');
    detail = `${pct(rc.topShare)} of ${plural(rc.merges, 'merged PR', 'merged PRs')} (est.) merged by ${names}`;
  } else if (rc) {
    detail = `No merged PRs in ${days} days`;
  }
  const review = {
    key: 'review', icon: 'mdi-account-clock-outline', disabled: false,
    sev: rc && rc.merges > 0 && rc.topShare >= 0.5 ? 'warning' : 'info',
    title: 'Reviews concentrate', detail,
  };
  return [reverts, branch, review];
}

// --- git graph -----------------------------------------------------------------------

const laneX = (l) => 14 + l * 16;
const rowY = (i) => i * ROW_HEIGHT + ROW_HEIGHT / 2;
const curveD = (x1, y1, x2, y2) => `M${x1} ${y1}C${x1} ${(y1 + y2) / 2},${x2} ${(y1 + y2) / 2},${x2} ${y2}`;

/**
 * SVG geometry for layoutGitGraph's rows: straight segments for edges that
 * stay in their lane, beziers for forks and merges, a node per commit (merges
 * hollow) and a ring around the selected commit. The last row's edges run to
 * the bottom of the graph (their parents are on a later page).
 *
 * @param {{rows: Array<{sha: string, lane: number, isMerge: boolean, overflow: boolean, edges: Array<{from: number, to: number}>}>,
 *          laneCount: number, maxLanes: number}} layout
 * @param {string|null} selectedSha
 */
export function graphGeometry(layout, selectedSha) {
  const rows = layout?.rows ?? [];
  const maxLanes = layout?.maxLanes ?? Infinity;
  const color = (l) => (l >= maxLanes ? OVERFLOW_COLOR : LANE_COLORS[l % LANE_COLORS.length]);
  const lines = [];
  const curves = [];
  const circles = [];
  const height = rows.length * ROW_HEIGHT;
  rows.forEach((r, i) => {
    const y1 = rowY(i);
    const y2 = i + 1 < rows.length ? rowY(i + 1) : height;
    for (const e of r.edges) {
      const key = `${r.sha}:${e.from}>${e.to}`;
      if (e.from === e.to) lines.push({ key, x1: laneX(e.from), y1, x2: laneX(e.to), y2, c: color(e.from) });
      else curves.push({ key, d: curveD(laneX(e.from), y1, laneX(e.to), y2), c: color(Math.max(e.from, e.to)) });
    }
  });
  rows.forEach((r, i) => {
    const cx = laneX(r.lane);
    const cy = rowY(i);
    const c = color(r.lane);
    if (r.sha === selectedSha) circles.push({ key: `ring:${r.sha}`, sha: r.sha, ring: true, cx, cy, r: 8, fill: 'none', stroke: 'var(--om-text-strong)', sw: 1.5 });
    circles.push({ key: `node:${r.sha}`, sha: r.sha, ring: false, merge: r.isMerge, cx, cy, r: r.isMerge ? 5 : 4, fill: r.isMerge ? 'var(--om-card)' : c, stroke: c, sw: 2 });
  });
  const laneCount = Math.max(1, layout?.laneCount ?? 1);
  return { width: laneX(laneCount - 1) + 14, height, lines, curves, circles };
}

// --- list rows -----------------------------------------------------------------------

/**
 * "just now", "5 minutes ago", "2 hours ago", "3 days ago", "4 weeks ago",
 * "6 months ago", "2 years ago".
 * @param {number} seconds  epoch seconds
 * @param {number} nowSeconds
 */
export function formatAgo(seconds, nowSeconds) {
  if (!Number.isFinite(seconds)) return '';
  const d = Math.max(0, nowSeconds - seconds);
  const units = [[365 * 86_400, 'year'], [30 * 86_400, 'month'], [7 * 86_400, 'week'], [86_400, 'day'], [3600, 'hour'], [60, 'minute']];
  for (const [size, name] of units) {
    const n = Math.floor(d / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

/**
 * Commit list rows from history:commits pages.
 * @param {Array<object>} commits
 * @param {string|null} selectedSha
 * @param {number} nowSeconds
 */
export function listRows(commits, selectedSha, nowSeconds) {
  return (commits ?? []).map((c) => ({
    sha: c.sha,
    short: String(c.sha).slice(0, 7),
    subject: c.subject || '(no subject)',
    author: c.authorName || '',
    authorTip: authorTip(c),
    badge: authorKindBadge(c.authorKind),
    when: formatAgo(c.authoredAt ?? c.committedAt, nowSeconds),
    added: `+${(c.linesAdded ?? 0).toLocaleString()}`,
    deleted: `−${(c.linesDeleted ?? 0).toLocaleString()}`,
    isMerge: Boolean(c.isMerge),
    isRevert: Boolean(c.isRevert),
    selected: c.sha === selectedSha,
  }));
}

// --- inspector -----------------------------------------------------------------------

const fileName = (p) => p.split('/').pop();

function noteText(n) {
  if (n.kind === 'revert') return n.revertedSha ? `Revert — reverts ${n.revertedSha.slice(0, 7)}` : 'Revert';
  if (n.kind === 'large_change') return `Large change · ${n.lines.toLocaleString()} lines (≥ ${n.threshold.toLocaleString()})`;
  if (n.kind === 'hotspot_touched') return `Changes hotspot ${n.paths.map(fileName).join(', ')}`;
  if (n.kind === 'hotspot_untested') return `Hotspot touched without tests · ${n.paths.map(fileName).join(', ')}`;
  return '';
}

const NOTE_TONE = {
  revert: ['WARNING', 'yellow'],
  large_change: ['INFO', 'blue'],
  hotspot_touched: ['WARNING', 'yellow'],
  hotspot_untested: ['WARNING', 'yellow'],
};

const fmtDate = (s) => (Number.isFinite(s) ? new Date(s * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : '');

/**
 * The inspector from history:commit-detail: hash, subject and body, author,
 * +/-, auto-notes, and the files changed with split +/- bars and hotspot dots.
 * Deleted files can't be opened in Files (not at HEAD).
 * @param {object|null|undefined} detail
 * @param {number} [nowSeconds]
 */
export function inspectorModel(detail, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!detail) return null;
  const files = (detail.files ?? []).map((f) => {
    const binary = f.linesAdded === null && f.linesDeleted === null;
    const a = f.linesAdded ?? 0;
    const d = f.linesDeleted ?? 0;
    const t = Math.max(1, a + d);
    const parts = f.path.split('/');
    return {
      path: f.path,
      name: parts.pop(),
      dir: parts.join('/'),
      oldPath: f.oldPath ?? null,
      binary,
      a: binary ? 'binary' : `+${a.toLocaleString()}`,
      d: binary ? '' : `−${d.toLocaleString()}`,
      aw: binary ? '0%' : `${Math.round((a / t) * 100)}%`,
      dw: binary ? '0%' : `${Math.round((d / t) * 100)}%`,
      hot: Boolean(f.isHotspot),
      openable: f.changeType !== 'D',
    };
  });
  return {
    sha: detail.sha,
    short: String(detail.sha).slice(0, 7),
    subject: detail.subject || '(no subject)',
    body: detail.body || '',
    author: detail.authorName || '',
    authorTip: authorTip(detail),
    badge: authorKindBadge(detail.authorKind),
    committer: detail.committerName && detail.committerName !== detail.authorName ? detail.committerName : '',
    when: formatAgo(detail.authoredAt ?? detail.committedAt, nowSeconds),
    date: fmtDate(detail.authoredAt ?? detail.committedAt),
    added: `+${(detail.linesAdded ?? 0).toLocaleString()}`,
    deleted: `−${(detail.linesDeleted ?? 0).toLocaleString()}`,
    branch: DASH,
    isMerge: Boolean(detail.isMerge),
    notes: (detail.notes ?? []).map((n) => ({ kind: n.kind, sev: NOTE_TONE[n.kind]?.[0] ?? 'INFO', tone: NOTE_TONE[n.kind]?.[1] ?? 'blue', text: noteText(n) })),
    files,
    nf: plural(files.length, 'file', 'files'),
  };
}
