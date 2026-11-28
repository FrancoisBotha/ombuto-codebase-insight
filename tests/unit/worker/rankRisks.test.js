// KRISK-002 (epic 45, FR-221): fair Key Risks ranking. Severity first, then
// the risk's position inside its own category, then a fixed category
// priority, capped at RISK_CATEGORY_CAP rows per category unless the list
// would otherwise be shorter than the limit.
import { describe, expect, it } from 'vitest';
import {
  rankRisks,
  RISK_CATEGORY_CAP,
  RISK_CATEGORY_PRIORITY,
  RISK_LIMIT,
} from '../../../src/worker/stages/loadReporting.js';

let seq = 0;
function risk(category, severity, score, targetRef, order = 0) {
  return { category, severity, score, targetRef, title: `${category} ${targetRef}`, detail: 'd', targetKind: 'file', order, seq: seq++ };
}

const key = (r) => `${r.category}|${r.severity}|${r.targetRef}`;

function shuffle(list, seed) {
  const out = [...list];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function pdfmeFixture() {
  const risks = [];
  // Ownership scores are huge (loc * share), complexity small: raw scores must not decide across categories.
  for (let i = 0; i < 7; i++) risks.push(risk('ownership', 'critical', 16000 - i * 1000, `own/${i}.ts`, 0));
  for (let i = 0; i < 6; i++) risks.push(risk('complexity', 'critical', 90 - i, `cx/${i}.ts`, 1));
  risks.push(risk('dependency', 'high', 1, 'body-parser', 2));
  risks.push(risk('dependency', 'high', 1, 'joi', 2));
  risks.push(risk('secret', 'high', 0, 'keys/key.pem', 3));
  risks.push(risk('quality', 'high', 2, 'q/a.ts', 4));
  risks.push(risk('quality', 'high', 1, 'q/b.ts', 4));
  return risks;
}

const countBy = (rows) => rows.reduce((m, r) => ({ ...m, [r.category]: (m[r.category] ?? 0) + 1 }), {});

describe('rankRisks (KRISK-002)', () => {
  it('exports the cap and the category priority', () => {
    expect(RISK_CATEGORY_CAP).toBe(3);
    expect(RISK_CATEGORY_PRIORITY).toEqual(['secret', 'security', 'dependency', 'quality', 'complexity', 'structure', 'ownership']);
    expect(Object.isFrozen(RISK_CATEGORY_PRIORITY)).toBe(true);
    expect(typeof rankRisks).toBe('function');
  });

  it('orders by severity, then position in category, then category priority, then targetRef', () => {
    const rows = rankRisks(
      [
        risk('ownership', 'high', 5000, 'o1'),
        risk('ownership', 'high', 9000, 'o0'),
        risk('complexity', 'high', 10, 'c0'),
        risk('complexity', 'critical', 1, 'cc'),
        risk('secret', 'medium', 0, 's0'),
        risk('quality', 'high', 3, 'q0'),
        risk('quality', 'high', 3, 'q1'),
      ],
      { limit: 10, categoryCap: 3 },
    );
    expect(rows.map((r) => r.targetRef)).toEqual([
      // critical: complexity position 0
      'cc',
      // high: position 0 of quality, ownership (complexity's position 0 is the critical one)
      'q0',
      'o0',
      // high: position 1 of quality, complexity, ownership
      'q1',
      'c0',
      'o1',
      // medium
      's0',
    ]);
  });

  it('breaks full ties by targetRef, then provider order, then sequence', () => {
    const a = { ...risk('quality', 'high', 1, 'same', 1), seq: 5 };
    const b = { ...risk('quality', 'high', 1, 'same', 0), seq: 9 };
    const c = { ...risk('quality', 'high', 1, 'same', 0), seq: 2 };
    const d = risk('dependency', 'high', 1, 'b');
    const e = risk('secret', 'high', 1, 'a');
    const rows = rankRisks([a, b, c, d, e], { limit: 10, categoryCap: 10 });
    expect(rows).toEqual([e, d, c, b, a]);
  });

  it('keeps at most categoryCap rows per category when there are enough others', () => {
    const risks = [];
    for (let i = 0; i < 8; i++) risks.push(risk('ownership', 'critical', 100 - i, `o${i}`));
    for (let i = 0; i < 8; i++) risks.push(risk('complexity', 'low', 100 - i, `c${i}`));
    for (let i = 0; i < 8; i++) risks.push(risk('quality', 'low', 100 - i, `q${i}`));
    for (let i = 0; i < 8; i++) risks.push(risk('structure', 'low', 100 - i, `s${i}`));
    const rows = rankRisks(risks, { limit: 10, categoryCap: 3 });
    expect(rows).toHaveLength(10);
    for (const n of Object.values(countBy(rows))) expect(n).toBeLessThanOrEqual(3);
    expect(rows.slice(0, 3).map((r) => r.targetRef)).toEqual(['o0', 'o1', 'o2']);
  });

  it('fills from skipped risks, in order, when the cap would leave the list short', () => {
    const risks = [];
    for (let i = 0; i < 6; i++) risks.push(risk('ownership', 'critical', 100 - i, `o${i}`));
    risks.push(risk('complexity', 'low', 1, 'c0'));
    risks.push(risk('secret', 'high', 0, 's0'));
    const rows = rankRisks(risks, { limit: 7, categoryCap: 3 });
    expect(rows.map((r) => r.targetRef)).toEqual(['o0', 'o1', 'o2', 's0', 'c0', 'o3', 'o4']);
  });

  it('defaults to RISK_LIMIT and RISK_CATEGORY_CAP', () => {
    const risks = [];
    for (let i = 0; i < 20; i++) risks.push(risk(RISK_CATEGORY_PRIORITY[i % 7], 'high', i, `t${String(i).padStart(2, '0')}`));
    const rows = rankRisks(risks);
    expect(rows).toHaveLength(RISK_LIMIT);
    for (const n of Object.values(countBy(rows))) expect(n).toBeLessThanOrEqual(RISK_CATEGORY_CAP);
  });

  it('pdfme-shaped fixture: a fair mix, critical rows first', () => {
    const rows = rankRisks(pdfmeFixture(), { limit: RISK_LIMIT, categoryCap: RISK_CATEGORY_CAP });
    expect(rows).toHaveLength(10);
    expect(countBy(rows)).toEqual({ ownership: 3, complexity: 3, dependency: 2, secret: 1, quality: 1 });
    expect(rows.slice(0, 6).every((r) => r.severity === 'critical')).toBe(true);
    expect(rows.slice(6).every((r) => r.severity === 'high')).toBe(true);
    // Inside critical: position 0 complexity before ownership (priority).
    expect(rows.slice(0, 6).map((r) => r.targetRef)).toEqual(['cx/0.ts', 'own/0.ts', 'cx/1.ts', 'own/1.ts', 'cx/2.ts', 'own/2.ts']);
    expect(rows.slice(6).map((r) => r.targetRef)).toEqual(['keys/key.pem', 'body-parser', 'q/a.ts', 'joi']);
  });

  it('sorts an unknown category after the known ones without throwing', () => {
    const rows = rankRisks(
      [risk('zz-new', 'high', 99, 'a'), risk('ownership', 'high', 1, 'b'), risk('aa-new', 'high', 50, 'c')],
      { limit: 10, categoryCap: 3 },
    );
    expect(rows.map((r) => r.category)).toEqual(['ownership', 'aa-new', 'zz-new']);
  });

  it('is deterministic: same output twice and for shuffled input', () => {
    const input = pdfmeFixture();
    const first = rankRisks(input, { limit: RISK_LIMIT, categoryCap: RISK_CATEGORY_CAP }).map(key);
    const second = rankRisks(input, { limit: RISK_LIMIT, categoryCap: RISK_CATEGORY_CAP }).map(key);
    expect(second).toEqual(first);
    for (const seed of [1, 7, 42, 1234]) {
      expect(rankRisks(shuffle(input, seed), { limit: RISK_LIMIT, categoryCap: RISK_CATEGORY_CAP }).map(key)).toEqual(first);
    }
  });

  it('does not mutate its input', () => {
    const input = pdfmeFixture();
    const copy = input.map((r) => ({ ...r }));
    rankRisks(input, { limit: 5, categoryCap: 1 });
    expect(input).toEqual(copy);
  });

  it('returns nothing for a zero or negative limit', () => {
    expect(rankRisks(pdfmeFixture(), { limit: 0, categoryCap: 3 })).toEqual([]);
    expect(rankRisks(pdfmeFixture(), { limit: -1, categoryCap: 3 })).toEqual([]);
  });
});
