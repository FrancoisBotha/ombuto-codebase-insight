// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import MetricTip from '../../../src/renderer/components/ds/MetricTip.vue';
import { OPEN_HELP_EVENT } from '../../../src/renderer/lib/helpEvents.js';
import { getMetric } from '../../../src/shared/help/glossary.js';

// HELP-003 / FR-148: a metric tooltip from the glossary.

let wrapper;
afterEach(() => {
  wrapper?.unmount();
  wrapper = null;
  vi.restoreAllMocks();
});

function mountMetric(props, slot = '<span class="anchor">Value</span>') {
  return mount(MetricTip, { props, slots: { default: slot }, attachTo: document.body });
}
const tip = (w) => w.find('[role="tooltip"]');

describe('MetricTip.vue', () => {
  it('renders the anchor inside an OmTooltip', () => {
    wrapper = mountMetric({ metric: 'health_score', value: 85 });
    expect(wrapper.find('.anchor').exists()).toBe(true);
    expect(tip(wrapper).exists()).toBe(true);
    expect(wrapper.find('[aria-describedby]').attributes('aria-describedby')).toBe(tip(wrapper).attributes('id'));
  });

  it('falls back to the metric name when no anchor slot is given', () => {
    wrapper = mount(MetricTip, { props: { metric: 'health_score' }, attachTo: document.body });
    expect(wrapper.find('[aria-describedby]').text()).toBe('Health score');
  });

  it('shows the name in bold, the short text and a muted "Computed from" line', () => {
    wrapper = mountMetric({ metric: 'health_score', value: 85 });
    const m = getMetric('health_score');
    const name = tip(wrapper).find('strong');
    expect(name.exists()).toBe(true);
    expect(name.text()).toBe(m.name);
    expect(tip(wrapper).text()).toContain(m.short);
    const computed = tip(wrapper).find('.om-metric-tip__computed');
    expect(computed.exists()).toBe(true);
    expect(computed.text()).toBe(`Computed from ${m.computedFrom.join(', ')}`);
  });

  it('shows the band of the current value when the glossary has thresholds', () => {
    wrapper = mountMetric({ metric: 'health_score', value: 85 });
    const band = tip(wrapper).find('.om-metric-tip__band');
    expect(band.exists()).toBe(true);
    expect(band.text()).toContain('GOOD');
    expect(band.find('.om-tone-green').exists()).toBe(true);
  });

  it('picks the band for lower values too', () => {
    wrapper = mountMetric({ metric: 'health_score', value: 42 });
    const band = tip(wrapper).find('.om-metric-tip__band');
    expect(band.text()).toContain('POOR');
    expect(band.text()).not.toContain('GOOD');
    expect(band.find('.om-tone-red').exists()).toBe(true);
  });

  it('shows no band when there is no current value', () => {
    wrapper = mountMetric({ metric: 'health_score' });
    expect(tip(wrapper).find('.om-metric-tip__band').exists()).toBe(false);
  });

  it('shows no band for metrics the UI does not colour', () => {
    wrapper = mountMetric({ metric: 'lines_of_code', value: 1234 });
    expect(getMetric('lines_of_code').thresholds).toEqual([]);
    expect(tip(wrapper).find('.om-metric-tip__band').exists()).toBe(false);
  });

  it('has a "More in help" link that emits open-help with the metric id', async () => {
    const seen = [];
    const onWindow = (e) => seen.push(e.detail);
    window.addEventListener(OPEN_HELP_EVENT, onWindow);
    wrapper = mountMetric({ metric: 'health_score', value: 85 });
    const more = tip(wrapper).find('.om-metric-tip__more');
    expect(more.exists()).toBe(true);
    expect(more.text()).toContain('More in help');
    await more.trigger('click');
    await flushPromises();
    window.removeEventListener(OPEN_HELP_EVENT, onWindow);
    expect(wrapper.emitted('open-help')).toEqual([['health_score']]);
    expect(seen).toEqual([{ metricId: 'health_score' }]);
  });

  it('renders the anchor without a tooltip for an unknown metric id and warns', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => { wrapper = mountMetric({ metric: 'no_such_metric_xyz', value: 3 }); }).not.toThrow();
    expect(wrapper.find('.anchor').exists()).toBe(true);
    expect(tip(wrapper).exists()).toBe(false);
    expect(wrapper.find('[aria-describedby]').exists()).toBe(false);
    expect(warn).toHaveBeenCalled();
    expect(String(warn.mock.calls[0][0])).toContain('no_such_metric_xyz');
  });

  // HELP-004: screen-specific context (the health score's provisional /
  // weights_version line, the fix-commit keywords) rides along as a note.
  it('shows a screen-specific note line when given one, and none otherwise', () => {
    wrapper = mountMetric({ metric: 'health_score', value: 85, note: 'weights_version provisional-1' });
    const note = tip(wrapper).find('.om-metric-tip__note');
    expect(note.exists()).toBe(true);
    expect(note.text()).toBe('weights_version provisional-1');
    wrapper.unmount();
    wrapper = mountMetric({ metric: 'health_score', value: 85 });
    expect(tip(wrapper).find('.om-metric-tip__note').exists()).toBe(false);
  });

  // HELP-004: tips sit inside clickable rows (sub-score bars, co-change rows);
  // using the tooltip must not trigger the row.
  it('does not let clicks inside the tooltip reach the surrounding row', async () => {
    const onRow = vi.fn();
    const Host = {
      components: { MetricTip },
      setup: () => ({ onRow }),
      template: '<div class="row" @click="onRow"><MetricTip metric="health_score"><span class="anchor">85</span></MetricTip></div>',
    };
    wrapper = mount(Host, { attachTo: document.body });
    await wrapper.find('.om-metric-tip__more').trigger('click');
    await wrapper.find('.om-metric-tip__short').trigger('click');
    expect(onRow).not.toHaveBeenCalled();
    await wrapper.find('.anchor').trigger('click');
    expect(onRow).toHaveBeenCalledTimes(1);
  });

  it('never throws for a missing or non-string metric id', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => { wrapper = mountMetric({ metric: undefined }); }).not.toThrow();
    expect(wrapper.find('.anchor').exists()).toBe(true);
    expect(tip(wrapper).exists()).toBe(false);
  });
});
