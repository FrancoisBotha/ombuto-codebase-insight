// Dependencies view-model (DEPHL-009): status badge, Used In cell, licence
// notes, filtering and sorting over dependencies:list rows.
import { describe, it, expect } from 'vitest';
import { depStatus, usedCell, depRow, filterDeps, sortDeps, depHeader } from '../../../src/renderer/lib/depsModel.js';

const base = {
  ecosystem: 'npm', package: 'p', version: '1.2.3', latestVersion: '1.2.3', isDirect: true, isDev: false,
  checkStatus: 'checked', isOutdated: false, majorBehind: 0, isDeprecated: false, license: 'MIT', licenseFlag: 'ok',
  advisoryCount: 0, maxSeverity: null, lockfiles: ['package-lock.json'], flags: [],
};

describe('depsModel', () => {
  it('derives the status badge', () => {
    expect(depStatus({ ...base, checkStatus: 'not_checked' }).l).toBe('Not checked');
    expect(depStatus({ ...base, isDeprecated: true }).k).toBe('deprecated');
    expect(depStatus({ ...base, majorBehind: 2, isOutdated: true }).k).toBe('major');
    expect(depStatus({ ...base, isOutdated: true, latestVersion: '1.4.0' }).k).toBe('minor');
    expect(depStatus({ ...base, isOutdated: true, latestVersion: '1.2.9' }).k).toBe('patch');
    expect(depStatus(base).k).toBe('current');
  });

  it('shows "-" for Used In without import data and counts files otherwise', () => {
    expect(usedCell(null).text).toBe('-');
    expect(usedCell({ importsAvailable: false, files: [] }).text).toBe('-');
    expect(usedCell({ importsAvailable: true, files: [] })).toMatchObject({ text: '0 files', link: false });
    expect(usedCell({ importsAvailable: true, files: [{ path: 'a' }] })).toMatchObject({ text: '1 file', link: true, count: 1 });
  });

  it('notes licence issues, dashes Size / Last Release and hides lookup data when not checked', () => {
    expect(depRow({ ...base, licenseFlag: 'copyleft', license: 'GPL-3.0' }).licNote).toBe('Copyleft license');
    const r = depRow({ ...base, checkStatus: 'not_checked', latestVersion: null, license: null, licenseFlag: null });
    expect(r).toMatchObject({ size: '-', rel: '-', latest: '-', lic: '-', licNote: '', checked: false });
  });

  it('filters, searches and sorts', () => {
    const rows = [
      depRow({ ...base, package: 'b', advisoryCount: 1, maxSeverity: 'low', flags: ['vulnerable'] }),
      depRow({ ...base, package: 'a', advisoryCount: 3, maxSeverity: 'critical', flags: ['vulnerable'] }),
      depRow({ ...base, package: 'c' }),
    ];
    expect(filterDeps(rows, 'vuln', '').map((r) => r.name)).toEqual(['b', 'a']);
    expect(filterDeps(rows, 'all', 'C').map((r) => r.name)).toEqual(['c']);
    expect(sortDeps(rows, 'vulns', -1).map((r) => r.name)).toEqual(['a', 'b', 'c']);
    expect(sortDeps(rows, 'name', 1).map((r) => r.name)).toEqual(['a', 'b', 'c']);
  });

  it('sums high and moderate into Warning', () => {
    const h = depHeader({ counts: { critical: 2, high: 1, moderate: 3, majorBehind: 4 } });
    expect(h.map((x) => [x.k, x.v])).toEqual([['Critical', 2], ['Warning', 4], ['Major Behind', 4]]);
  });
});
