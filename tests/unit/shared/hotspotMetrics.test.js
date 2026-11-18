// The interim hotspot score and the fix-commit heuristic (HSPOT-003, epic 3
// §6 and §10): one exported score function Epic 5 can move into
// report_hotspot, and one documented keyword list the UI shows in the
// "heuristic" tooltip.
import { describe, it, expect } from 'vitest';
import {
  FIX_COMMIT_KEYWORDS,
  HOTSPOT_METRICS,
  DEFAULT_HOTSPOT_METRIC,
  churnComplexityScore,
  isFixCommitSubject,
} from '../../../src/shared/history/hotspotMetrics.js';

describe('hotspotMetrics', () => {
  it('exports a frozen keyword list covering fix, bug, hotfix and revert', () => {
    expect(Object.isFrozen(FIX_COMMIT_KEYWORDS)).toBe(true);
    for (const k of ['fix', 'bug', 'hotfix', 'revert']) expect(FIX_COMMIT_KEYWORDS).toContain(k);
  });

  it('matches whole words in the subject, case-insensitively', () => {
    expect(isFixCommitSubject('fix: crash on empty input')).toBe(true);
    expect(isFixCommitSubject('Hotfix for login')).toBe(true);
    expect(isFixCommitSubject('Revert "Add cache"')).toBe(true);
    expect(isFixCommitSubject('Squash a BUG in parser')).toBe(true);
    expect(isFixCommitSubject('fix(api): handle 404')).toBe(true);
    expect(isFixCommitSubject('Fixes #12')).toBe(true);
    expect(isFixCommitSubject('Add prefix option')).toBe(false);
    expect(isFixCommitSubject('Debugger support')).toBe(false);
    expect(isFixCommitSubject('Initial commit')).toBe(false);
    expect(isFixCommitSubject('')).toBe(false);
    expect(isFixCommitSubject(null)).toBe(false);
  });

  it('lists the six hotspot metrics in picker order, churn × complexity first', () => {
    expect(HOTSPOT_METRICS).toEqual(['churn_x_complexity', 'churn', 'complexity', 'code_age', 'ownership', 'bug_fixes']);
    expect(DEFAULT_HOTSPOT_METRIC).toBe('churn_x_complexity');
  });

  it('scores churn × complexity as churn commits times complexity sum, null without history', () => {
    expect(churnComplexityScore({ churnCommits: 4, complexitySum: 7 })).toBe(28);
    expect(churnComplexityScore({ churnCommits: 0, complexitySum: 7 })).toBe(0);
    expect(churnComplexityScore({ churnCommits: null, complexitySum: 7 })).toBeNull();
  });
});
