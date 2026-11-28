// KRISK-003 (epic 45, FR-222): severity calibration. A single-owner file is
// critical only when it is also a top-OWNERSHIP_CRITICAL_HOTSPOT_RANK hotspot
// (else high); the other ownership rules are unchanged. An untested hotspot at
// rank 1 to 3 is critical, rank 4 to 10 high.
import { describe, it, expect } from 'vitest';
import {
  RISK_PROVIDERS,
  OWNERSHIP_CRITICAL_HOTSPOT_RANK,
  UNTESTED_HOTSPOT_CRITICAL_RANK,
  UNTESTED_HOTSPOT_TOP,
  ownershipSeverity,
} from '../../../src/worker/report/providers.js';

const ownership = RISK_PROVIDERS.find((p) => p.id === 'ownership');
const untested = RISK_PROVIDERS.find((p) => p.id === 'untested_hotspot');
const db = { prepare: () => ({ get: () => undefined }) };

/** A bus-factor-1 source file as loadReporting hands it to the providers. */
const file = (path, extra = {}) => ({
  path,
  loc: 1500,
  busFactor: 1,
  topOwnerId: null,
  topOwnerShare: 1,
  churnCommits: 1,
  authorCount: 1,
  isTest: false,
  hasTest: 0,
  ...extra,
});

/** A report_hotspot row with its 1-based rank. */
const hotspot = (path, rank) => ({ path, rank, score: 100 - rank, churnCommits: 3, complexitySum: 20, busFactor: 1, topOwnerId: null });

describe('ownershipSeverity · critical needs a top hotspot (KRISK-003)', () => {
  it('exports OWNERSHIP_CRITICAL_HOTSPOT_RANK = 50', () => {
    expect(OWNERSHIP_CRITICAL_HOTSPOT_RANK).toBe(50);
  });

  it('share >= 0.9 and loc >= 1000 is critical at hotspot rank <= 50', () => {
    expect(ownershipSeverity(1, 1000, 1)).toBe('critical');
    expect(ownershipSeverity(0.9, 1000, 50)).toBe('critical');
    expect(ownershipSeverity(1, 16000, OWNERSHIP_CRITICAL_HOTSPOT_RANK)).toBe('critical');
  });

  it('the same file is high at rank > 50 or with no hotspot rank', () => {
    expect(ownershipSeverity(1, 1000, 51)).toBe('high');
    expect(ownershipSeverity(0.9, 16000, OWNERSHIP_CRITICAL_HOTSPOT_RANK + 1)).toBe('high');
    expect(ownershipSeverity(1, 1000, null)).toBe('high');
    expect(ownershipSeverity(1, 1000)).toBe('high');
  });

  it('the other rules are unchanged (high at loc >= 200, medium, low), whatever the rank', () => {
    for (const rank of [1, 50, 51, null]) {
      expect(ownershipSeverity(1, 999, rank)).toBe('high');
      expect(ownershipSeverity(0.9, 200, rank)).toBe('high');
      expect(ownershipSeverity(0.9, 199, rank)).toBe('medium');
      expect(ownershipSeverity(0.89, 1000, rank)).toBe('medium');
      expect(ownershipSeverity(0.89, 999, rank)).toBe('low');
      expect(ownershipSeverity(0.5, 100, rank)).toBe('low');
    }
  });
});

describe('ownershipRisks · uses the hotspot ranking (KRISK-003)', () => {
  it('a large siloed file is critical as a top-50 hotspot and high otherwise', () => {
    const files = [file('src/top.js'), file('src/edge.js'), file('src/cold.js'), file('src/none.js')];
    const hotspots = [hotspot('src/top.js', 1), hotspot('src/edge.js', 50), hotspot('src/cold.js', 51)];
    const risks = ownership.collect({ db, commitSha: 'c', files, hotspots, ownershipRisks: true });
    expect(Object.fromEntries(risks.map((r) => [r.targetRef, r.severity]))).toEqual({
      'src/top.js': 'critical',
      'src/edge.js': 'critical',
      'src/cold.js': 'high',
      'src/none.js': 'high',
    });
  });
});

describe('untestedHotspotRisks · severity by rank (KRISK-003)', () => {
  it('exports the critical rank (3) and the considered top (10)', () => {
    expect(UNTESTED_HOTSPOT_CRITICAL_RANK).toBe(3);
    expect(UNTESTED_HOTSPOT_TOP).toBe(10);
  });

  it('rank 1 to 3 is critical, rank 4 to 10 is high, rank 11 raises nothing', () => {
    const hotspots = Array.from({ length: 12 }, (_, i) => hotspot(`src/h${i + 1}.js`, i + 1));
    const files = hotspots.map((h) => file(h.path, { hasTest: 0 }));
    const risks = untested.collect({ db, commitSha: 'c', files, hotspots });
    const byRank = Object.fromEntries(risks.map((r) => [r.targetRef, r.severity]));
    expect(byRank).toEqual({
      'src/h1.js': 'critical',
      'src/h2.js': 'critical',
      'src/h3.js': 'critical',
      'src/h4.js': 'high',
      'src/h5.js': 'high',
      'src/h6.js': 'high',
      'src/h7.js': 'high',
      'src/h8.js': 'high',
      'src/h9.js': 'high',
      'src/h10.js': 'high',
    });
  });
});
