// XLAP-027 (epic 41 §3.6, FR-212): the quality sub-score's parts as every
// surface shows them (Overview breakdown, report, Ask context), with
// Anti-patterns in place of smells, and the "Scoring method changed" marker
// for a trend across a weights_version change.
import { describe, it, expect } from 'vitest';
import { QUALITY_PARTS, qualityScore } from '../../../../src/shared/report/healthScore.js';
import { QUALITY_PART_LABELS, qualityPartRows, qualityPartsText } from '../../../../src/shared/report/qualityParts.js';
import { SCORING_METHOD_CHANGED, scoringMethodChange } from '../../../../src/shared/report/scoringMethod.js';

const detailOf = (input) => qualityScore({ sourceFiles: 10, untestedFiles: 2, ...input }).detail;

describe('quality part labels (XLAP-027)', () => {
  it('labels every scored part, antipatterns as "Anti-patterns", and has no smells part', () => {
    expect(Object.keys(QUALITY_PART_LABELS).sort()).toEqual(Object.keys(QUALITY_PARTS).sort());
    expect(QUALITY_PART_LABELS.antipatterns).toBe('Anti-patterns');
    expect(QUALITY_PART_LABELS).not.toHaveProperty('smells');
  });

  it('rows follow QUALITY_PARTS order and show Anti-patterns, never Smells', () => {
    const rows = qualityPartRows(detailOf({ antipatterns: { error: 1, warning: 0 }, smells: { error: 9 } }));
    expect(rows.map((r) => r.key)).toEqual(Object.keys(QUALITY_PARTS));
    const ap = rows.find((r) => r.key === 'antipatterns');
    expect(ap).toMatchObject({ label: 'Anti-patterns', analysed: true, score: expect.any(Number), weight: expect.any(Number) });
    expect(rows.map((r) => r.label)).not.toContain('Smells');
  });

  it('an antipatterns part left out (no rule at default) is a row that is not analysed', () => {
    const rows = qualityPartRows(detailOf({ antipatterns: null }));
    expect(rows.find((r) => r.key === 'antipatterns')).toEqual({ key: 'antipatterns', label: 'Anti-patterns', score: null, weight: null, analysed: false });
    expect(qualityPartsText(detailOf({ antipatterns: null }))).toContain('Anti-patterns not analysed');
    expect(qualityPartsText(detailOf({ antipatterns: null }), { analysedOnly: true })).not.toContain('Anti-patterns');
  });

  it('a snapshot scored before provisional-8 keeps its smells part, labelled as the earlier formula', () => {
    const legacy = { parts: { duplication: 90, dead_code: 80, smells: 70, docs_todo: 100, tests: 50 }, part_weights: {} };
    const rows = qualityPartRows(legacy);
    expect(rows.find((r) => r.key === 'smells')).toMatchObject({ label: 'Smells (earlier formula)', score: 70, analysed: true });
    expect(rows.find((r) => r.key === 'antipatterns')).toBeUndefined();
  });

  it('text reads "Duplication n · Dead code n · Anti-patterns n · TODOs n · Tests n"', () => {
    const text = qualityPartsText(detailOf({ antipatterns: { error: 0, warning: 0 } }));
    expect(text).toBe('Duplication not analysed · Dead code 100 · Anti-patterns 100 · TODOs 100 · Tests 80');
  });

  it('no detail → no rows and empty text', () => {
    expect(qualityPartRows(null)).toEqual([]);
    expect(qualityPartsText(undefined)).toBe('');
  });
});

describe('scoring method change (XLAP-027)', () => {
  it('a weights boundary gives the "Scoring method changed" marker with both versions', () => {
    const m = scoringMethodChange({
      comparable: false,
      boundaries: [{ kind: 'weights', previous: 'provisional-7', current: 'provisional-8', reason: 'r' }],
    });
    expect(SCORING_METHOD_CHANGED).toBe('Scoring method changed');
    expect(m).toMatchObject({ label: 'Scoring method changed', previous: 'provisional-7', current: 'provisional-8' });
    expect(m.text).toContain('Scoring method changed');
    expect(m.text).toContain('provisional-7 → provisional-8');
    expect(m.text).toMatch(/not a code change/i);
  });

  it('no marker when comparable or when only the duplication method changed', () => {
    expect(scoringMethodChange({ comparable: true, boundaries: [] })).toBeNull();
    expect(scoringMethodChange(null)).toBeNull();
    expect(scoringMethodChange({ comparable: false, boundaries: [{ kind: 'duplication', previous: 'legacy', current: 'v2' }] })).toBeNull();
  });
});
