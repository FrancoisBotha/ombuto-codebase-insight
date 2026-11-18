// Commit History rules (OWNHI-004, FR-027): revert and merged-PR detection,
// off-hours, the large-change threshold and the hotspot-touched rule. All
// named exports so the screen and the queries share one definition.
import { describe, it, expect } from 'vitest';
import * as notes from '../../../src/shared/history/commitNotes.js';
import {
  LARGE_CHANGE_LINES,
  HOTSPOT_TOP_N,
  OFF_HOURS_START_HOUR,
  OFF_HOURS_END_HOUR,
  isRevertSubject,
  revertedShaFromBody,
  isMergeCommit,
  isPullRequestSubject,
  isMergedPrCommit,
  isOffHours,
  isLargeChange,
  hotspotPaths,
  hotspotPathsTouched,
  commitAutoNotes,
  untestedHotspotPathsTouched,
} from '../../../src/shared/history/commitNotes.js';

const at = (iso) => Date.parse(iso) / 1000;

describe('commitNotes', () => {
  it('names the large-change threshold and hotspot rule as exports', () => {
    expect(LARGE_CHANGE_LINES).toBe(500);
    expect(HOTSPOT_TOP_N).toBe(10);
    expect(OFF_HOURS_START_HOUR).toBe(22);
    expect(OFF_HOURS_END_HOUR).toBe(6);
  });

  it('adds "hotspot touched without tests" only when untested hotspots are given (CQUAL-007)', () => {
    expect(typeof notes.untestedHotspotPathsTouched).toBe('function');
    const kinds = commitAutoNotes({ subject: 'x', linesAdded: 1000, linesDeleted: 0, hotspotPaths: ['a.js'] }).map((n) => n.kind);
    expect(kinds).toEqual(['large_change', 'hotspot_touched']);
  });

  it('detects reverts from the subject and the reverted sha from the body', () => {
    expect(isRevertSubject('Revert "Tweak app"')).toBe(true);
    expect(isRevertSubject('revert: undo cookie rename')).toBe(true);
    expect(isRevertSubject('Reverting is hard')).toBe(false);
    expect(isRevertSubject('Fix revert button')).toBe(false);
    expect(isRevertSubject(null)).toBe(false);
    const sha = 'c'.repeat(40);
    expect(revertedShaFromBody(`This reverts commit ${sha}.`)).toBe(sha);
    expect(revertedShaFromBody('no sha here')).toBeNull();
    expect(revertedShaFromBody(null)).toBeNull();
  });

  it('estimates merged PRs from merge commits and conventional PR subjects', () => {
    expect(isMergeCommit({ parentShas: ['a', 'b'] })).toBe(true);
    expect(isMergeCommit({ parentShas: ['a'] })).toBe(false);
    expect(isPullRequestSubject('Merge pull request #12 from bob/feature')).toBe(true);
    expect(isPullRequestSubject('Add thing (#123)')).toBe(true);
    expect(isPullRequestSubject('Merged PR 42: Add thing')).toBe(true);
    expect(isPullRequestSubject('Fix issue #12')).toBe(false);
    expect(isMergedPrCommit({ parentShas: ['a', 'b'], subject: "Merge branch 'x'" })).toBe(true);
    expect(isMergedPrCommit({ parentShas: ['a'], subject: 'Squash (#9)' })).toBe(true);
    expect(isMergedPrCommit({ parentShas: ['a'], subject: 'Plain work' })).toBe(false);
  });

  it('counts after 22:00, before 06:00 and weekends as off-hours, in the given time zone', () => {
    expect(isOffHours(at('2023-11-14T12:00:00Z'))).toBe(false); // Tuesday noon
    expect(isOffHours(at('2023-11-14T22:00:00Z'))).toBe(true);
    expect(isOffHours(at('2023-11-14T05:59:00Z'))).toBe(true);
    expect(isOffHours(at('2023-11-14T06:00:00Z'))).toBe(false);
    expect(isOffHours(at('2023-11-11T12:00:00Z'))).toBe(true); // Saturday
    expect(isOffHours(at('2023-11-12T12:00:00Z'))).toBe(true); // Sunday
    // tzOffsetMinutes follows Date#getTimezoneOffset: UTC-3 → 180.
    expect(isOffHours(at('2023-11-09T23:00:00Z'), 180)).toBe(false); // 20:00 local
    expect(isOffHours(at('2023-11-14T20:00:00Z'), -120)).toBe(true); // 22:00 local
  });

  it('flags a change of LARGE_CHANGE_LINES lines or more as large', () => {
    expect(isLargeChange(LARGE_CHANGE_LINES - 1, 0)).toBe(false);
    expect(isLargeChange(300, LARGE_CHANGE_LINES - 300)).toBe(true);
    expect(isLargeChange(null, null)).toBe(false);
  });

  it('picks hotspots as the top HOTSPOT_TOP_N files by churn × complexity, with a positive score', () => {
    const files = Array.from({ length: 15 }, (_, i) => ({ path: `f${String(i).padStart(2, '0')}.js`, churnCommits: i, complexitySum: 2 }));
    files.push({ path: 'nochurn.js', churnCommits: null, complexitySum: 50 });
    files.push({ path: 'simple.js', churnCommits: 40, complexitySum: 0 });
    const hot = hotspotPaths(files);
    expect(hot.size).toBe(HOTSPOT_TOP_N);
    expect(hot.has('f14.js')).toBe(true);
    expect(hot.has('f05.js')).toBe(true);
    expect(hot.has('f04.js')).toBe(false);
    expect(hot.has('nochurn.js')).toBe(false);
    expect(hot.has('simple.js')).toBe(false);
    expect(hotspotPaths([{ path: 'a', churnCommits: 0, complexitySum: 5 }]).size).toBe(0);
  });

  it('lists the changed paths that are hotspots', () => {
    expect(hotspotPathsTouched(['b.js', 'a.js', 'c.js'], new Set(['a.js', 'b.js']))).toEqual(['a.js', 'b.js']);
    expect(hotspotPathsTouched([], new Set(['a.js']))).toEqual([]);
  });

  it('builds auto-notes in order: revert, large change, hotspot touched', () => {
    const sha = 'd'.repeat(40);
    expect(
      commitAutoNotes({ subject: 'Revert "x"', body: `This reverts commit ${sha}.`, linesAdded: 600, linesDeleted: 1, hotspotPaths: ['a.js'] }),
    ).toEqual([
      { kind: 'revert', revertedSha: sha },
      { kind: 'large_change', lines: 601, threshold: LARGE_CHANGE_LINES },
      { kind: 'hotspot_touched', paths: ['a.js'] },
    ]);
    expect(commitAutoNotes({ subject: 'Small', linesAdded: 1, linesDeleted: 1, hotspotPaths: [] })).toEqual([]);
  });

  it('adds "hotspot touched without tests" after hotspot touched, for the untested hotspots given (CQUAL-007)', () => {
    expect(
      commitAutoNotes({ subject: 'x', linesAdded: 1, linesDeleted: 0, hotspotPaths: ['a.js', 'b.js'], untestedHotspotPaths: ['b.js'] }),
    ).toEqual([
      { kind: 'hotspot_touched', paths: ['a.js', 'b.js'] },
      { kind: 'hotspot_untested', paths: ['b.js'] },
    ]);
    expect(commitAutoNotes({ subject: 'x', linesAdded: 1, linesDeleted: 0, hotspotPaths: ['a.js'], untestedHotspotPaths: [] }).map((n) => n.kind)).toEqual([
      'hotspot_touched',
    ]);
  });

  it('lists the touched hotspots whose has_test is 0, never unknown (null)', () => {
    const hasTest = new Map([['a.js', 1], ['b.js', 0], ['c.js', null]]);
    expect(untestedHotspotPathsTouched(['c.js', 'b.js', 'a.js', 'd.js'], new Set(['a.js', 'b.js', 'c.js']), hasTest)).toEqual(['b.js']);
  });
});
