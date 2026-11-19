// @vitest-environment happy-dom
// CDIAG-011 (epic 17 FR-117, NFR-032): the Diagrams Export menu and Copy
// Mermaid. Each format is built in the renderer (Mermaid / PlantUML text, a
// standalone SVG, a PNG rasterised from it at 2x) and written through
// diagrams:export, whose native save dialog lives in main
// (tests/unit/main/diagrams/diagramExportIpc.test.js). Copy Mermaid goes
// through diagrams:copy. The prototype shortcuts (⌘⇧M, ⌘⇧S, ⌘⇧P, ⌘C; Ctrl on
// Windows and Linux) run the same items.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mount, flushPromises } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import ELK from 'elkjs/lib/elk.bundled.js';
import DiagramsView from '../../../src/renderer/views/DiagramsView.vue';
import { useRepoStore } from '../../../src/renderer/stores/repoStore.js';
import { useInsightStore } from '../../../src/renderer/stores/insightStore.js';
import { setModuleLayoutRunner } from '../../../src/renderer/lib/moduleLayout.js';
import { setPngRasteriser } from '../../../src/renderer/lib/diagramSvg.js';
import { toMermaid, toPlantUml } from '../../../src/shared/diagrams/diagramSource.js';
import { DIAGRAM_TYPES, DIAGRAM_LABELS, DIAGRAM_KIND } from '../../../src/shared/diagrams/diagramModel.js';
import { erdModel, gitGraphModel, hostileErdModel } from '../../fixtures/diagrams/models.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const GOLDEN = path.join(ROOT, 'tests/fixtures/diagrams/golden');
const elk = new ELK();
const golden = (name) => fs.readFileSync(path.join(GOLDEN, name), 'utf8').replace(/\r\n/g, '\n');

const group = (type, diagrams = []) => ({ type, label: DIAGRAM_LABELS[type], kind: DIAGRAM_KIND[type], stage: 'transform', scopes: ['repo'], available: true, reason: null, diagrams });
const listOf = (models) => ({
  commitSha: 'c0ffee12',
  groups: DIAGRAM_TYPES.map((t) => group(t, models.filter((m) => m.type === t).map((m) => ({ type: m.type, scope: m.scope, title: m.title, source: m.source, counts: {} })))),
});

function bridge(models, { result = (req) => ({ ok: true, path: `/home/me/Downloads/${req.fileName}` }) } = {}) {
  const exports = [];
  const copies = [];
  window.insight = {
    diagrams: {
      list: () => Promise.resolve(listOf(models)),
      get: (type, scope) => Promise.resolve(models.find((m) => m.type === type && JSON.stringify(m.scope) === JSON.stringify(scope)) ?? null),
      export: (req) => { exports.push(req); return Promise.resolve(result(req)); },
      copy: (text) => { copies.push(text); return Promise.resolve({ ok: true }); },
    },
  };
  return { exports, copies };
}

let pinia;
async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await flushPromises();
    await new Promise((r) => setTimeout(r, 0));
  }
  await flushPromises();
}
async function mountView() {
  const wrapper = mount(DiagramsView, { global: { plugins: [pinia], directives: { hover: {} }, stubs: { Teleport: true } }, attachTo: document.body });
  await settle();
  return wrapper;
}
async function openMenu(w) {
  await w.get('[data-test="dg-export"]').trigger('click');
  await flushPromises();
  return w.findAll('[data-test="dg-export-item"]');
}
const item = (w, id) => w.get(`[data-test="dg-export-item"][data-id="${id}"]`);
const key = (k, over = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, ctrlKey: true, bubbles: true, ...over }));

const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
let rasterised;

beforeEach(() => {
  pinia = createPinia();
  setActivePinia(pinia);
  useRepoStore().repo = { name: 'harbor', path: '/r/harbor', repoId: 'r1', headSha: 'c0ffee1234567890' };
  setModuleLayoutRunner((g) => elk.layout(g));
  rasterised = [];
  setPngRasteriser(async (svg, w, h) => { rasterised.push({ svg, w, h }); return PNG; });
});
afterEach(() => {
  setModuleLayoutRunner(null);
  setPngRasteriser(null);
  delete window.insight;
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('Export menu (criterion 1)', () => {
  it('opens the prototype menu: Mermaid, PlantUML, SVG, PNG 2×, Copy Mermaid', async () => {
    bridge([erdModel()]);
    const w = await mountView();
    const items = await openMenu(w);
    expect(items.map((i) => i.attributes('data-id'))).toEqual(['mmd', 'puml', 'svg', 'png', 'copy']);
    expect(items.map((i) => i.get('[data-test="dg-export-label"]').text())).toEqual(['Mermaid', 'PlantUML', 'SVG', 'PNG · 2×', 'Copy Mermaid']);
    expect(item(w, 'svg').text()).toMatch(/Shift\+S|⇧S/);
    w.unmount();
  });

  it('writes .mmd with the default <repo>-<diagram>-<short sha> file name (criterion 2)', async () => {
    const { exports } = bridge([erdModel()]);
    const w = await mountView();
    await openMenu(w);
    await item(w, 'mmd').trigger('click');
    await settle();
    expect(exports).toEqual([{ format: 'mmd', fileName: 'harbor-database-schema-c0ffee1.mmd', data: toMermaid(erdModel()).text }]);
    expect(useInsightStore().state.toast).toMatch(/Saved .*harbor-database-schema-c0ffee1\.mmd/);
    expect(w.find('[data-test="dg-export-item"]').exists()).toBe(false);
    w.unmount();
  });

  it('writes .puml, .svg and a 2x .png rasterised from the SVG', async () => {
    const { exports } = bridge([erdModel()]);
    const w = await mountView();
    for (const id of ['puml', 'svg', 'png']) {
      await openMenu(w);
      await item(w, id).trigger('click');
      await settle();
    }
    expect(exports.map((e) => [e.format, e.fileName])).toEqual([
      ['puml', 'harbor-database-schema-c0ffee1.puml'],
      ['svg', 'harbor-database-schema-c0ffee1.svg'],
      ['png', 'harbor-database-schema-c0ffee1.png'],
    ]);
    expect(exports[0].data).toBe(toPlantUml(erdModel()).text);
    expect(exports[1].data).toMatch(/^<\?xml[\s\S]*<svg[\s\S]*<\/svg>\s*$/);
    expect(exports[2].data).toBe(PNG);
    expect(rasterised).toHaveLength(1);
    expect(rasterised[0].svg).toBe(exports[1].data);
    const width = Number(/width="([\d.]+)"/.exec(exports[1].data)[1]);
    expect(rasterised[0].w).toBe(Math.max(1, Math.round(width * 2)));
    w.unmount();
  });

  it('says nothing was saved when the dialog is cancelled, and shows a failure', async () => {
    let next = { ok: false, canceled: true };
    bridge([erdModel()], { result: () => next });
    const w = await mountView();
    await openMenu(w);
    await item(w, 'mmd').trigger('click');
    await settle();
    expect(useInsightStore().state.toast ?? '').not.toMatch(/Saved/);
    next = { ok: false, canceled: false, error: 'EACCES' };
    await openMenu(w);
    await item(w, 'mmd').trigger('click');
    await settle();
    expect(useInsightStore().state.toast).toMatch(/Export failed.*EACCES/);
    w.unmount();
  });

  it('makes no network request while building and exporting (criterion 5)', async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('network')));
    window.fetch = fetchSpy;
    globalThis.fetch = fetchSpy;
    const xhr = vi.spyOn(window.XMLHttpRequest.prototype, 'open');
    bridge([erdModel()]);
    const w = await mountView();
    for (const id of ['mmd', 'puml', 'svg', 'png', 'copy']) {
      await openMenu(w);
      await item(w, id).trigger('click');
      await settle();
    }
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(xhr).not.toHaveBeenCalled();
    w.unmount();
  });
});

describe('PlantUML and the git graph (criterion 4)', () => {
  it('disables PlantUML with the reason', async () => {
    const { exports } = bridge([gitGraphModel()]);
    const w = await mountView();
    await w.findAll('[data-test="dg-card"]').find((c) => c.text().includes('Git graph')).trigger('click');
    await settle();
    await openMenu(w);
    const puml = item(w, 'puml');
    expect(puml.attributes('aria-disabled')).toBe('true');
    expect(puml.get('[data-test="dg-export-reason"]').text()).toMatch(/PlantUML/);
    expect(item(w, 'mmd').attributes('aria-disabled')).toBe('false');
    await puml.trigger('click');
    await settle();
    expect(exports).toEqual([]);
    expect(useInsightStore().state.toast).toMatch(/PlantUML/);
    w.unmount();
  });
});

describe('Copy Mermaid and the shortcuts (criterion 3)', () => {
  it('Copy Mermaid puts the source on the clipboard', async () => {
    const { copies } = bridge([erdModel()]);
    const w = await mountView();
    await openMenu(w);
    await item(w, 'copy').trigger('click');
    await settle();
    expect(copies).toEqual([toMermaid(erdModel()).text]);
    expect(useInsightStore().state.toast).toBe('Mermaid source copied to clipboard');
    w.unmount();
  });

  it('Ctrl+Shift+M, Ctrl+Shift+S, Ctrl+Shift+P export and Ctrl+C copies', async () => {
    const { exports, copies } = bridge([erdModel()]);
    const w = await mountView();
    key('M', { shiftKey: true });
    await settle();
    key('S', { shiftKey: true });
    await settle();
    key('P', { shiftKey: true, ctrlKey: false, metaKey: true });
    await settle();
    key('c');
    await settle();
    expect(exports.map((e) => e.format)).toEqual(['mmd', 'svg', 'png']);
    expect(copies).toEqual([toMermaid(erdModel()).text]);
    w.unmount();
  });

  it('Ctrl+C leaves a text selection or a focused field alone', async () => {
    const { copies } = bridge([erdModel()]);
    const w = await mountView();
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
    await settle();
    vi.spyOn(window, 'getSelection').mockReturnValue({ toString: () => 'selected text', isCollapsed: false });
    key('c');
    await settle();
    expect(copies).toEqual([]);
    w.unmount();
  });

  it('shortcuts stop working once the screen is gone', async () => {
    const { exports } = bridge([erdModel()]);
    const w = await mountView();
    w.unmount();
    key('M', { shiftKey: true });
    await settle();
    expect(exports).toEqual([]);
  });
});

describe('hostile names (criterion 7)', () => {
  it('exports escaped content in every format', async () => {
    const { exports, copies } = bridge([hostileErdModel()]);
    const w = await mountView();
    for (const id of ['mmd', 'puml', 'svg', 'png', 'copy']) {
      await openMenu(w);
      await item(w, id).trigger('click');
      await settle();
    }
    const by = Object.fromEntries(exports.map((e) => [e.format, e]));
    expect(by.mmd.data).toBe(golden('hostile-erd.mmd'));
    expect(by.puml.data).toBe(golden('hostile-erd.puml'));
    expect(copies[0]).toBe(by.mmd.data);
    expect(by.svg.data).not.toMatch(/<script|<img|<[^>]*\sonerror=/i);
    expect(by.svg.data).toContain('&lt;script&gt;');
    expect(rasterised[0].svg).toBe(by.svg.data);
    for (const e of exports) expect(e.fileName).toMatch(/^harbor-[a-z0-9-]+-c0ffee1\.(mmd|puml|svg|png)$/);
    w.unmount();
  });
});
