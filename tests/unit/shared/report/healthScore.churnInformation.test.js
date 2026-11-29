// SCORE-003 (epic 50, FR-245): churn concentration is an information-only
// signal. WEIGHTS.churn_concentration is 0: the sub-score is still computed
// and stored (weight 0 in report_subscore), is left out of the health score,
// and renders as "Information only" with a neutral bar on the Overview and in
// both reports.
// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import { WEIGHTS, WEIGHTS_VERSION, combineHealthScore } from '../../../../src/shared/report/healthScore.js';
import { INFORMATION_ONLY_LABEL, isInformationOnly } from '../../../../src/shared/report/scoreTone.js';
import { subscoreRows } from '../../../../src/renderer/lib/overviewModel.js';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { fullModel } from '../../../fixtures/report/reportModels.js';
import metrics from '../../../../src/shared/help/metrics.json' with { type: 'json' };

const CHURN = 'churn_concentration';

/** The full report model with churn concentration stored at weight 0, as Load reporting now writes it. */
function infoModel() {
  const m = fullModel();
  m.sections.health.subscores = m.sections.health.subscores.map((s) =>
    s.key === CHURN ? { ...s, weight: 0, tone: 'neutral', informationOnly: true } : s,
  );
  return m;
}

describe('churn concentration weight (SCORE-003)', () => {
  it('WEIGHTS.churn_concentration is 0; the other six stay equal at 1', () => {
    expect(WEIGHTS[CHURN]).toBe(0);
    const scored = Object.entries(WEIGHTS).filter(([k]) => k !== CHURN);
    expect(scored).toHaveLength(6);
    for (const [, w] of scored) expect(w).toBe(1);
  });

  it('bumps WEIGHTS_VERSION by one to provisional-11', () => {
    expect(WEIGHTS_VERSION).toBe('provisional-11');
  });

  it('combineHealthScore leaves a weight-0 sub-score out of the mean and gives it weight 0', () => {
    const { healthScore, weights } = combineHealthScore(
      [
        { key: 'complexity', score: 80 },
        { key: 'ownership', score: 60 },
        { key: CHURN, score: 0 },
      ],
      WEIGHTS,
    );
    expect(healthScore).toBe(70);
    expect(weights).toEqual({ complexity: 0.5, ownership: 0.5, [CHURN]: 0 });
  });

  it('only weight-0 sub-scores: no health score (null, not NaN), each still weight 0', () => {
    const { healthScore, weights } = combineHealthScore([{ key: CHURN, score: 42 }], WEIGHTS);
    expect(healthScore).toBeNull();
    expect(weights).toEqual({ [CHURN]: 0 });
  });

  it('isInformationOnly is true for weight 0 only', () => {
    expect(INFORMATION_ONLY_LABEL).toBe('Information only');
    expect(isInformationOnly({ weight: 0 })).toBe(true);
    expect(isInformationOnly({ weight: 1 / 6 })).toBe(false);
    expect(isInformationOnly({ weight: null })).toBe(false);
    expect(isInformationOnly({})).toBe(false);
  });
});

describe('Overview sub-score list (SCORE-003)', () => {
  const rows = subscoreRows([
    { key: 'complexity', label: 'Complexity', status: 'analysed', score: 40, weight: 0.5, tone: 'red', detail: {} },
    { key: CHURN, label: 'Churn concentration', status: 'analysed', score: 42.3, weight: 0, tone: 'neutral', informationOnly: true, detail: {} },
  ]);
  const churn = rows.find((r) => r.key === CHURN);
  const complexity = rows.find((r) => r.key === 'complexity');

  it('labels churn concentration "Information only", keeps its value and draws a neutral bar', () => {
    expect(churn.informationOnly).toBe(true);
    expect(churn.infoLabel).toBe('Information only');
    expect(churn.v).toBe('42');
    expect(churn.w).toBe('42.3%');
    expect(churn.fg).toBe('var(--om-text-muted)');
  });

  it('a red-scoring churn concentration is still neutral when its weight is 0', () => {
    const [r] = subscoreRows([{ key: CHURN, label: 'Churn concentration', status: 'analysed', score: 10, weight: 0, tone: 'red', detail: {} }]);
    expect(r.fg).toBe('var(--om-text-muted)');
    expect(r.informationOnly).toBe(true);
  });

  it('scored sub-scores are unchanged', () => {
    expect(complexity.informationOnly).toBe(false);
    expect(complexity.infoLabel).toBe('');
    expect(complexity.fg).toBe('var(--om-danger)');
  });
});

describe('reports (SCORE-003)', () => {
  it('Markdown: the churn row reads "Information only" in the Weight column', () => {
    const md = renderReportMarkdown(infoModel());
    const row = md.split('\n').find((l) => l.startsWith('| Churn concentration'));
    expect(row).toBeDefined();
    const cells = row.split('|').map((c) => c.trim());
    expect(cells[2]).toBe('69.4 / 100');
    expect(cells[3]).toBe('Information only');
  });

  const NEUTRAL_FILL = '#b0b8c4'; // reportHtml.js BAR_FILL.neutral
  const fillOf = (m) => {
    const doc = new DOMParser().parseFromString(renderReportHtml(m, { appVersion: '0.1.0', generatedAt: new Date(0) }), 'text/html');
    return doc.querySelector(`tr[data-subscore="${CHURN}"] svg[data-bar] rect[data-fill]`)?.getAttribute('fill');
  };

  it('HTML: the churn row reads "Information only" and shows no weight', () => {
    const doc = new DOMParser().parseFromString(renderReportHtml(infoModel(), { appVersion: '0.1.0', generatedAt: new Date(0) }), 'text/html');
    const row = doc.querySelector(`tr[data-subscore="${CHURN}"]`);
    expect(row).not.toBeNull();
    const cells = [...row.querySelectorAll('td')].map((c) => c.textContent.trim());
    expect(cells.at(-1)).toBe('Information only');
    expect(row.textContent).not.toMatch(/\d+%/);
  });

  it('HTML: the churn bar is drawn in the neutral tone even when the model tone is red', () => {
    const m = infoModel();
    m.sections.health.subscores = m.sections.health.subscores.map((s) => (s.key === CHURN ? { ...s, tone: 'red' } : s));
    expect(fillOf(m)).toBe(NEUTRAL_FILL);
    expect(fillOf(fullModel())).not.toBe(NEUTRAL_FILL); // weight 1/7: the score's own tone
  });
});

describe('help text (SCORE-003)', () => {
  const entry = metrics.find((m) => m.id === `subscore_${CHURN}`);

  it('says churn concentration is information only and not part of the health score', () => {
    expect(entry.short).toMatch(/information only/i);
    expect(entry.long).toMatch(/not (part of|counted in) the health score|left out of the health score/i);
  });

  it('explains that concentrated change is normal, is what hotspots are built on, and shows how focused the hotspot list is', () => {
    expect(entry.long).toMatch(/normal/i);
    expect(entry.long).toMatch(/hotspot/i);
    expect(entry.long).toMatch(/how focused the hotspot list is/i);
  });
});
