// View-model for Settings → Databases (epic 37 FR-204, DBTAB-003).
// Formatting, state labels, the totals line and sorting. No DOM and no IPC:
// DatabasesTab.vue renders this and loads databases:list / databases:stats.
const KIB = 1024;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;
const TIB = 1024 ** 4;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const MONTH = 30 * DAY;
const YEAR = 365 * DAY;

/** Columns the table can sort by, in display order. Actions is not a sort. */
export const DATABASE_COLUMNS = Object.freeze([
  Object.freeze({ key: 'repository', label: 'Repository', align: 'left' }),
  Object.freeze({ key: 'size', label: 'Size', align: 'right' }),
  Object.freeze({ key: 'snapshots', label: 'Snapshots', align: 'left' }),
  Object.freeze({ key: 'lastAnalysed', label: 'Last analysed', align: 'left' }),
  Object.freeze({ key: 'state', label: 'State', align: 'left' }),
]);

/** Direction used the first time a column is chosen. Size starts largest-first. */
const SORT_DEFAULTS = Object.freeze({
  repository: 1,
  size: -1,
  snapshots: -1,
  lastAnalysed: -1,
  state: 1,
});

/** Largest first, until the user clicks a header. */
export const DEFAULT_DATABASE_SORT = Object.freeze({ key: 'size', dir: -1 });

const STATE_TEXT = Object.freeze({
  current: Object.freeze({ label: 'Current', tone: 'muted' }),
  migrates_on_open: Object.freeze({ label: 'Migrates on open', tone: 'info' }),
  rebuilds_on_next_run: Object.freeze({ label: 'Rebuilds on next run', tone: 'info' }),
  unreadable: Object.freeze({ label: 'Unreadable', tone: 'danger' }),
});

/** "512 B", "1.5 KB", "325 MB", "1.8 GB". An em dash when the size is unknown. */
export function formatDatabaseSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes >= TIB) return `${(bytes / TIB).toFixed(1)} TB`;
  if (bytes >= GIB) return `${(bytes / GIB).toFixed(1)} GB`;
  if (bytes >= MIB) return `${Math.round(bytes / MIB)} MB`;
  if (bytes >= KIB) return `${(bytes / KIB).toFixed(1)} KB`;
  return `${Math.round(bytes)} B`;
}

function toMillis(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return value < 1e12 ? value * 1000 : value;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * "just now", "30 minutes ago", "5 hours ago", "4 days ago".
 * An em dash when the database has no completed run.
 */
export function formatLastAnalysed(value, now = Date.now()) {
  const ms = toMillis(value);
  if (ms === null) return '—';
  const elapsed = Math.max(0, now - ms);
  const units = [[YEAR, 'year'], [MONTH, 'month'], [WEEK, 'week'], [DAY, 'day'], [HOUR, 'hour'], [MINUTE, 'minute']];
  for (const [size, name] of units) {
    const n = Math.floor(elapsed / size);
    if (n >= 1) return `${n} ${name}${n === 1 ? '' : 's'} ago`;
  }
  return 'just now';
}

function versionText(value) {
  if (value === null || value === undefined || value === '') return 'unknown';
  return String(value);
}

/** Why a database will migrate or rebuild, for the state tooltip. */
function reasonTooltip(state, reason) {
  if (reason && (reason.kind === 'extractor' || reason.kind === 'schema')) {
    const noun = reason.kind === 'extractor' ? 'extractor' : 'schema';
    return `${noun} updated from ${versionText(reason.from)} to ${versionText(reason.to)}`;
  }
  if (state === 'migrates_on_open') return 'An older schema will be migrated when the repository is opened.';
  if (state === 'rebuilds_on_next_run') return 'The database will be rebuilt on the next run.';
  return '';
}

/**
 * Label, tone and tooltip for a row's schema/extractor state.
 * tone is 'muted' | 'info' | 'danger', or null before statistics arrive.
 * @returns {{ label: string, tone: string|null, tooltip: string }}
 */
export function statePresentation(row) {
  const spec = STATE_TEXT[row?.state];
  if (!spec) return { label: '', tone: null, tooltip: '' };
  if (row.state === 'unreadable') {
    return { label: spec.label, tone: spec.tone, tooltip: row.error ? String(row.error) : '' };
  }
  return { label: spec.label, tone: spec.tone, tooltip: spec.tone === 'info' ? reasonTooltip(row.state, row.reason) : '' };
}

/**
 * Badges for one row, in display order. folderExists null (not yet known)
 * is not "Folder missing".
 * @returns {Array<{ id: string, label: string, tone: string, spinner: boolean }>}
 */
export function databaseBadges(row) {
  const badges = [];
  if (row?.isOpen) badges.push({ id: 'open', label: 'Open', tone: 'green', spinner: false });
  if (row?.isRunning) badges.push({ id: 'analysing', label: 'Analysing', tone: 'info', spinner: true });
  if (row?.tracked === false) badges.push({ id: 'orphan', label: 'Not in recent list', tone: 'yellow', spinner: false });
  if (row?.folderExists === false) badges.push({ id: 'missing', label: 'Folder missing', tone: 'muted-red', spinner: false });
  return badges;
}

/** Repo name, or the first characters of the repo id before statistics name it. */
export function repositoryName(row) {
  if (row?.name) return String(row.name);
  const repoId = row?.repoId ? String(row.repoId) : '';
  if (repoId.length > 8) return `${repoId.slice(0, 8)}…`;
  return repoId || '—';
}

/** The checkout path. An orphan's path is the old one, marked as such. */
export function repositoryPathText(row) {
  if (!row?.path) return '';
  const path = String(row.path);
  return row.tracked === false ? `${path} (old path)` : path;
}

/** "6 databases · 1.8 GB · embedding models 2.2 GB". */
export function formatDatabaseTotals(totals) {
  const count = Number.isFinite(totals?.count) ? totals.count : 0;
  const noun = count === 1 ? 'database' : 'databases';
  return `${count} ${noun} · ${formatDatabaseSize(totals?.databaseBytes)} · embedding models ${formatDatabaseSize(totals?.modelsBytes)}`;
}

/** Splits the totals line so "embedding models" can be the link to that setting. */
export function databaseTotalsParts(totals) {
  const line = formatDatabaseTotals(totals);
  const link = 'embedding models';
  const at = line.lastIndexOf(link);
  if (at < 0) return { before: line, link: '', after: '' };
  return { before: line.slice(0, at), link, after: line.slice(at + link.length) };
}

function sortValue(row, key) {
  switch (key) {
    case 'repository':
      return repositoryName(row).toLocaleLowerCase();
    case 'size':
      return Number.isFinite(row?.sizeBytes) ? row.sizeBytes : null;
    case 'snapshots':
      return row?.statsLoaded === true && Number.isFinite(row?.snapshotCount) ? row.snapshotCount : null;
    case 'lastAnalysed': {
      if (row?.statsLoaded !== true) return null;
      return toMillis(row?.lastRunFinishedAt);
    }
    case 'state': {
      const label = statePresentation(row).label;
      return label ? label.toLocaleLowerCase() : null;
    }
    default:
      return null;
  }
}

function compareNullable(a, b, dir) {
  const aMissing = a === null || a === undefined || a === '';
  const bMissing = b === null || b === undefined || b === '';
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  if (a < b) return -dir;
  if (a > b) return dir;
  return 0;
}

/**
 * A new array sorted by `key`. Unknown statistics stay last. Equal values
 * break the tie by repo id so the order does not jump as rows fill in.
 */
export function sortDatabaseRows(rows, key = DEFAULT_DATABASE_SORT.key, dir = DEFAULT_DATABASE_SORT.dir) {
  const sortKey = Object.hasOwn(SORT_DEFAULTS, key) ? key : DEFAULT_DATABASE_SORT.key;
  const direction = dir === 1 ? 1 : -1;
  return [...(Array.isArray(rows) ? rows : [])].sort((a, b) => {
    const compared = compareNullable(sortValue(a, sortKey), sortValue(b, sortKey), direction);
    if (compared !== 0) return compared;
    return String(a?.repoId ?? '').localeCompare(String(b?.repoId ?? ''));
  });
}

/** Clicking the active header flips direction; any other header uses its default. */
export function nextDatabaseSort(current, key) {
  const sortKey = Object.hasOwn(SORT_DEFAULTS, key) ? key : DEFAULT_DATABASE_SORT.key;
  if (current?.key === sortKey) return { key: sortKey, dir: current.dir === 1 ? -1 : 1 };
  return { key: sortKey, dir: SORT_DEFAULTS[sortKey] };
}
