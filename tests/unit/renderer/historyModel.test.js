// @vitest-environment happy-dom
// HSPOT-005 (FR-022, FR-023): the pure view-model behind the Files History tab
// and the "History unavailable" states, plus the data-seam calls for the
// file history and history status queries.
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  HISTORY_UNAVAILABLE,
  historyUnavailable,
  historyIssue,
  monthBars,
  formatMonth,
  commitRows,
} from '../../../src/renderer/lib/historyModel.js';
import { emptyRun, applyRunEvent, runFromStatus } from '../../../src/renderer/lib/indexingModel.js';
import { fetchFileHistory, fetchHistoryStatus } from '../../../src/renderer/data/insightData.js';
import { SHALLOW_REASON } from '../../../src/worker/stages/extractHistory.js';
import { WORKER_MSG } from '../../../src/shared/ipcChannels.js';

const SHA = 'a'.repeat(40);
const base = { runId: 1, repoId: 'r', commitSha: SHA };
const ev = (type, fields = {}) => ({ type, ...base, ...fields });
const STAGES = [
  { id: 'extract_files', label: 'Extract files' },
  { id: 'extract_history', label: 'Extract history' },
  { id: 'transform', label: 'Transform structure & history' },
];

describe('historyUnavailable(status)', () => {
  it('is null while the status is unknown or history is available', () => {
    expect(historyUnavailable(null)).toBeNull();
    expect(historyUnavailable({ available: true, reason: null, message: null })).toBeNull();
  });

  it('explains a shallow clone with the stage reason, without repeating the title', () => {
    const u = historyUnavailable({ available: false, reason: 'shallow', message: SHALLOW_REASON });
    expect(u.title).toBe(HISTORY_UNAVAILABLE);
    expect(HISTORY_UNAVAILABLE).toBe('History unavailable');
    expect(u.kind).toBe('shallow');
    expect(u.reason).toMatch(/shallow clone/);
    expect(u.reason).not.toMatch(/^History unavailable/);
  });

  it('explains a git error with its message', () => {
    const u = historyUnavailable({
      available: false, reason: 'git_error',
      message: 'History unavailable: git could not read this repository\'s history (fatal: bad object). Complexity results are still available.',
    });
    expect(u.kind).toBe('git_error');
    expect(u.reason).toContain('fatal: bad object');
  });

  it('gives a readable reason when history has not been analysed, or the message is missing', () => {
    expect(historyUnavailable({ available: false, reason: 'not_analysed', message: null }).reason).toMatch(/not been analysed/i);
    expect(historyUnavailable({ available: false, reason: 'shallow', message: null }).reason).toMatch(/shallow/i);
    expect(historyUnavailable({ available: false, reason: 'git_error', message: null }).reason).toMatch(/git/i);
  });
});

describe('historyIssue(run)', () => {
  const started = () => applyRunEvent(emptyRun(), ev(WORKER_MSG.RUN_STARTED, { stages: STAGES }));

  it('is null while extract_history runs, completes, or is merely not built', () => {
    let run = started();
    expect(historyIssue(run)).toBeNull();
    run = applyRunEvent(run, ev(WORKER_MSG.STAGE_PROGRESS, { stage: 'extract_history', done: 10, total: 20, unit: 'commits' }));
    expect(historyIssue(run)).toBeNull();
    expect(historyIssue(applyRunEvent(run, ev(WORKER_MSG.STAGE_COMPLETED, { stage: 'extract_history', rowsWritten: 30 })))).toBeNull();
    expect(historyIssue(applyRunEvent(run, ev(WORKER_MSG.STAGE_SKIPPED, { stage: 'extract_history', reason: 'not implemented' })))).toBeNull();
    expect(historyIssue(null)).toBeNull();
  });

  it('reports a shallow clone from the STAGE_SKIPPED reason', () => {
    const run = applyRunEvent(started(), ev(WORKER_MSG.STAGE_SKIPPED, { stage: 'extract_history', reason: SHALLOW_REASON }));
    const issue = historyIssue(run);
    expect(issue.kind).toBe('shallow');
    expect(issue.reason).toMatch(/shallow clone/);
    expect(issue.reason).not.toMatch(/^History unavailable/);
  });

  it('reports unreadable history from a skip reason or a failed stage', () => {
    const skipped = applyRunEvent(started(), ev(WORKER_MSG.STAGE_SKIPPED, {
      stage: 'extract_history', reason: 'History unavailable: git could not read this repository\'s history (boom). Complexity results are still available.',
    }));
    expect(historyIssue(skipped).kind).toBe('git_error');
    expect(historyIssue(skipped).reason).toContain('boom');
    const failed = applyRunEvent(started(), ev(WORKER_MSG.STAGE_FAILED, { stage: 'extract_history', error: 'disk full' }));
    expect(historyIssue(failed).kind).toBe('git_error');
    expect(historyIssue(failed).reason).toContain('disk full');
  });

  it('works from a RUN_STATUS snapshot, where the skip reason is in pipeline_stage.error', () => {
    const run = runFromStatus({
      runId: 2, commitSha: SHA, status: 'done', startedAt: 1, finishedAt: 2, error: null,
      stages: [
        { stage: 'extract_files', status: 'done', rowsWritten: 3, error: null },
        { stage: 'extract_history', status: 'skipped', rowsWritten: null, error: SHALLOW_REASON },
      ],
    });
    // A skip reason is an explanation, not a stage error.
    expect(run.stages[1].error).toBeNull();
    expect(run.stages[1].message).toBe(SHALLOW_REASON);
    expect(historyIssue(run).kind).toBe('shallow');
  });
});

describe('monthBars / formatMonth', () => {
  it('formats months as "Mon ’YY"', () => {
    expect(formatMonth('2026-03')).toBe('Mar ’26');
    expect(formatMonth('2025-12')).toBe('Dec ’25');
  });

  it('scales bars to the busiest month and labels the range', () => {
    const m = monthBars([{ month: '2026-01', commits: 2 }, { month: '2026-02', commits: 0 }, { month: '2026-03', commits: 4 }]);
    expect(m.bars.map((b) => b.h)).toEqual(['50%', '0%', '100%']);
    expect(m.bars[0].tip).toBe('2 commits · Jan ’26');
    expect(m.bars[2].tip).toBe('4 commits · Mar ’26');
    expect(m.first).toBe('Jan ’26');
    expect(m.last).toBe('Mar ’26');
  });

  it('is empty for no months', () => {
    expect(monthBars([])).toEqual({ bars: [], first: '', last: '' });
    expect(monthBars(undefined)).toEqual({ bars: [], first: '', last: '' });
  });

  it('says "1 commit" in the singular', () => {
    expect(monthBars([{ month: '2026-01', commits: 1 }]).bars[0].tip).toBe('1 commit · Jan ’26');
  });
});

describe('commitRows', () => {
  it('maps each commit to subject, short sha, author, date and +/−', () => {
    const rows = commitRows([
      { sha: 'b'.repeat(40), subject: 'Fix rounding', authorName: 'Ann', authoredAt: Date.UTC(2026, 2, 5) / 1000, committedAt: Date.UTC(2026, 2, 6) / 1000, path: 'a.js', oldPath: null, changeType: 'M', linesAdded: 12, linesDeleted: 3, isFix: true },
      { sha: 'c'.repeat(40), subject: 'Add logo', authorName: 'Bo', authoredAt: Date.UTC(2026, 0, 1) / 1000, committedAt: Date.UTC(2026, 0, 1) / 1000, path: 'old.js', oldPath: null, changeType: 'A', linesAdded: null, linesDeleted: null, isFix: false },
    ]);
    expect(rows[0]).toMatchObject({ key: 'b'.repeat(40), subject: 'Fix rounding', sha: 'bbbbbbb', author: 'Ann', date: '2026-03-05', added: '+12', deleted: '−3', isFix: true });
    expect(rows[1]).toMatchObject({ added: 'binary', deleted: '' });
  });

  it('notes the path the file had when it differs from the current one', () => {
    const rows = commitRows(
      [{ sha: 'd'.repeat(40), subject: 'Move', authorName: 'A', authoredAt: 0, committedAt: 0, path: 'src/old.js', oldPath: null, changeType: 'A', linesAdded: 1, linesDeleted: 0, isFix: false }],
      'lib/new.js',
    );
    expect(rows[0].renamedFrom).toBe('src/old.js');
  });

  it('is empty for no commits', () => {
    expect(commitRows(undefined)).toEqual([]);
  });
});

describe('insightData: fetchFileHistory / fetchHistoryStatus', () => {
  afterEach(() => {
    delete window.insight;
  });

  it('route through window.insight.files.history and window.insight.history.status', async () => {
    window.insight = {
      files: { history: vi.fn(async (p) => ({ path: p, historyAvailable: true, months: [], commits: [] })) },
      history: { status: vi.fn(async () => ({ available: false, reason: 'shallow', message: SHALLOW_REASON })) },
    };
    await expect(fetchFileHistory('src/a.js')).resolves.toMatchObject({ path: 'src/a.js' });
    expect(window.insight.files.history).toHaveBeenCalledWith('src/a.js');
    await expect(fetchHistoryStatus()).resolves.toMatchObject({ reason: 'shallow' });
  });

  it('resolve to null without the bridge or when the call throws', async () => {
    await expect(fetchFileHistory('x')).resolves.toBeNull();
    await expect(fetchHistoryStatus()).resolves.toBeNull();
    window.insight = { history: { status: async () => { throw new Error('no db'); } }, files: { history: async () => { throw new Error('no db'); } } };
    await expect(fetchHistoryStatus()).resolves.toBeNull();
    await expect(fetchFileHistory('x')).resolves.toBeNull();
  });
});
