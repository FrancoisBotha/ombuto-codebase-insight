// Shared assertions for the metric tooltips on screens (epic 21 HELP-004,
// FR-148). Not a test file: the view tests import it.
//
// - tipIds(wrapper): the distinct glossary ids of every MetricTip on screen.
// - labelIds(wrapper, selector): for each element matching `selector`, the id
//   of the first MetricTip inside it (or wrapping it), or null when it has
//   none. Asserting the full list per container means a new stat cell, column
//   header or sub-score without a MetricTip shows up as a null and fails.
// - expectScreenTips(wrapper, screen, ids): the screen shows exactly `ids`, and
//   each is a glossary entry listed for that screen.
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

/** Per element matching `selector`: the first MetricTip's metric id, or null. */
export function labelIds(wrapper, selector) {
  return wrapper.findAll(selector).map((el) => tipFor(wrapper, el)?.props('metric') ?? null);
}

/** The screen shows exactly these glossary ids, each one listed for `screen`. */
export function expectScreenTips(wrapper, screen, ids) {
  expect(tipIds(wrapper)).toEqual([...ids].sort());
  for (const id of ids) {
    const m = getMetric(id);
    expect(m, `glossary entry ${id}`).toBeTruthy();
    expect(m.screens, `${id} lists screen ${screen}`).toContain(screen);
  }
}

/** The tooltip text of the MetricTip inside (or around) `el`. */
export function tipText(wrapper, el) {
  const t = tipFor(wrapper, el);
  return t ? t.find('[role="tooltip"]').text() : null;
}
