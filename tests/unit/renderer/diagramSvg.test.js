// @vitest-environment happy-dom
// CDIAG-011 (epic 17 FR-117, NFR-032): the standalone SVG the .svg export
// writes and the .png export rasterises at 2x in the renderer. Built from the
// same view models the canvas draws; every repo-derived string is escaped, and
// the file references nothing outside itself, so building and exporting make
// no network requests.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ELK from 'elkjs/lib/elk.bundled.js';
import { layoutDiagramWith } from '../../../src/renderer/lib/diagramLayoutCore.js';
import { diagramSvg, escapeXml, resolvePaint, svgToPng, pngSize, setPngRasteriser } from '../../../src/renderer/lib/diagramSvg.js';
import { diagramSource } from '../../../src/shared/diagrams/diagramSource.js';
import { MODELS, HOSTILE, HOSTILE_MODELS } from '../../fixtures/diagrams/models.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const GOLDEN = path.join(ROOT, 'tests/fixtures/diagrams/golden');
const elk = new ELK();
const golden = (name) => fs.readFileSync(path.join(GOLDEN, name), 'utf8').replace(/\r\n/g, '\n');

const ALLOWED = new Set(['svg', 'defs', 'marker', 'path', 'circle', 'rect', 'line', 'text', 'tspan', 'g', 'title', 'style']);

async function build(model) {
  const layout = model.kind === 'git' ? null : await layoutDiagramWith(elk, model);
  return diagramSvg(model, { layout });
}

function parse(svg) {
  const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
  return doc;
}

/** Every element is a plain drawing element, no on* handlers, no links, no external url(). */
function assertInert(svg) {
  // Escaped text holds no '<', so these are exactly the real tags; hostile
  // strings such as "onerror=" or "http://" may survive only as text.
  const tags = (svg.match(/<[^>]*>/g) ?? []).join('\n');
  expect(svg).not.toMatch(/<script/i);
  expect(svg).not.toMatch(/<foreignObject/i);
  expect(svg).not.toMatch(/<img/i);
  expect(tags).not.toMatch(/\son\w+\s*=/i);
  expect(tags).not.toMatch(/href\s*=/i);
  expect(tags).not.toMatch(/@import/i);
  expect(svg).not.toMatch(/var\(--/);
  // the only url() references are local markers; the only http is the SVG namespace
  for (const m of tags.matchAll(/url\(([^)]*)\)/g)) expect(m[1]).toMatch(/^#[\w-]+$/);
  expect(tags.replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/https?:|data:|file:|blob:|javascript:/i);
  // eslint-disable-next-line no-control-regex
  expect(svg).not.toMatch(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
  const doc = parse(svg);
  const all = [doc.documentElement, ...doc.documentElement.querySelectorAll('*')];
  for (const el of all) {
    expect(ALLOWED.has(el.localName ?? el.tagName.toLowerCase()), el.tagName).toBe(true);
    for (const a of el.attributes) expect(a.name.toLowerCase().startsWith('on'), a.name).toBe(false);
  }
}

afterEach(() => setPngRasteriser(null));

describe('escapeXml', () => {
  it('escapes markup and drops characters XML cannot hold', () => {
    expect(escapeXml('<a href="x">&\'</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;');
    expect(escapeXml('a\u0000b\u0007c')).toBe('abc');
    expect(escapeXml(null)).toBe('');
  });
});

describe('resolvePaint', () => {
  it('replaces CSS variables with theme colours', () => {
    const read = (n) => ({ '--om-mint': '#6dd4a0', '--om-card': '#21262d' })[n] ?? '';
    expect(resolvePaint('var(--om-mint)', read)).toBe('#6dd4a0');
    expect(resolvePaint('var(--om-unknown-xyz)', read)).toMatch(/^#[0-9a-f]{6}$|^rgba?\(/);
    expect(resolvePaint('color-mix(in srgb, var(--om-mint) 14%, var(--om-card))', read)).toMatch(/^#[0-9a-f]{6}$|^rgba?\(/);
    expect(resolvePaint('transparent', read)).toBe('transparent');
  });
});

describe('diagramSvg (criteria 1, 5)', () => {
  it('builds a standalone, inert SVG for every computed type', async () => {
    for (const [type, make] of Object.entries(MODELS)) {
      const m = make();
      const out = await build(m);
      expect(out.width, type).toBeGreaterThan(0);
      expect(out.height, type).toBeGreaterThan(0);
      expect(out.svg.startsWith('<?xml'), type).toBe(true);
      expect(out.svg).toContain(`width="${out.width}"`);
      expect(out.svg).toContain(`viewBox="0 0 ${out.width} ${out.height}"`);
      assertInert(out.svg);
    }
  });

  it('draws the labels of boxes, rows, nodes and commits', async () => {
    const erd = await build(MODELS.erd());
    const doc = parse(erd.svg);
    const texts = [...doc.querySelectorAll('text')].map((t) => t.textContent);
    for (const b of MODELS.erd().boxes) expect(texts.some((t) => t.includes(b.label.slice(0, 10)))).toBe(true);
    const git = await build(MODELS.git_graph());
    expect(parse(git.svg).querySelectorAll('circle').length).toBeGreaterThanOrEqual(MODELS.git_graph().commits.length);
  });

  it('is deterministic for the same model', async () => {
    const a = await build(MODELS.module_graph());
    const b = await build(MODELS.module_graph());
    expect(a.svg).toBe(b.svg);
  });

  it('returns null without a layout for a box or graph diagram', () => {
    expect(diagramSvg(MODELS.erd(), { layout: null })).toBeNull();
  });
});

describe('PNG at 2x, rasterised in the renderer (criterion 5)', () => {
  it('doubles the drawing size', () => {
    expect(pngSize(300, 200)).toEqual({ width: 600, height: 400 });
    expect(pngSize(301.4, 0)).toEqual({ width: 603, height: 1 });
  });

  it('rasterises the SVG at 2x and returns PNG bytes', async () => {
    const seen = [];
    setPngRasteriser(async (svg, w, h) => { seen.push({ svg, w, h }); return new Uint8Array([137, 80, 78, 71]); });
    const out = await build(MODELS.erd());
    const bytes = await svgToPng(out.svg, out.width, out.height);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(seen).toEqual([{ svg: out.svg, w: out.width * 2, h: out.height * 2 }]);
  });
});

describe('hostile names in every export format (criterion 7)', () => {
  it('escapes every hostile string in .mmd, .puml, .svg and .png', async () => {
    const rasterised = [];
    setPngRasteriser(async (svg) => { rasterised.push(svg); return new Uint8Array([1]); });
    for (const [type, make] of Object.entries(HOSTILE_MODELS)) {
      const m = make();
      const mmd = diagramSource(m, 'mermaid');
      expect(mmd.text, type).toBe(golden(`hostile-${type}.mmd`));
      const puml = diagramSource(m, 'plantuml');
      if (type === 'git_graph') expect(puml.supported).toBe(false);
      else expect(puml.text, type).toBe(golden(`hostile-${type}.puml`));
      const out = await build(m);
      assertInert(out.svg);
      // the hostile text survives as text, not markup
      const texts = [...parse(out.svg).querySelectorAll('text, title')].map((t) => t.textContent).join('\n');
      expect(texts, type).toContain('<script>');
      await svgToPng(out.svg, out.width, out.height);
    }
    expect(rasterised).toHaveLength(Object.keys(HOSTILE_MODELS).length);
    for (const svg of rasterised) assertInert(svg);
    expect(HOSTILE.length).toBeGreaterThan(5);
  });
});
