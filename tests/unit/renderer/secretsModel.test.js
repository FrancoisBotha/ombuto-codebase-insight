// SECRT-006 (epic 9 FR-058): the Secrets tab view-model over the SECRT-005
// secrets:list payload. Severity tone from the shared severity system
// (CRITICAL for provider keys, WARNING for entropy-only hits), file:line,
// masked preview, first-seen commit, pills, search, sorting and the empty state.
import { describe, it, expect } from 'vitest';
import {
  SECRET_COLUMNS, secretRow, secretPills, filterSecrets, sortSecrets, secretEmpty,
} from '../../../src/renderer/lib/secretsModel.js';
import { SEV } from '../../../src/renderer/lib/constants.js';

const SHA = 'a'.repeat(40);
const f = (over) => ({
  id: 1, ruleId: 'aws-access-key-id', ruleLabel: 'AWS access key ID', severity: 'provider', tone: 'critical',
  path: 'config/app.env', line: 3, maskedPreview: 'AKIA************MPLE', entropy: 3.9,
  firstSeen: { sha: SHA, shortSha: 'aaaaaaa', subject: 'Add config', committedAt: 1_700_000_000 }, ...over,
});

describe('secretsModel', () => {
  it('maps a finding to rule, file:line, masked preview and first-seen commit (AC1)', () => {
    const r = secretRow(f());
    expect(r.rule).toBe('AWS access key ID');
    expect(r.loc).toBe('config/app.env:3');
    expect(r.path).toBe('config/app.env');
    expect(r.line).toBe(3);
    expect(r.preview).toBe('AKIA************MPLE');
    expect(r.first.sha).toBe('aaaaaaa');
    expect(r.first.subject).toBe('Add config');
    expect(r.first.date).toBe('2023-11-14');
    expect(secretRow(f({ firstSeen: null })).first).toBeNull();
    expect(SECRET_COLUMNS.map((c) => c.l)).toEqual(['Severity', 'Rule', 'Location', 'Masked Preview', 'First Seen']);
  });

  it('uses the CRITICAL tone for provider keys and WARNING for entropy-only hits (AC2)', () => {
    const p = secretRow(f());
    expect(p.sev.label).toBe('CRITICAL');
    expect(p.sev.tone).toBe(SEV.critical.tone);
    const e = secretRow(f({ ruleId: 'generic-high-entropy', severity: 'entropy', tone: 'warning' }));
    expect(e.sev.label).toBe('WARNING');
    expect(e.sev.tone).toBe(SEV.warning.tone);
    // an unknown tone falls back to WARNING, never louder
    expect(secretRow(f({ tone: undefined, severity: undefined })).sev.label).toBe('WARNING');
  });

  it('builds All / Critical / Warning pills from the counts', () => {
    const pills = secretPills({ total: 3, counts: { critical: 2, warning: 1 } }, 'critical');
    expect(pills.map((p) => [p.k, p.n, p.active])).toEqual([['all', 3, false], ['critical', 2, true], ['warning', 1, false]]);
    expect(secretPills(null, 'all').map((p) => p.n)).toEqual([0, 0, 0]);
  });

  it('filters by severity and searches path, rule and preview', () => {
    const rows = [f({ id: 1 }), f({ id: 2, path: 'src/db.js', ruleId: 'generic-high-entropy', ruleLabel: 'Generic secret', maskedPreview: 'pass****9x', tone: 'warning', severity: 'entropy' })].map(secretRow);
    expect(filterSecrets(rows, 'warning', '').map((r) => r.key)).toEqual([2]);
    expect(filterSecrets(rows, 'critical', '').map((r) => r.key)).toEqual([1]);
    expect(filterSecrets(rows, 'all', 'DB.JS').map((r) => r.key)).toEqual([2]);
    expect(filterSecrets(rows, 'all', 'aws').map((r) => r.key)).toEqual([1]);
  });

  it('sorts by severity then location by default, and by column', () => {
    const rows = [
      f({ id: 1, path: 'b.js', line: 9, tone: 'warning' }),
      f({ id: 2, path: 'z.js', line: 1 }),
      f({ id: 3, path: 'a.js', line: 5 }),
    ].map(secretRow);
    expect(sortSecrets(rows, 'sev', -1).map((r) => r.key)).toEqual([3, 2, 1]);
    expect(sortSecrets(rows, 'loc', 1).map((r) => r.key)).toEqual([3, 1, 2]);
    expect(sortSecrets(rows, 'loc', -1).map((r) => r.key)).toEqual([2, 1, 3]);
  });

  it('explains an empty list: nothing found vs the scan turned off in Settings (AC4)', () => {
    const none = secretEmpty({ scanEnabled: true });
    expect(none.k).toBe('none');
    expect(none.title).toMatch(/No secrets found/i);
    const off = secretEmpty({ scanEnabled: false });
    expect(off.k).toBe('off');
    expect(off.title).toMatch(/turned off/i);
    expect(off.body).toMatch(/Settings/);
  });
});
