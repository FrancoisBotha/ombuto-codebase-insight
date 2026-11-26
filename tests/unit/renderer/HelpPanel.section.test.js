// @vitest-environment happy-dom
// EGRS-009 (epic 35 §6 "Lower-bound note"): a help deep link to a section or a
// common question. helpStore.openSection opens the panel on About, and the
// panel scrolls to, and marks, the asked-for question inside its section. The
// External Service Calls "Why?" link uses it for the lower-bound question.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import HelpPanel from '../../../src/renderer/components/help/HelpPanel.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useHelpStore } from '../../../src/renderer/stores/helpStore.js';
import { LOWER_BOUND_HELP } from '../../../src/renderer/lib/egressModel.js';

let wrapper;
beforeEach(() => {
  setActivePinia(createPinia());
  window.insight = { settings: { helpPanel: vi.fn(async () => ({ open: false, width: 340 })), setHelpPanel: vi.fn(async (p) => p) } };
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  wrapper?.unmount();
  delete window.insight;
  delete Element.prototype.scrollIntoView;
});

describe('Help panel section deep link (EGRS-009)', () => {
  it('clears the question highlight when a glossary link becomes the focus', async () => {
    useInsightStore().go('external');
    const help = useHelpStore();
    help.openSection(LOWER_BOUND_HELP.section, LOWER_BOUND_HELP.question);
    wrapper = mount(HelpPanel, { attachTo: document.body, global: { stubs: { HelpChat: true } } });
    await flushPromises();
    expect(wrapper.get('[data-help-focused="true"]').text()).toBe(LOWER_BOUND_HELP.question);
    help.openAt('destination');
    await flushPromises();
    expect(wrapper.find('[data-help-focused="true"]').exists()).toBe(false);
    expect(wrapper.get('[data-help-metric="destination"]').attributes('data-focused')).toBe('true');
  });

  it('openSection opens About and sets a section focus with a fresh key each time', () => {
    const help = useHelpStore();
    help.setTab('ask');
    help.openSection('Common questions', 'Why?');
    expect(help.open).toBe(true);
    expect(help.tab).toBe('about');
    const first = help.focus;
    expect(first).toMatchObject({ section: 'Common questions', question: 'Why?' });
    help.openSection('Common questions', 'Why?');
    expect(help.focus.key).not.toBe(first.key);
  });

  it('scrolls to and marks the lower-bound question on External Service Calls', async () => {
    const store = useInsightStore();
    store.go('external');
    const help = useHelpStore();
    wrapper = mount(HelpPanel, { attachTo: document.body, global: { stubs: { HelpChat: true } } });
    await flushPromises();
    help.openSection(LOWER_BOUND_HELP.section, LOWER_BOUND_HELP.question);
    await flushPromises();
    const focused = wrapper.find('[data-help-focused="true"]');
    expect(focused.exists()).toBe(true);
    expect(focused.text()).toBe(LOWER_BOUND_HELP.question);
    expect(focused.element.closest(`[data-help-section="${LOWER_BOUND_HELP.section}"]`)).toBeTruthy();
    expect(focused.element.scrollIntoView).toHaveBeenCalled();
  });
});
