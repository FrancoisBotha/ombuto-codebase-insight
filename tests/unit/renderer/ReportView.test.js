// @vitest-environment happy-dom
// SHARE-007 (epic 22 FR-151..FR-154): the Share Report screen on real data.
// The section checklist and "Include contributor names" load and save per repo
// through report:settings, unavailable sections are disabled with their
// reason, the preview is renderReportHtml's output in a sandboxed iframe, the
// Export buttons call report:export and toast the result, and the AI
// narrative row follows report:narrative's states.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ReportView from '../../../src/renderer/views/ReportView.vue';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { useAppStore } from '../../../src/renderer/stores/appStore.js';
import { renderReportHtml } from '../../../src/shared/report/reportHtml.js';
import { REPORT_SECTION_KEYS } from '../../../src/shared/report/reportSections.js';
import { fullModel, NARRATIVE_TEXT } from '../../fixtures/report/reportModels.js';

const SECRETS_OFF = 'The secret scan is off. Turn it on in Settings and analyse again.';
const NO_PROVIDER = 'No AI provider is set up. Choose one in Settings → AI.';

/** fullModel() for a section choice, with the secret scan off and the narrative per `narrative`. */
function modelFor({ sections, includeNames }, narrative) {
  const base = fullModel();
  const built = { ...base.sections };
  // XLAP-030: the Anti-patterns section (not in the shared fixture model).
  built.antipatterns ??= {
    key: 'antipatterns', label: 'Anti-patterns', available: true, reason: null, total: 0,
    byMaturity: { default: 0, warning: 0 }, bySeverity: { error: 0, warning: 0 }, checked: { functions: 12, rules: 5 },
    byRule: [], pathCount: 0, paths: [],
  };
  built.secrets ={ key: 'secrets', label: 'Secrets', available: false, reason: SECRETS_OFF };
  if (narrative.state !== 'ready') {
    built.narrative = { key: 'narrative', label: 'AI narrative', available: false, reason: narrative.reason, state: narrative.state, aiWritten: true, text: null, provider: null, model: null };
  } else {
    built.narrative = { ...built.narrative, state: 'ready', text: narrative.narrative.text, provider: narrative.narrative.provider, model: narrative.narrative.model };
  }
  const out = {};
  for (const k of sections) out[k] = built[k];
  return {
    ...base,
    repo: { name: 'jefffinance', branch: 'main' },
    options: { sections: [...sections], includeNames },
    contributors: { hidden: !includeNames, count: base.contributors?.count ?? 1 },
    availability: REPORT_SECTION_KEYS.map((key) => ({ key, label: built[key].label, available: built[key].available, reason: built[key].reason, selected: sections.includes(key) })),
    sections: out,
  };
}

const READY = { state: 'ready', code: null, reason: null, narrative: { text: NARRATIVE_TEXT, provider: 'ollama', model: 'llama3.2:3b', createdAt: '2026-11-21T00:00:00Z', guarded: false }, requestId: null };
const NOT_GENERATED = { state: 'not-generated', code: 'not-generated', reason: 'The AI narrative is not generated yet.', narrative: null, requestId: null };
const UNAVAILABLE = { state: 'unavailable', code: 'no-provider', reason: NO_PROVIDER, narrative: null, requestId: null };

let calls;
let narrative;
let settings;
let eventListener;
let exportResult;
let generateResult;

function installBridge() {
  calls = { settings: 0, setSettings: [], model: [], export: [], get: [], generate: [], cancel: [] };
  window.insight = {
    report: {
      settings: () => { calls.settings += 1; return Promise.resolve({ ...settings }); },
      setSettings: (patch) => {
        calls.setSettings.push(patch);
        settings = { ...settings, ...patch };
        return Promise.resolve({ ok: true, settings: { ...settings } });
      },
      model: (options) => {
        calls.model.push(options);
        const choice = { sections: options?.sections ?? settings.sections, includeNames: options?.includeNames ?? settings.includeNames };
        return Promise.resolve(modelFor(choice, narrative));
      },
      export: (request) => { calls.export.push(request); return Promise.resolve(exportResult(request)); },
      narrative: {
        get: (options) => { calls.get.push(options); return Promise.resolve({ ok: true, commitSha: 'c0ffee12', sectionsKey: 'k', ...narrative }); },
        generate: (options) => { calls.generate.push(options); return Promise.resolve(generateResult(options)); },
        cancel: (requestId) => { calls.cancel.push(requestId); return Promise.resolve(true); },
        onEvent: (cb) => { eventListener = cb; return () => { eventListener = null; }; },
      },
    },
  };
}

let pinia;
async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
}
async function mountView() {
  const wrapper = mount(ReportView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } } });
  await settle();
  return wrapper;
}
const row = (w, key) => w.get(`[data-test="rp-section"][data-key="${key}"]`);
const box = (w, key) => row(w, key).get('input[type="checkbox"]');
const lastModelCall = () => calls.model[calls.model.length - 1];

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  useRepoStore().repo = { name: 'jefffinance', path: '/r/jefffinance', repoId: 'r1', headSha: 'c0ffee1234567890' };
  useAppStore().version = '0.9.1';
  settings = { sections: ['summary', 'health', 'hotspots', 'risks', 'secrets'], includeNames: false };
  narrative = NOT_GENERATED;
  eventListener = null;
  exportResult = (req) => ({ ok: true, path: `C:\\Users\\me\\Downloads\\jefffinance-health-2026-11-21.${req.format}` });
  generateResult = () => ({ ok: true, requestId: 'req-1', sectionsKey: 'k' });
  installBridge();
});

afterEach(() => {
  delete window.insight;
});

describe('ReportView options persistence (FR-151, FR-152)', () => {
  it('loads the repo\'s stored sections and names option and builds the model with them', async () => {
    settings = { sections: ['summary', 'risks'], includeNames: true };
    const w = await mountView();
    expect(calls.settings).toBeGreaterThan(0);
    expect(box(w, 'summary').element.checked).toBe(true);
    expect(box(w, 'risks').element.checked).toBe(true);
    expect(box(w, 'health').element.checked).toBe(false);
    expect(w.get('[data-test="rp-names"]').element.checked).toBe(true);
    expect(lastModelCall()).toEqual({ sections: ['summary', 'risks'], includeNames: true });
    w.unmount();
  });

  it('saves a section toggle for the repo and rebuilds the model', async () => {
    const w = await mountView();
    await box(w, 'quality').setValue(true);
    await settle();
    expect(calls.setSettings.at(-1)).toEqual({ sections: ['summary', 'health', 'hotspots', 'risks', 'quality', 'secrets'] });
    expect(lastModelCall().sections).toContain('quality');
    await box(w, 'health').setValue(false);
    await settle();
    expect(calls.setSettings.at(-1).sections).not.toContain('health');
    w.unmount();
  });

  it('saves "Include contributor names" for the repo', async () => {
    const w = await mountView();
    await w.get('[data-test="rp-names"]').setValue(true);
    await settle();
    expect(calls.setSettings.at(-1)).toEqual({ includeNames: true });
    expect(lastModelCall().includeNames).toBe(true);
    w.unmount();
  });
});

describe('ReportView disabled sections', () => {
  it('disables an unavailable section and shows its reason', async () => {
    const w = await mountView();
    expect(box(w, 'secrets').element.disabled).toBe(true);
    expect(box(w, 'secrets').element.checked).toBe(false);
    expect(row(w, 'secrets').text()).toContain(SECRETS_OFF);
    expect(box(w, 'summary').element.disabled).toBe(false);
    expect(row(w, 'summary').text()).not.toContain(SECRETS_OFF);
    w.unmount();
  });

  it('disables the AI narrative with the reason when no provider is set up', async () => {
    narrative = UNAVAILABLE;
    const w = await mountView();
    expect(box(w, 'narrative').element.disabled).toBe(true);
    expect(row(w, 'narrative').text()).toContain(NO_PROVIDER);
    w.unmount();
  });

  it('keeps the AI narrative selectable when it is only not generated yet', async () => {
    const w = await mountView();
    expect(box(w, 'narrative').element.disabled).toBe(false);
    w.unmount();
  });
});

describe('ReportView preview (FR-151)', () => {
  it('renders renderReportHtml output in a sandboxed iframe without allow-scripts', async () => {
    const w = await mountView();
    const frame = w.get('iframe[data-test="rp-preview"]');
    expect(frame.attributes('sandbox')).toBeDefined();
    expect(frame.attributes('sandbox')).not.toContain('allow-scripts');
    expect(frame.attributes('src')).toBeUndefined();
    const srcdoc = frame.attributes('srcdoc');
    const model = modelFor(settings, narrative);
    const expected = renderReportHtml(model, { appVersion: '0.9.1', generatedAt: new Date() });
    // Same document as the renderer produces for this model (the date line may differ only by the clock).
    expect(srcdoc.startsWith('<!DOCTYPE html>')).toBe(true);
    expect(srcdoc).toBe(expected);
    expect(srcdoc).toContain('jefffinance');
    expect(srcdoc).toContain('0.9.1');
    expect(srcdoc).not.toContain('<script');
    w.unmount();
  });

  it('updates when the options change', async () => {
    const w = await mountView();
    const before = w.get('iframe[data-test="rp-preview"]').attributes('srcdoc');
    expect(before).toContain('Contributor names hidden.');
    await w.get('[data-test="rp-names"]').setValue(true);
    await settle();
    const after = w.get('iframe[data-test="rp-preview"]').attributes('srcdoc');
    expect(after).not.toBe(before);
    expect(after).toContain('Contributor names included.');
    await box(w, 'hotspots').setValue(false);
    await settle();
    const third = w.get('iframe[data-test="rp-preview"]').attributes('srcdoc');
    expect(third).not.toBe(after);
    w.unmount();
  });
});

describe('ReportView export (FR-153)', () => {
  it.each([['html', 'HTML'], ['pdf', 'PDF'], ['md', 'Markdown']])('Export %s calls report:export with the current options and toasts the saved path', async (format, label) => {
    const w = await mountView();
    const button = w.get(`[data-test="rp-export"][data-format="${format}"]`);
    expect(button.text()).toContain(label);
    await button.trigger('click');
    await settle();
    expect(calls.export).toEqual([{ format, sections: settings.sections, includeNames: false }]);
    expect(useInsightStore().state.toast).toContain(`C:\\Users\\me\\Downloads\\jefffinance-health-2026-11-21.${format}`);
    w.unmount();
  });

  it('toasts the error when the export fails', async () => {
    exportResult = () => ({ ok: false, error: 'EACCES: permission denied' });
    const w = await mountView();
    await w.get('[data-test="rp-export"][data-format="pdf"]').trigger('click');
    await settle();
    expect(useInsightStore().state.toast).toContain('EACCES: permission denied');
    w.unmount();
  });

  it('shows no toast when the save dialog is cancelled', async () => {
    exportResult = () => ({ ok: false, canceled: true });
    const w = await mountView();
    await w.get('[data-test="rp-export"][data-format="html"]').trigger('click');
    await settle();
    expect(useInsightStore().state.toast).toBeNull();
    w.unmount();
  });

  it('has no prototype banner and no sample data', async () => {
    const w = await mountView();
    expect(w.find('.om-prototype-banner').exists()).toBe(false);
    expect(w.text()).not.toContain('harbor-api');
    w.unmount();
  });
});

describe('ReportView AI narrative row (FR-154)', () => {
  const nrow = (w) => w.get('[data-test="rp-narrative"]');

  it('not generated: offers Generate, which starts a generation for the current options', async () => {
    const w = await mountView();
    expect(nrow(w).attributes('data-state')).toBe('not-generated');
    await w.get('[data-test="rp-narrative-generate"]').trigger('click');
    await settle();
    expect(calls.generate).toEqual([{ sections: settings.sections, includeNames: false }]);
    expect(nrow(w).attributes('data-state')).toBe('generating');
    w.unmount();
  });

  it('generating: Cancel stops the run', async () => {
    const w = await mountView();
    await w.get('[data-test="rp-narrative-generate"]').trigger('click');
    await settle();
    expect(w.find('[data-test="rp-narrative-generate"]').exists()).toBe(false);
    await w.get('[data-test="rp-narrative-cancel"]').trigger('click');
    await settle();
    expect(calls.cancel).toEqual(['req-1']);
    eventListener({ requestId: 'req-1', sectionsKey: 'k', type: 'cancelled' });
    await settle();
    expect(nrow(w).attributes('data-state')).toBe('not-generated');
    w.unmount();
  });

  it('shows generating for a run already in progress', async () => {
    narrative = { ...NOT_GENERATED, state: 'generating', requestId: 'req-9' };
    const w = await mountView();
    expect(nrow(w).attributes('data-state')).toBe('generating');
    await w.get('[data-test="rp-narrative-cancel"]').trigger('click');
    await settle();
    expect(calls.cancel).toEqual(['req-9']);
    w.unmount();
  });

  it('done: becomes ready and rebuilds the preview with the narrative', async () => {
    settings = { ...settings, sections: [...settings.sections, 'narrative'] };
    const w = await mountView();
    await w.get('[data-test="rp-narrative-generate"]').trigger('click');
    await settle();
    narrative = READY;
    const modelCalls = calls.model.length;
    eventListener({ requestId: 'req-1', sectionsKey: 'k', type: 'done', narrative: READY.narrative });
    await settle();
    expect(calls.model.length).toBeGreaterThan(modelCalls);
    expect(nrow(w).attributes('data-state')).toBe('ready');
    expect(w.get('iframe[data-test="rp-preview"]').attributes('srcdoc')).toContain('fixture-repo is in fair shape');
    w.unmount();
  });

  it('ignores events of other runs', async () => {
    const w = await mountView();
    await w.get('[data-test="rp-narrative-generate"]').trigger('click');
    await settle();
    eventListener({ requestId: 'other', sectionsKey: 'k', type: 'cancelled' });
    await settle();
    expect(nrow(w).attributes('data-state')).toBe('generating');
    w.unmount();
  });

  it('error: toasts the message and returns to the stored state', async () => {
    const w = await mountView();
    await w.get('[data-test="rp-narrative-generate"]').trigger('click');
    await settle();
    eventListener({ requestId: 'req-1', sectionsKey: 'k', type: 'error', error: { code: 'narrative_invalid', message: 'The narrative named files not in the report.' } });
    await settle();
    expect(useInsightStore().state.toast).toContain('The narrative named files not in the report.');
    expect(nrow(w).attributes('data-state')).toBe('not-generated');
    w.unmount();
  });

  it('ready: shows the provider and model and offers Regenerate', async () => {
    narrative = READY;
    const w = await mountView();
    expect(nrow(w).attributes('data-state')).toBe('ready');
    expect(nrow(w).text()).toContain('ollama');
    expect(nrow(w).text()).toContain('llama3.2:3b');
    expect(w.find('[data-test="rp-narrative-generate"]').exists()).toBe(false);
    await w.get('[data-test="rp-narrative-regenerate"]').trigger('click');
    await settle();
    expect(calls.generate).toEqual([{ sections: settings.sections, includeNames: false, regenerate: true }]);
    expect(nrow(w).attributes('data-state')).toBe('generating');
    w.unmount();
  });

  it('unavailable: shows the reason and no Generate button', async () => {
    narrative = UNAVAILABLE;
    const w = await mountView();
    expect(nrow(w).attributes('data-state')).toBe('unavailable');
    expect(nrow(w).text()).toContain(NO_PROVIDER);
    expect(w.find('[data-test="rp-narrative-generate"]').exists()).toBe(false);
    expect(w.find('[data-test="rp-narrative-regenerate"]').exists()).toBe(false);
    w.unmount();
  });

  it('a generate refused by main toasts its message', async () => {
    generateResult = () => ({ ok: false, code: 'busy', message: 'An AI narrative is already being written.' });
    const w = await mountView();
    await w.get('[data-test="rp-narrative-generate"]').trigger('click');
    await settle();
    expect(useInsightStore().state.toast).toContain('An AI narrative is already being written.');
    expect(nrow(w).attributes('data-state')).toBe('not-generated');
    w.unmount();
  });
});

describe('ReportView empty state', () => {
  it('shows "Analyse a repository first." with no repo open and calls nothing that exports', async () => {
    useRepoStore().repo = null;
    const w = await mountView();
    expect(w.get('[data-test="rp-empty"]').text()).toContain('Analyse a repository first.');
    expect(w.find('iframe[data-test="rp-preview"]').exists()).toBe(false);
    expect(w.find('[data-test="rp-export"]').exists()).toBe(false);
    w.unmount();
  });

  it('shows the empty state when the open repo has no analysis', async () => {
    window.insight.report.model = () => Promise.resolve({ ...modelFor(settings, narrative), available: false, reason: 'This commit has not been analysed yet.' });
    const w = await mountView();
    expect(w.get('[data-test="rp-empty"]').text()).toContain('Analyse a repository first.');
    expect(w.get('[data-test="rp-empty"]').text()).toContain('This commit has not been analysed yet.');
    expect(w.find('iframe[data-test="rp-preview"]').exists()).toBe(false);
    w.unmount();
  });
});
