// DBTAB-003 (epic 37 FR-204): pure view-model for Settings → Databases.
// Sizes, relative times, state labels / tones / tooltips, the totals line
// and sorting live here so the tab stays a renderer.
import { describe, expect, it } from 'vitest';
import {
  DATABASE_COLUMNS,
  DEFAULT_DATABASE_SORT,
  databaseBadges,
  formatDatabaseSize,
  formatDatabaseTotals,
  formatLastAnalysed,
  nextDatabaseSort,
  repositoryName,
  repositoryPathText,
  sortDatabaseRows,
  statePresentation,
} from '../../../src/renderer/lib/databasesModel.js';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const NOW = Date.parse('2026-11-23T12:00:00Z');

describe('formatDatabaseSize', () => {
  it('formats the epic sizes: bytes, megabytes and one-decimal gigabytes', () => {
    expect(formatDatabaseSize(0)).toBe('0 B');
    expect(formatDatabaseSize(512)).toBe('512 B');
    expect(formatDatabaseSize(1536)).toBe('1.5 KB');
    expect(formatDatabaseSize(84 * MIB)).toBe('84 MB');
    expect(formatDatabaseSize(325 * MIB)).toBe('325 MB');
    expect(formatDatabaseSize(Math.round(1.3 * GIB))).toBe('1.3 GB');
    expect(formatDatabaseSize(Math.round(1.8 * GIB))).toBe('1.8 GB');
    expect(formatDatabaseSize(Math.round(2.2 * GIB))).toBe('2.2 GB');
  });

  it('uses an em dash for a missing or negative size', () => {
    expect(formatDatabaseSize(null)).toBe('—');
    expect(formatDatabaseSize(undefined)).toBe('—');
    expect(formatDatabaseSize(-1)).toBe('—');
    expect(formatDatabaseSize(Number.NaN)).toBe('—');
  });
});

describe('formatLastAnalysed', () => {
  it('renders a relative time, including the epic example of 4 days ago', () => {
    expect(formatLastAnalysed('2026-11-19T12:00:00Z', NOW)).toBe('4 days ago');
    expect(formatLastAnalysed('2026-11-22T12:00:00Z', NOW)).toBe('1 day ago');
    expect(formatLastAnalysed('2026-11-23T07:00:00Z', NOW)).toBe('5 hours ago');
    expect(formatLastAnalysed('2026-11-23T11:30:00Z', NOW)).toBe('30 minutes ago');
    expect(formatLastAnalysed('2026-11-23T11:59:30Z', NOW)).toBe('just now');
    expect(formatLastAnalysed('2026-10-23T12:00:00Z', NOW)).toBe('1 month ago');
  });

  it('accepts epoch milliseconds and uses an em dash when there is no finish time', () => {
    expect(formatLastAnalysed(NOW - 2 * 60 * 60 * 1000, NOW)).toBe('2 hours ago');
    expect(formatLastAnalysed(null, NOW)).toBe('—');
    expect(formatLastAnalysed('', NOW)).toBe('—');
    expect(formatLastAnalysed('not-a-date', NOW)).toBe('—');
  });
});

describe('statePresentation', () => {
  it('shows Current muted, migrate and rebuild in the info tone, and Unreadable in danger', () => {
    expect(statePresentation({ state: 'current' })).toEqual({ label: 'Current', tone: 'muted', tooltip: '' });
    expect(statePresentation({
      state: 'migrates_on_open',
      reason: { kind: 'schema', from: 12, to: 20 },
    })).toEqual({ label: 'Migrates on open', tone: 'info', tooltip: 'schema updated from 12 to 20' });
    expect(statePresentation({
      state: 'rebuilds_on_next_run',
      reason: { kind: 'extractor', from: 16, to: 20 },
    })).toEqual({
      label: 'Rebuilds on next run',
      tone: 'info',
      tooltip: 'extractor updated from 16 to 20',
    });
    expect(statePresentation({ state: 'unreadable', error: 'file is not a database' })).toEqual({
      label: 'Unreadable',
      tone: 'danger',
      tooltip: 'file is not a database',
    });
  });

  it('has no label until statistics have classified the database', () => {
    expect(statePresentation({ state: null })).toEqual({ label: '', tone: null, tooltip: '' });
    expect(statePresentation(null)).toEqual({ label: '', tone: null, tooltip: '' });
  });
});

describe('databaseBadges and path text', () => {
  it('marks the open repo, a running analysis, an orphan and a missing folder', () => {
    expect(databaseBadges({ isOpen: true, isRunning: false, tracked: true, folderExists: true })).toEqual([
      { id: 'open', label: 'Open', tone: 'green', spinner: false },
    ]);
    expect(databaseBadges({ isOpen: false, isRunning: true, tracked: true, folderExists: true })).toEqual([
      { id: 'analysing', label: 'Analysing', tone: 'info', spinner: true },
    ]);
    expect(databaseBadges({ isOpen: true, isRunning: true, tracked: false, folderExists: false })).toEqual([
      { id: 'open', label: 'Open', tone: 'green', spinner: false },
      { id: 'analysing', label: 'Analysing', tone: 'info', spinner: true },
      { id: 'orphan', label: 'Not in recent list', tone: 'yellow', spinner: false },
      { id: 'missing', label: 'Folder missing', tone: 'muted-red', spinner: false },
    ]);
  });

  it('does not treat an unknown folder as missing, and marks an orphan path as the old path', () => {
    expect(databaseBadges({ tracked: false, folderExists: null })).toEqual([
      { id: 'orphan', label: 'Not in recent list', tone: 'yellow', spinner: false },
    ]);
    expect(repositoryPathText({ path: 'C:\\dev\\build\\jefffinance', tracked: false })).toBe('C:\\dev\\build\\jefffinance (old path)');
    expect(repositoryPathText({ path: 'C:\\dev\\LibreChat', tracked: true })).toBe('C:\\dev\\LibreChat');
    expect(repositoryPathText({ path: null, tracked: false })).toBe('');
    expect(repositoryName({ name: null, repoId: 'cecc51c7aaaaaaaaaaaaaaaaaaaaaaaa' })).toBe('cecc51c7…');
    expect(repositoryName({ name: 'LibreChat', repoId: 'a'.repeat(32) })).toBe('LibreChat');
  });
});

describe('formatDatabaseTotals', () => {
  it('builds the header line, with a singular database', () => {
    expect(formatDatabaseTotals({
      count: 6,
      databaseBytes: Math.round(1.8 * GIB),
      modelsBytes: Math.round(2.2 * GIB),
    })).toBe('6 databases · 1.8 GB · embedding models 2.2 GB');
    expect(formatDatabaseTotals({ count: 1, databaseBytes: 84 * MIB, modelsBytes: 0 })).toBe('1 database · 84 MB · embedding models 0 B');
  });
});

describe('sortDatabaseRows', () => {
  const rows = [
    { repoId: 'b'.repeat(32), name: 'herdr', sizeBytes: 50, statsLoaded: true, snapshotCount: 1, lastRunFinishedAt: '2026-11-01T00:00:00Z', state: 'current' },
    { repoId: 'a'.repeat(32), name: 'LibreChat', sizeBytes: 100, statsLoaded: true, snapshotCount: 3, lastRunFinishedAt: '2026-11-20T00:00:00Z', state: 'unreadable' },
    { repoId: 'c'.repeat(32), name: 'star-job-search', sizeBytes: 10, statsLoaded: false, snapshotCount: null, lastRunFinishedAt: null, state: null },
  ];

  it('sorts largest first by default and breaks ties by repo id', () => {
    expect(DEFAULT_DATABASE_SORT).toEqual({ key: 'size', dir: -1 });
    expect(sortDatabaseRows(rows).map((r) => r.name)).toEqual(['LibreChat', 'herdr', 'star-job-search']);
    const tied = [
      { repoId: 'b', name: 'b', sizeBytes: 5, statsLoaded: true },
      { repoId: 'a', name: 'a', sizeBytes: 5, statsLoaded: true },
    ];
    expect(sortDatabaseRows(tied).map((r) => r.repoId)).toEqual(['a', 'b']);
  });

  it('sorts by repository, snapshots, last analysed and state, keeping unknown values last', () => {
    expect(sortDatabaseRows(rows, 'repository', 1).map((r) => r.name)).toEqual(['herdr', 'LibreChat', 'star-job-search']);
    expect(sortDatabaseRows(rows, 'snapshots', -1).map((r) => r.snapshotCount)).toEqual([3, 1, null]);
    expect(sortDatabaseRows(rows, 'snapshots', 1).map((r) => r.snapshotCount)).toEqual([1, 3, null]);
    expect(sortDatabaseRows(rows, 'lastAnalysed', -1).map((r) => r.name)).toEqual(['LibreChat', 'herdr', 'star-job-search']);
    expect(sortDatabaseRows(rows, 'state', 1).map((r) => r.state)).toEqual(['current', 'unreadable', null]);
  });

  it('toggles the active column and otherwise uses that column’s default direction', () => {
    expect(DATABASE_COLUMNS.map((c) => c.label)).toEqual(['Repository', 'Size', 'Snapshots', 'Last analysed', 'State']);
    expect(nextDatabaseSort(DEFAULT_DATABASE_SORT, 'size')).toEqual({ key: 'size', dir: 1 });
    expect(nextDatabaseSort(DEFAULT_DATABASE_SORT, 'repository')).toEqual({ key: 'repository', dir: 1 });
    expect(nextDatabaseSort({ key: 'repository', dir: 1 }, 'repository')).toEqual({ key: 'repository', dir: -1 });
    expect(nextDatabaseSort(DEFAULT_DATABASE_SORT, 'lastAnalysed')).toEqual({ key: 'lastAnalysed', dir: -1 });
  });
});
