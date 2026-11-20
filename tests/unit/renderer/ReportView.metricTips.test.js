// @vitest-environment happy-dom
// HELP-005 (epic 21 FR-148): every metric label, sub-score and score on the
// Share Report preview carries a MetricTip with its glossary id: the health
// score, the executive summary, the health breakdown, the hotspot and risk
// sections and the README badges. A new cell or badge without one shows up as
// null below and fails.
import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import ReportView from '../../../src/renderer/views/ReportView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { REPORT_SUBSCORES } from '../../../src/renderer/data/insightData.js';
import { labelIds, tipFor, tipOf, expectScreenTips } from './screenMetricTips.js';

function mountView() {
  const pinia = createPinia();
  const store = useInsightStore(pinia);
  const wrapper = mount(ReportView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  return { wrapper, store };
}

const ALL = [
  'health_score', 'lines_of_code', 'contributors', 'test_to_source_ratio', 'import_cycles',
  'subscore_complexity', 'subscore_structure', 'subscore_quality', 'subscore_dependencies', 'subscore_ownership',
  'churn_x_complexity', 'churn', 'complexity', 'key_risk_severity',
];

describe('ReportView metric tooltips (HELP-005)', () => {
  it('puts the health score in a MetricTip with its value', () => {
    const { wrapper } = mountView();
    expect(labelIds(wrapper, '[data-report-score]')).toEqual(['health_score']);
    expect(tipFor(wrapper, wrapper.find('[data-report-score]')).props('value')).toBe(72);
    wrapper.unmount();
  });

  it('labels every executive summary cell', () => {
    const { wrapper } = mountView();
    expect(labelIds(wrapper, '[data-report-cell]')).toEqual(['lines_of_code', 'contributors', 'test_to_source_ratio', 'import_cycles']);
    wrapper.unmount();
  });

  it('labels every health breakdown row with its sub-score and value', () => {
    const { wrapper } = mountView();
    expect(labelIds(wrapper, '[data-report-subscore]'))
      .toEqual(['subscore_complexity', 'subscore_structure', 'subscore_quality', 'subscore_dependencies', 'subscore_ownership']);
    expect(tipOf(wrapper, 'subscore_dependencies').props('value')).toBe(REPORT_SUBSCORES[3][1]);
    wrapper.unmount();
  });

  it('labels the section headers, hotspot columns and risk severities', () => {
    const { wrapper } = mountView();
    expect(labelIds(wrapper, '[data-report-section]')).toEqual(['health_score', 'churn_x_complexity', 'key_risk_severity', 'subscore_dependencies']);
    const rows = wrapper.findAll('[data-report-churn]').length;
    expect(rows).toBeGreaterThan(0);
    expect(labelIds(wrapper, '[data-report-churn]')).toEqual(Array(rows).fill('churn'));
    expect(labelIds(wrapper, '[data-report-cc]')).toEqual(Array(rows).fill('complexity'));
    expect(labelIds(wrapper, '[data-report-risk]')).toEqual(['key_risk_severity', 'key_risk_severity']);
    wrapper.unmount();
  });

  it('labels every README badge with its metric', () => {
    const { wrapper } = mountView();
    expect(labelIds(wrapper, '[data-report-badge]')).toEqual(['health_score', 'churn_x_complexity', 'import_cycles', 'test_to_source_ratio']);
    wrapper.unmount();
  });

  it('shows only glossary metrics listed for the report screen', () => {
    const { wrapper } = mountView();
    expectScreenTips(wrapper, 'report', ALL);
    wrapper.unmount();
  });
});
