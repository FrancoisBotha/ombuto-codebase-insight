// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import { EditorView } from '@codemirror/view';
import PromptsTab from '../../../src/renderer/components/settings/PromptsTab.vue';
import SettingsView from '../../../src/renderer/views/SettingsView.vue';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { LOCATION_KEYS } from '../../../src/renderer/stores/navHistory.js';
import { createPromptsHandlers } from '../../../src/main/ai/prompts/promptsIpc.js';
import { createPromptOverridesStore } from '../../../src/main/ai/prompts/promptOverridesStore.js';

let wrapper, pinia, store, handlers, saved;
beforeEach(() => {
  pinia = createPinia(); setActivePinia(pinia);
  store = useInsightStore(); store.go('settings', { stab: 'prompts' });
  saved = {};
  const overrides = createPromptOverridesStore({ store: { get: () => saved, set: (_, v) => { saved = v; } } });
  handlers = createPromptsHandlers({ overrides });
  window.insight = { prompts: Object.fromEntries(Object.entries(handlers).map(([k, fn]) => [k, vi.fn(async (...args) => fn(...args))])) };
  vi.stubGlobal('confirm', vi.fn(() => false));
});
afterEach(() => { wrapper?.unmount(); wrapper = null; delete window.insight; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function open(component = PromptsTab) {
  wrapper = mount(component, { global: { plugins: [pinia], directives: { hover: {} } } });
  await flushPromises(); return wrapper;
}
const button = (label) => wrapper.findAll('button').find(b => b.text() === label);
function edit(text = 'Answer in five bullet points.') {
  const view = EditorView.findFromDOM(wrapper.find('.cm-editor').element);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}
describe('Settings prompts', () => {
  it('has General and Prompts tabs and remembers the location', async () => {
    await open(SettingsView);
    expect(LOCATION_KEYS.settings).toEqual(['ptab', 'stab']);
    expect(wrapper.find('[role=tab][aria-selected=true]').text()).toBe('Prompts');
    await button('General').trigger('click');
    expect(store.state.stab).toBe('general');
    expect(wrapper.find('[data-settings-analysis]').isVisible()).toBe(true);
  });
  it('lists every prompt grouped by flow with screens, and renders ordered editors, locks and markers', async () => {
    await open();
    expect(wrapper.findAll('[data-prompt-id]')).toHaveLength(handlers.list().length);
    expect(wrapper.find('[data-flow=ask]').text()).toContain('Ask the Codebase');
    expect(wrapper.find('[data-part=role] .cm-editor').exists()).toBe(true);
    expect(wrapper.find('[data-part=injection] .mdi-lock-outline').attributes('title')).toContain('Fixed:');
    expect(wrapper.find('[data-part=injection] .cm-editor').exists()).toBe(false);
    expect(wrapper.find('.prompt-placeholder').text()).toMatch(/«.*»/);
    expect(wrapper.find('.prompt-placeholder').attributes('title')).toBeTruthy();
    expect(wrapper.findAll('[data-part]').map(p => p.attributes('data-part'))).toEqual(handlers.get('ask.system').parts.map(p => p.key));
    expect(wrapper.text()).toContain('next request');
    expect(wrapper.text()).toContain('not regenerated');
  });
  it('saves changed editable parts, discards drafts and resets the prompt', async () => {
    await open(); expect(button('Save').attributes('disabled')).toBeDefined();
    edit(); await flushPromises(); await button('Save').trigger('click'); await flushPromises();
    expect(saved['ask.system'].role.text).toBe('Answer in five bullet points.');
    expect(wrapper.find('[data-prompt-id="ask.system"]').text()).toContain('Customised');
    edit('draft'); await flushPromises(); await button('Discard changes').trigger('click');
    expect(wrapper.find('.cm-content').text()).toContain('five bullet points');
    await button('Reset to default').trigger('click'); await flushPromises();
    expect(saved['ask.system']).toBeUndefined();
    expect(button('Save').attributes('disabled')).toBeDefined();
  });
  it('keeps edits and shows main validation errors inline', async () => {
    await open(); edit(''); await flushPromises(); await button('Save').trigger('click'); await flushPromises();
    expect(wrapper.find('[role=alert]').text()).toContain("can't be empty");
    expect(button('Save').attributes('disabled')).toBeUndefined();
  });
  it('shows the guard as view only without an editor', async () => {
    await open(); const guard = handlers.list().find(p => p.flow === 'guard');
    await wrapper.find(`[data-prompt-id="${guard.id}"]`).trigger('click'); await flushPromises();
    expect(wrapper.text()).toContain('View only'); expect(wrapper.find('.cm-editor').exists()).toBe(false);
  });
  it('does not describe other fixed prompts as the LLM guard', async () => {
    await open();
    await wrapper.find('[data-prompt-id="cli.connectionTest"]').trigger('click'); await flushPromises();
    expect(wrapper.find('article').text()).toContain('View only');
    expect(wrapper.find('article').text()).not.toContain('LLM guard');
    expect(wrapper.find('.cm-editor').exists()).toBe(false);
  });
  it('offers the new default when the saved default hash changed', async () => {
    saved = { 'ask.system': { role: { text: 'Old edit', defaultSha256: 'old' } } };
    await open(); expect(wrapper.text()).toContain('The default changed since you edited this');
    await button('View new default').trigger('click');
    expect(wrapper.find('[data-new-default]').text()).toContain(handlers.get('ask.system').parts[0].default);
  });
  it('guards prompt changes, tab changes, screen changes and Back without losing drafts', async () => {
    await open(SettingsView); edit(); await flushPromises();
    await button('General').trigger('click'); expect(store.state.stab).toBe('prompts');
    await wrapper.find('[data-prompt-id="ask.retry"]').trigger('click'); await flushPromises();
    expect(wrapper.find('.cm-content').text()).toContain('five bullet points');
    store.go('ask'); expect(store.scr).toBe('settings');
    const index = store.history.index; store.back(); expect(store.history.index).toBe(index);
    expect(window.confirm).toHaveBeenCalled();
    window.confirm.mockReturnValue(true); store.go('ask'); expect(store.scr).toBe('ask');
  });
  it('guards Forward, retains history on cancel, and removes the guard on unmount', async () => {
    store.go('ask'); store.back();
    await open(); edit(); await flushPromises();
    const index = store.history.index;
    store.forward(); expect(store.history.index).toBe(index);
    expect(store.scr).toBe('settings');
    window.confirm.mockReturnValue(true); store.forward();
    expect(store.scr).toBe('ask');
    expect(window.confirm).toHaveBeenCalledTimes(2);
    wrapper.unmount(); wrapper = null;
    store.back(); expect(window.confirm).toHaveBeenCalledTimes(2);
    expect(store.state.stab).toBe('prompts');
  });
  it('preserves drafts on a transport failure and protects window close', async () => {
    await open(); edit(); await flushPromises();
    window.insight.prompts.save.mockRejectedValueOnce(new Error('Connection lost'));
    await button('Save').trigger('click'); await flushPromises();
    expect(wrapper.find('[role=alert]').text()).toBe('Connection lost');
    expect(wrapper.find('.cm-content').text()).toContain('five bullet points');
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event); expect(event.defaultPrevented).toBe(true);
    await button('Discard changes').trigger('click');
    const clean = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(clean); expect(clean.defaultPrevented).toBe(false);
  });
});
