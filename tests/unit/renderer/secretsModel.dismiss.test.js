// QFP-008 (epic 51 FR-255): the Secrets tab view-model for dismissals. Rows
// carry the fingerprint and dismissal state from secrets:list (QFP-007); the
// default list shows active findings only, the "Dismissed" filter the
// dismissed ones; counts and the summary cover active findings.
import { describe, it, expect } from 'vitest';
import {
  SECRET_DISMISS_REASONS, secretRow, secretPills, secretDismissedFilter, filterSecrets, secretSummary, secretNoMatch,
  SECRET_SCORE_NOTE,
} from '../../../src/renderer/lib/secretsModel.js';

const F = (over) => ({
  id: 1, ruleId: 'aws-access-key-id', ruleLabel: 'AWS access key ID', severity: 'provider', tone: 'critical',
  path: 'a.env', line: 1, maskedPreview: 'AKIA****', firstSeen: null, fingerprint: 'f1', dismissed: false, reason: null, ...over,
});

const RES = {
  total: 3, active: 2, dismissed: 1, counts: { critical: 1, warning: 1 },
  findings: [
    F({ id: 1 }),
    F({ id: 2, tone: 'warning', severity: 'entropy', path: 'b.js', fingerprint: 'f2' }),
    F({ id: 3, path: 'c.js', fingerprint: 'f3', dismissed: true, reason: 'intended' }),
  ],
};

describe('secretsModel dismissals (QFP-008)', () => {
  it('offers the two reasons, Not a problem and Intended (AC1)', () => {
    expect(SECRET_DISMISS_REASONS.map((r) => [r.k, r.l])).toEqual([['not_a_problem', 'Not a problem'], ['intended', 'Intended']]);
  });

  it('carries the fingerprint, dismissed flag and reason label on a row', () => {
    const r = secretRow(RES.findings[2]);
    expect(r.fingerprint).toBe('f3');
    expect(r.dismissed).toBe(true);
    expect(r.reason).toBe('intended');
    expect(r.reasonLabel).toBe('Intended');
    expect(secretRow(RES.findings[0])).toMatchObject({ dismissed: false, reason: null, reasonLabel: '' });
  });

  it('leaves dismissed findings out of the default list and shows only them under Dismissed (AC2)', () => {
    const rows = RES.findings.map(secretRow);
    expect(filterSecrets(rows, 'all', '').map((r) => r.key)).toEqual([1, 2]);
    expect(filterSecrets(rows, 'critical', '').map((r) => r.key)).toEqual([1]);
    expect(filterSecrets(rows, 'dismissed', '').map((r) => r.key)).toEqual([3]);
    expect(filterSecrets(rows, 'dismissed', 'nothing').map((r) => r.key)).toEqual([]);
  });

  it('counts active findings on the pills and the dismissed count beside the Dismissed filter (AC3)', () => {
    expect(secretPills(RES, 'all').map((p) => [p.k, p.n])).toEqual([['all', 2], ['critical', 1], ['warning', 1]]);
    expect(secretPills(RES, 'dismissed').every((p) => !p.active)).toBe(true);
    expect(secretDismissedFilter(RES, 'dismissed')).toMatchObject({ k: 'dismissed', l: 'Dismissed', n: 1, active: true });
    expect(secretDismissedFilter(RES, 'all')).toMatchObject({ n: 1, active: false });
    expect(secretDismissedFilter(null, 'all').n).toBe(0);
  });

  it('summarises active findings only (AC3)', () => {
    expect(secretSummary(RES)).toBe('2 active findings · 1 critical, 1 warning');
    expect(secretSummary({ ...RES, active: 1, counts: { critical: 1, warning: 0 } })).toBe('1 active finding · 1 critical, 0 warning');
    // an older payload without `active` falls back to the total
    expect(secretSummary({ total: 2, counts: { critical: 2, warning: 0 } })).toBe('2 active findings · 2 critical, 0 warning');
    expect(secretSummary(null)).toBe('');
  });

  it('explains an empty default list when every finding is dismissed', () => {
    expect(secretNoMatch(RES, 'all', '')).toBe('No findings match this filter.');
    expect(secretNoMatch({ ...RES, active: 0, dismissed: 3 }, 'all', '')).toMatch(/No active findings.*3 dismissed.*Dismissed filter/);
    expect(secretNoMatch({ ...RES, active: 2, dismissed: 0 }, 'dismissed', '')).toBe('No dismissed findings.');
  });

  it('says the Secrets score follows after the reporting stage re-runs (AC4)', () => {
    expect(SECRET_SCORE_NOTE).toMatch(/Secrets score/);
    expect(SECRET_SCORE_NOTE).toMatch(/re-?analys|reporting/i);
  });
});
