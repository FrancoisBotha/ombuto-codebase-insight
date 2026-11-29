// Anti-patterns panel view model (XLAP-021, epic 41 §3.7 / §6, FR-210): rows
// read consequence first, then evidence, reach and fix; groups are theme →
// rule → file in consequence order; noise-budget summary rows; the empty
// state names what was checked.
import { describe, it, expect } from 'vitest';
import {
  evidenceText,
  reachChip,
  antipatternRow,
  antipatternGroupsView,
  antipatternEmptyText,
  noiseBudgetText,
  themeLabel,
} from '../../../src/renderer/lib/antipatternModel.js';

const finding = (over) => ({
  id: 1, kind: 'finding', ruleId: 'logic/self-assign-or-compare', theme: 'logic', category: 'correctness',
  language: 'javascript', path: 'src/a.js', startLine: 3, endLine: 3, severity: 'warning', maturity: 'default',
  unverified: false, confidence: 'high', message: 'Both sides are the same expression.', fix: 'Use the variable you meant.',
  evidence: [{ kind: 'Assign', operator: '=' }, { kind: 'Function', name: 'save', qualifiedName: 'User.save' }],
  entryPointsReached: 0, reach: 'none', symbolId: null, fingerprint: 'fp', suppressed: false, changed: false, noiseBudget: null,
  ...over,
});

describe('evidenceText', () => {
  it('describes the matched and enclosing records by kind and name, never a bare rule id', () => {
    expect(
      evidenceText([
        { kind: 'Call', callee: 'Message.findOne' },
        { kind: 'Loop', loopKind: 'for_of', variable: 'c' },
        { kind: 'Function', qualifiedName: 'getConvos', name: 'getConvos' },
      ]),
    ).toBe('Call to `Message.findOne` · inside a for…of loop over `c` · in `getConvos`');
    expect(evidenceText([{ kind: 'Compare', operator: '===' }])).toBe('Comparison with `===`');
    expect(evidenceText([])).toBe('');
    expect(evidenceText(null)).toBe('');
  });
});

describe('reachChip', () => {
  it('names the production entry points that reach the finding, and opens them only when there are some', () => {
    expect(reachChip(finding({ entryPointsReached: 3, reach: 'call' }))).toEqual({ label: 'Reached from 3 entry points', opens: true, level: 'call' });
    expect(reachChip(finding({ entryPointsReached: 1, reach: 'import' }))).toEqual({ label: 'Reached by import from 1 entry point', opens: true, level: 'import' });
    expect(reachChip(finding({ entryPointsReached: 0, reach: 'none' }))).toEqual({ label: 'No production entry point reaches it', opens: false, level: 'none' });
  });
});

describe('antipatternRow', () => {
  it('gives the consequence, evidence, reach, fix and the code location in that order', () => {
    const r = antipatternRow(finding({ entryPointsReached: 2, reach: 'call', startLine: 3, endLine: 5 }));
    expect(Object.keys(r).filter((k) => ['consequence', 'evidence', 'reach', 'fix', 'loc'].includes(k))).toEqual(['consequence', 'evidence', 'reach', 'fix', 'loc']);
    expect(r.consequence).toBe('Both sides are the same expression.');
    expect(r.evidence).toBe('Assignment with `=` · in `User.save`');
    expect(r.reach.label).toBe('Reached from 2 entry points');
    expect(r.fix).toBe('Use the variable you meant.');
    expect(r.loc).toBe('src/a.js:3–5');
  });

  it('falls back to a readable consequence when the catalogue no longer has the rule', () => {
    expect(antipatternRow(finding({ message: null, fix: null })).consequence).toBe('Self assign or compare');
  });

  it('marks a noise-budget summary row with what it stands for', () => {
    const r = antipatternRow(finding({ kind: 'noise_budget', noiseBudget: { findings: 12, budget: 5, hidden: 11 } }));
    expect(r.noise).toBe(true);
    expect(r.noiseText).toBe('12 findings of this rule, over its noise budget of 5: shown as one row (11 more hidden)');
    expect(noiseBudgetText({ findings: 2, budget: 1, hidden: 1 })).toBe('2 findings of this rule, over its noise budget of 1: shown as one row (1 more hidden)');
  });
});

describe('antipatternGroupsView', () => {
  it('orders themes, rules, files and rows by consequence: reach, then severity, then changed', () => {
    const quiet = finding({ id: 1, theme: 'logic', ruleId: 'logic/duplicate-condition', path: 'src/z.js' });
    const reached = finding({ id: 2, theme: 'async', ruleId: 'async/floating-promise', path: 'src/b.js', entryPointsReached: 1, reach: 'call' });
    const severe = finding({ id: 3, theme: 'logic', ruleId: 'logic/self-assign-or-compare', path: 'src/a.js', severity: 'error' });
    const changed = finding({ id: 4, theme: 'logic', ruleId: 'logic/self-assign-or-compare', path: 'src/c.js', changed: true });
    const plain = finding({ id: 5, theme: 'logic', ruleId: 'logic/self-assign-or-compare', path: 'src/c.js', startLine: 1 });
    // Deliberately out of order: the view sorts.
    const groups = {
      total: 5,
      themes: [
        { theme: 'logic', count: 4, rules: [
          { ruleId: 'logic/duplicate-condition', count: 1, files: [{ path: 'src/z.js', count: 1, findings: [quiet] }] },
          { ruleId: 'logic/self-assign-or-compare', count: 3, files: [
            { path: 'src/c.js', count: 2, findings: [plain, changed] },
            { path: 'src/a.js', count: 1, findings: [severe] },
          ] },
        ] },
        { theme: 'async', count: 1, rules: [{ ruleId: 'async/floating-promise', count: 1, files: [{ path: 'src/b.js', count: 1, findings: [reached] }] }] },
      ],
      noiseBudget: [],
    };
    const view = antipatternGroupsView(groups);
    expect(view.themes.map((t) => t.theme)).toEqual(['async', 'logic']);
    expect(view.themes[0].label).toBe('Async');
    const logic = view.themes[1];
    expect(logic.rules.map((r) => r.ruleId)).toEqual(['logic/self-assign-or-compare', 'logic/duplicate-condition']);
    expect(logic.rules[0].files.map((f) => f.path)).toEqual(['src/a.js', 'src/c.js']);
    expect(logic.rules[0].files[1].rows.map((r) => r.id)).toEqual([4, 5]);
    expect(view.rows.map((r) => r.id)).toEqual([2, 3, 4, 5, 1]);
    expect(view.total).toBe(5);
  });

  it('copes with no answer', () => {
    expect(antipatternGroupsView(null)).toEqual({ total: 0, themes: [], rows: [], noiseBudget: [] });
  });
});

describe('antipatternEmptyText and themeLabel', () => {
  it('says what was checked, with thousands separators', () => {
    expect(antipatternEmptyText({ checked: { functions: 4212, rules: 6 } })).toBe('Checked 4,212 functions against 6 rules. Nothing worth flagging.');
    expect(antipatternEmptyText({ checked: { functions: 1, rules: 1 } })).toBe('Checked 1 function against 1 rule. Nothing worth flagging.');
    expect(antipatternEmptyText(null)).toBe("No anti-pattern rule applies to this repository's languages yet, so nothing was checked.");
  });

  it('labels themes for people', () => {
    expect(themeLabel('error-handling')).toBe('Error handling');
    expect(themeLabel('performance')).toBe('Performance');
  });
});
