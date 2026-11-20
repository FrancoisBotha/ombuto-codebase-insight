// Shared assertions for the metric tooltips on screens (epic 21 HELP-005,
// FR-148). Not a test file: the view tests import it.
//
// - tipIds(wrapper): the sorted distinct glossary ids of every MetricTip shown.
// - labelIds(wrapper, selector): for each element matching `selector`, the id
//   of the MetricTip inside it (or wrapping it), or null when it has none.
//   Asserting the full list per container means a new stat cell, column
//   header or score without a MetricTip shows up as a null and fails.
// - expectScreenTips(wrapper, screen, ids): the screen shows exactly `ids`,
//   and each is a glossary entry that lists that screen.
import { expect } from 'vitest';
import MetricTip from '../../../src/renderer/components/ds/MetricTip.vue';
import { getMetric } from '../../../src/shared/help/glossary.js';

/** Every MetricTip component instance under `wrapper`. */
export const tips = (wrapper) => wrapper.findAllComponents(MetricTip);

/** Sorted distinct metric ids of the MetricTips under `wrapper`. */
export const tipIds = (wrapper) => [...new Set(tips(wrapper).map((c) => c.props('metric')))].sort();

/** The MetricTip inside (or around) a DOM element, or null. */
export function tipFor(wrapper, el) {
  const node = el.element ?? el;
  return tips(wrapper).find((c) => {
    const t = c.element;
    return t && typeof t.contains === 'function' && (node.contains(t) || t.contains(node));
  }) ?? null;
}

/** Per element matching `selector`: its MetricTip's metric id, or null. */
export function labelIds(wrapper, selector) {
  return wrapper.findAll(selector).map((el) => tipFor(wrapper, el)?.props('metric') ?? null);
}

/** The MetricTip of the given metric id (first one), or undefined. */
export const tipOf = (wrapper, id) => tips(wrapper).find((c) => c.props('metric') === id);

/** The screen shows exactly these glossary ids, each one listed for `screen`. */
export function expectScreenTips(wrapper, screen, ids) {
  expect(tipIds(wrapper)).toEqual([...new Set(ids)].sort());
  for (const id of ids) {
    const m = getMetric(id);
    expect(m, `glossary entry ${id}`).toBeTruthy();
    expect(m.screens, `${id} lists screen ${screen}`).toContain(screen);
  }
  // Every MetricTip resolved to a glossary entry: it renders a real tooltip.
  for (const c of tips(wrapper)) expect(c.find('[role="tooltip"]').exists(), `tooltip for ${c.props('metric')}`).toBe(true);
}
