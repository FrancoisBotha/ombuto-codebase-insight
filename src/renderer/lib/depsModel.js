// View-model for the Dependencies screen (DEPHL-009, epic 8 FR-053). Pure
// functions over the dependencies:* IPC results (src/main/queries/
// dependencyQueries.js): status badge, vulnerability badge, licence note,
// filter pills, search, column sorting and the "Used In" cell. No data for
// Package Size or Last Release exists in the schema, so those cells are "-".
import { STAT } from './constants.js';

export const DASH = '-';

/** Screen pill → the query flag it selects (flags come from dependencyQueries.js). */
export const DEP_FILTERS = Object.freeze([
  { k: 'all', l: 'All', flag: null, count: 'total' },
  { k: 'vuln', l: 'Vulnerable', flag: 'vulnerable', count: 'vulnerable' },
  { k: 'major', l: 'Major Behind', flag: 'major_behind', count: 'majorBehind' },
  { k: 'license', l: 'License Issues', flag: 'license_issue', count: 'licenseIssues' },
  { k: 'deprecated', l: 'Deprecated', flag: 'deprecated', count: 'deprecated' },
]);

/** Table columns: key, header label, alignment, first-click direction. */
export const DEP_COLUMNS = Object.freeze([
  { k: 'name', l: 'Package', al: 'left', dir: 1 },
  { k: 'cur', l: 'Current', al: 'left', dir: 1 },
  { k: 'latest', l: 'Latest', al: 'left', dir: 1 },
  { k: 'status', l: 'Status', al: 'left', dir: -1 },
  { k: 'vulns', l: 'Vulnerabilities', al: 'left', dir: -1 },
  { k: 'lic', l: 'License', al: 'left', dir: 1 },
  { k: 'size', l: 'Size', al: 'right', dir: -1 },
  { k: 'rel', l: 'Last Release', al: 'left', dir: -1 },
  { k: 'used', l: 'Used In', al: 'right', dir: -1 },
]);

const SEVERITY = Object.freeze({
  critical: { rank: 4, tone: 'red', label: 'CRITICAL' },
  high: { rank: 3, tone: 'orange', label: 'HIGH' },
  moderate: { rank: 2, tone: 'yellow', label: 'MODERATE' },
  low: { rank: 1, tone: 'blue', label: 'LOW' },
});

const NOT_CHECKED = Object.freeze({ k: 'not_checked', l: 'Not checked', tone: 'neutral', r: -1 });

const LICENSE_NOTES = Object.freeze({
  copyleft: 'Copyleft license',
  unknown: 'Unrecognised license',
  none: 'No license declared',
});

/** Stable key for one package version (ecosystem, package, version). */
export const versionKey = (r) => `${r.ecosystem}\u0000${r.package}\u0000${r.version}`;
/** Stable key for one package (Used In is per package, not per version). */
export const packageKey = (r) => `${r.ecosystem}\u0000${r.package}`;

const parts = (v) => String(v ?? '').replace(/^[^\d]*/, '').split(/[.+-]/).map((n) => Number.parseInt(n, 10));

/** Status badge: Not checked, Deprecated, Major / Minor / Patch behind or Up to date. */
export function depStatus(r) {
  if (r.checkStatus === 'not_checked') return NOT_CHECKED;
  if (r.isDeprecated) return { k: 'deprecated', ...STAT.deprecated };
  if (r.majorBehind > 0) return { k: 'major', ...STAT.major };
  if (r.isOutdated) {
    const [, curMinor] = parts(r.version);
    const [, latMinor] = parts(r.latestVersion);
    const minor = Number.isFinite(curMinor) && Number.isFinite(latMinor) && latMinor !== curMinor;
    return minor ? { k: 'minor', ...STAT.minor } : { k: 'patch', ...STAT.patch };
  }
  return { k: 'current', ...STAT.current };
}

/** Header counts: Critical, Warning (high + moderate), Major Behind. */
export function depHeader(summary) {
  const c = summary?.counts ?? {};
  return [
    { k: 'Critical', v: c.critical ?? 0, fg: 'var(--om-danger)' },
    { k: 'Warning', v: (c.high ?? 0) + (c.moderate ?? 0), fg: 'var(--om-warning)' },
    { k: 'Major Behind', v: c.majorBehind ?? 0, fg: 'var(--om-text-strong)' },
  ];
}

/** Subtitle: lockfiles · direct · transitive · not checked. */
export function depSubtitle(summary, rows) {
  const c = summary?.counts ?? {};
  const lockfiles = [...new Set((rows ?? []).flatMap((r) => r.lockfiles ?? []))].sort();
  const files = lockfiles.length > 3 ? `${lockfiles.slice(0, 3).join(', ')} +${lockfiles.length - 3}` : lockfiles.join(', ');
  const bits = [];
  if (files) bits.push(files);
  bits.push(`${c.direct ?? 0} direct`, `${Math.max(0, (c.total ?? 0) - (c.direct ?? 0))} transitive`);
  if (c.notChecked) bits.push(`${c.notChecked} not checked`);
  return bits.join(' · ');
}

/** Filter pills with counts from the summary. */
export function depPills(summary, active) {
  const c = summary?.counts ?? {};
  return DEP_FILTERS.map((f) => ({ k: f.k, l: f.l, n: c[f.count] ?? 0, active: f.k === active }));
}

/**
 * "Used In" cell. `usage` is the usedIn result for the package (undefined while
 * loading). "-" when there is no import data for the commit.
 */
export function usedCell(usage) {
  if (usage === undefined) return { text: '…', count: -1, files: [], link: false };
  if (!usage || usage.importsAvailable !== true) return { text: DASH, count: -1, files: [], link: false };
  const files = usage.files ?? [];
  return { text: `${files.length} ${files.length === 1 ? 'file' : 'files'}`, count: files.length, files, link: files.length > 0 };
}

/** One display row from a list row plus its loaded advisories and usage. */
export function depRow(r, { advisories, usage } = {}) {
  const st = depStatus(r);
  const checked = r.checkStatus !== 'not_checked';
  const sev = r.advisoryCount > 0 ? SEVERITY[r.maxSeverity] ?? { rank: 0, tone: 'neutral', label: 'UNKNOWN' } : null;
  const top = advisories?.[0];
  const vDesc = sev
    ? top?.summary || top?.id || `${r.advisoryCount} ${r.advisoryCount === 1 ? 'advisory' : 'advisories'}`
    : '';
  const extra = sev && r.advisoryCount > 1 && (top?.summary || top?.id) ? ` +${r.advisoryCount - 1} more` : '';
  const licNote = checked ? LICENSE_NOTES[r.licenseFlag] ?? '' : '';
  const used = usedCell(usage);
  return {
    key: versionKey(r),
    pkgKey: packageKey(r),
    name: r.package,
    ecosystem: r.ecosystem,
    scope: [r.ecosystem, r.isDirect ? 'direct' : 'transitive', r.isDev ? 'dev' : ''].filter(Boolean).join(' · '),
    flags: r.flags ?? [],
    cur: r.version,
    latest: r.latestVersion ?? DASH,
    same: r.latestVersion != null && r.latestVersion === r.version,
    status: st,
    checked,
    hasV: !!sev,
    vRank: sev ? sev.rank * 1000 + r.advisoryCount : 0,
    vL: sev?.label ?? '',
    vT: sev?.tone ?? '',
    vD: vDesc + extra,
    lic: r.license ?? DASH,
    licNote,
    licFg: licNote ? 'var(--om-warning)' : 'var(--om-text-value)',
    size: DASH,
    rel: DASH,
    used,
  };
}

/** Pill filter + case-insensitive package-name search. */
export function filterDeps(rows, filter, query) {
  const flag = DEP_FILTERS.find((f) => f.k === filter)?.flag ?? null;
  const needle = String(query ?? '').trim().toLowerCase();
  return rows.filter((r) => (!flag || r.flags.includes(flag)) && (!needle || r.name.toLowerCase().includes(needle)));
}

const SORT_KEY = {
  name: (r) => r.name.toLowerCase(),
  cur: (r) => r.cur,
  latest: (r) => (r.latest === DASH ? '' : r.latest),
  status: (r) => r.status.r,
  vulns: (r) => r.vRank,
  lic: (r) => (r.lic === DASH ? '' : r.lic.toLowerCase()),
  size: () => 0,
  rel: () => 0,
  used: (r) => r.used.count,
};

/** Sorts display rows by a column key; ties fall back to the package name. */
export function sortDeps(rows, sortKey, sortDir) {
  const key = SORT_KEY[sortKey] ?? SORT_KEY.vulns;
  const dir = sortDir < 0 ? -1 : 1;
  const byName = (a, b) => a.name.localeCompare(b.name) || a.cur.localeCompare(b.cur);
  return [...rows].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    if (x > y) return dir;
    if (x < y) return -dir;
    return byName(a, b) * dir;
  });
}
