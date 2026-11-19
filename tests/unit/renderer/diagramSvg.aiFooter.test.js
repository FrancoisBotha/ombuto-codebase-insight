// @vitest-environment happy-dom
// AIDIAG-008 (epic 18, NFR-036): SVG and PNG exports of AI-assisted diagrams
// carry a footer note naming AI-assisted, provider, model and commit. The PNG
// is rasterised from the same SVG, so it carries the same note. Computed
// diagrams draw exactly as before. Hostile labels and marker fields are
// escaped and stay plain text.
import { describe, it, expect, afterEach } from 'vitest';
import ELK from 'elkjs/lib/elk.bundled.js';
import { layoutDiagramWith } from '../../../src/renderer/lib/diagramLayoutCore.js';
import { diagramSvg, svgToPng, setPngRasteriser, AI_FOOTER_HEIGHT } from '../../../src/renderer/lib/diagramSvg.js';
import { aiAssistedInfo, aiMarkerText } from '../../../src/shared/diagrams/aiMarker.js';
import { MODELS, HOSTILE, HOSTILE_MODELS } from '../../fixtures/diagrams/models.js';

const elk = new ELK();
const AI = { provider: 'Ollama', model: 'llama3.2-3b', commit: 'c0ffee1234567890' };
const ai = (model, marker = AI) => ({ ...model, aiAssisted: marker });

async function build(model) {
  const layout = model.kind === 'git' ? null : await layoutDiagramWith(elk, model);
  return diagramSvg(model, { layout });
}

const parse = (svg) => new DOMParser().parseFromString(svg, 'image/svg+xml');
const footerOf = (svg) => [...parse(svg).querySelectorAll('[data-ai-footer] text')];

const ALLOWED = new Set(['svg', 'defs', 'marker', 'path', 'circle', 'rect', 'line', 'text', 'tspan', 'g', 'title']);
function assertInert(svg) {
  const tags = (svg.match(/<[^>]*>/g) ?? []).join('\n');
  expect(svg).not.toMatch(/<script|<foreignObject|<img/i);
  expect(tags).not.toMatch(/\son\w+\s*=/i);
  expect(tags).not.toMatch(/href\s*=/i);
  // eslint-disable-next-line no-control-regex
  expect(svg).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
  const doc = parse(svg);
  for (const el of [doc.documentElement, ...doc.documentElement.querySelectorAll('*')]) {
    expect(ALLOWED.has(el.localName ?? el.tagName.toLowerCase()), el.tagName).toBe(true);
    for (const a of el.attributes) expect(a.name.toLowerCase().startsWith('on'), a.name).toBe(false);
  }
}

afterEach(() => setPngRasteriser(null));

describe('SVG footer note (criterion 2)', () => {
  it.each(Object.keys(MODELS))('%s: carries AI-assisted, provider, model and commit', async (type) => {
    const m = ai(MODELS[type]());
    const plain = await build(MODELS[type]());
    const pic = await build(m);
    const texts = footerOf(pic.svg);
    expect(texts).toHaveLength(1);
    expect(texts[0].textContent).toBe(aiMarkerText(aiAssistedInfo(m)));
    expect(texts[0].textContent).toContain('AI-assisted');
    expect(texts[0].textContent).toContain('Provider: Ollama');
    expect(texts[0].textContent).toContain('Model: llama3.2-3b');
    expect(texts[0].textContent).toContain('Commit: c0ffee1234567890');
    expect(pic.height).toBe(plain.height + AI_FOOTER_HEIGHT);
    expect(pic.width).toBeGreaterThanOrEqual(plain.width);
    // the footer sits below the drawing, inside the picture
    const y = Number(texts[0].getAttribute('y'));
    expect(y).toBeGreaterThan(plain.height);
    expect(y).toBeLessThan(pic.height);
    assertInert(pic.svg);
  });

  it('PNG exports are rasterised from the SVG with the footer', async () => {
    const seen = [];
    setPngRasteriser(async (svg, w, h) => { seen.push({ svg, w, h }); return new Uint8Array([1]); });
    const pic = await build(ai(MODELS.module_graph()));
    await svgToPng(pic.svg, pic.width, pic.height);
    expect(seen).toHaveLength(1);
    expect(footerOf(seen[0].svg)[0].textContent).toContain('AI-assisted diagram · Provider: Ollama · Model: llama3.2-3b · Commit: c0ffee1234567890');
    expect(seen[0].h).toBe(pic.height * 2);
  });
});

describe('computed diagrams draw as before (criterion 3)', () => {
  it.each(Object.keys(MODELS))('%s: no footer, same SVG as a model without a marker', async (type) => {
    const m = MODELS[type]();
    const pic = await build(m);
    expect(pic.svg).not.toContain('AI-assisted');
    expect(pic.svg).not.toContain('data-ai-footer');
    expect((await build({ ...m, aiAssisted: null })).svg).toBe(pic.svg);
  });
});

describe('hostile labels and marker fields (criterion 5)', () => {
  it.each(Object.keys(HOSTILE_MODELS))('%s: escaped in the SVG and the footer', async (type) => {
    for (let i = 0; i < HOSTILE.length; i += 1) {
      const marker = { provider: HOSTILE[i], model: HOSTILE[(i + 1) % HOSTILE.length], commit: HOSTILE[(i + 2) % HOSTILE.length] };
      const m = ai(HOSTILE_MODELS[type](), marker);
      const pic = await build(m);
      assertInert(pic.svg);
      const texts = footerOf(pic.svg);
      expect(texts).toHaveLength(1);
      // exactly one line of plain text: the cleaned marker, nothing parsed out of it
      expect(texts[0].children).toHaveLength(0);
      expect(texts[0].textContent).toBe(aiMarkerText(aiAssistedInfo(m)));
      expect(texts[0].textContent).not.toMatch(/[\r\n]/);
    }
  });
});
