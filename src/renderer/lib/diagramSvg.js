// Standalone SVG and 2x PNG for the diagram exports (CDIAG-011, epic 17
// FR-117, NFR-032). diagramSvg draws the same view models the canvas draws
// (boxDiagramModel, graphDiagramModel (with the state machine start dot and
// rounded states, STAPI-004), gitDiagramModel, and sequenceDiagramModel for
// request flows, CALLG-006) as one self-contained
// SVG document: theme colours are resolved from the CSS variables to plain
// colours, the drawing is not zoomed or panned, and it references nothing
// outside itself (no fonts, images, links or stylesheets), so opening,
// rasterising and exporting it makes no network request.
//
// Every repo-derived string goes through escapeXml, which escapes markup and
// drops characters XML can't hold, so no name can inject an element,
// attribute or script (NFR-032).
//
// svgToPng rasterises that SVG at PNG_SCALE in the renderer: a data: URL
// image drawn on a canvas (the page CSP allows data: images; no blob: or
// network URL is used). Tests swap the rasteriser with setPngRasteriser.
import { buildBoxView, HEADER_HEIGHT, ROW_HEIGHT, clip } from './boxDiagramModel.js';
import { buildGraphView } from './graphDiagramModel.js';
import { buildGitView, GIT_ROW_HEIGHT } from './gitDiagramModel.js';
import { buildSequenceView } from './sequenceDiagramModel.js';
import { PNG_SCALE } from '../../shared/diagrams/diagramExport.js';
import { aiAssistedInfo, aiMarkerText } from '../../shared/diagrams/aiMarker.js';

const PAD = 20;

/** Height of the AI-assisted footer band added under AI-assisted drawings (AIDIAG-008). */
export const AI_FOOTER_HEIGHT = 28;
const AI_FOOTER_FONT_SIZE = 10;
/** Rough monospace advance at AI_FOOTER_FONT_SIZE, so the picture is wide enough for the note. */
const AI_FOOTER_CHAR_WIDTH = 6.2;
const FALLBACK_PAINT = '#888888';
const FALLBACK_MONO = "'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace";

/** Dark theme values (src/renderer/assets/ds/colors.css), used when a variable can't be read. */
const FALLBACK_VARS = Object.freeze({
  '--om-warning': '#e5a830',
  '--om-blue': '#5b9bd5',
  '--om-text-muted': '#8b929a',
  '--om-border-hover': '#5b9bd5',
  '--om-danger': '#e06060',
  '--om-mint': '#6dd4a0',
  '--om-gray-500': '#444c56',
  '--om-gray-300': '#6b778c',
  '--om-teal': '#2dd4bf',
  '--om-tone-yellow-fg': '#e5c46a',
  '--om-tone-orange-fg': '#e8955a',
  // Method pill tones (route surface, STAPI-008; colors.css dark values).
  '--om-tone-blue-bg': '#1e2a3a',
  '--om-tone-blue-fg': '#7eb8e5',
  '--om-tone-green-bg': '#1a3a24',
  '--om-tone-green-fg': '#6ae08a',
  '--om-tone-orange-bg': '#3a2e1e',
  '--om-tone-yellow-bg': '#3a3520',
  '--om-tone-red-bg': '#3a2020',
  '--om-tone-red-fg': '#f0a0a0',
  '--om-tone-neutral-bg': '#373d45',
  '--om-tone-neutral-fg': '#b0b8c4',
  '--om-card': '#21262d',
  '--om-inset': '#1a1e24',
  '--om-card-raised': '#282d35',
  '--om-border': '#373d45',
  '--om-text-strong': '#e0e4e8',
  '--om-text-value': '#c8cdd3',
  '--om-white-04': 'rgba(255,255,255,.04)',
  '--om-surface': '#1e2228',
  '--om-text': '#d4d8dd',
  '--font-mono': FALLBACK_MONO,
});

// eslint-disable-next-line no-control-regex
const NOT_XML = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Text safe inside an XML element or a double-quoted attribute. */
export function escapeXml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(NOT_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** Reads a CSS variable from the document root, or '' outside a browser. */
export function documentVar(name) {
  try {
    if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return '';
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  } catch {
    return '';
  }
}

function parseColor(c) {
  const s = String(c ?? '').trim().toLowerCase();
  if (s === 'transparent') return [0, 0, 0, 0];
  let m = /^#([0-9a-f]{3})$/.exec(s);
  if (m) return [...m[1]].map((h) => parseInt(h + h, 16)).concat(1);
  m = /^#([0-9a-f]{6})$/.exec(s);
  if (m) return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)).concat(1);
  m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s);
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  return null;
}

const hex2 = (n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0');
function formatColor([r, g, b, a]) {
  if (a >= 1) return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
  return `rgba(${Math.round(r)},${Math.round(g)},${Math.round(b)},${Math.round(a * 1000) / 1000})`;
}

/** CSS color-mix(in srgb, A p%, B) with premultiplied alpha. */
function mixColors(a, p, b) {
  const t = Math.min(1, Math.max(0, p / 100));
  const alpha = a[3] * t + b[3] * (1 - t);
  if (alpha === 0) return [0, 0, 0, 0];
  const ch = (i) => (a[i] * a[3] * t + b[i] * b[3] * (1 - t)) / alpha;
  return [ch(0), ch(1), ch(2), alpha];
}

/** `value` with every var(--x) replaced from `readVar`, else the dark-theme default, else `fallback`. */
function resolveVars(value, readVar, fallback) {
  let s = String(value);
  for (let i = 0; i < 6 && s.includes('var('); i += 1) {
    s = s.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g, (_m, name, fb) => readVar(name) || FALLBACK_VARS[name] || (fb ?? '').trim() || fallback);
  }
  return s.trim();
}

/**
 * A paint value with its CSS variables resolved: var(--x) from `readVar`,
 * else the dark-theme default; color-mix(in srgb, …) computed to a plain
 * colour. Anything it can't resolve becomes a neutral grey.
 */
export function resolvePaint(value, readVar = documentVar) {
  if (value === null || value === undefined || value === '') return 'none';
  const s = resolveVars(value, readVar, FALLBACK_PAINT);
  if (s === 'none' || s === 'transparent') return s;
  const mix = /^color-mix\(\s*in\s+srgb\s*,\s*(.+?)\s+([\d.]+)%\s*,\s*(.+?)\s*\)$/i.exec(s);
  if (mix) {
    const a = parseColor(mix[1]);
    const b = parseColor(mix[3]);
    return a && b ? formatColor(mixColors(a, Number(mix[2]), b)) : (a ? formatColor(a) : FALLBACK_PAINT);
  }
  const c = parseColor(s);
  if (c) return formatColor(c);
  return /^[a-z]+$/i.test(s) ? s : FALLBACK_PAINT;
}

const n = (v) => {
  const x = Number(v);
  return Number.isFinite(x) ? String(Math.round(x * 10) / 10) : '0';
};

/** Attributes from an object; null / '' values are left out, every value escaped. */
function attrs(o) {
  let out = '';
  for (const [k, v] of Object.entries(o)) {
    if (v === null || v === undefined || v === '') continue;
    out += ` ${k}="${typeof v === 'number' ? n(v) : escapeXml(v)}"`;
  }
  return out;
}
const el = (name, a, body = null) => (body === null ? `<${name}${attrs(a)}/>` : `<${name}${attrs(a)}>${body}</${name}>`);
const title = (t) => (t ? `<title>${escapeXml(t)}</title>` : '');

function markerDefs(paint) {
  const g300 = paint('var(--om-gray-300)');
  const g500 = paint('var(--om-gray-500)');
  const card = paint('var(--om-card)');
  const danger = paint('var(--om-danger)');
  // The same markers DiagramsView defines for the canvas: id, viewBox size, refX / refY, drawn size, orient.
  const m = (id, box, [rx, ry], size, body, orient = true) =>
    `<marker id="${id}" viewBox="0 0 ${box} ${box}" refX="${rx}" refY="${ry}" markerWidth="${size}" markerHeight="${size}" markerUnits="userSpaceOnUse"${orient ? ' orient="auto-start-reverse"' : ''}>${body}</marker>`;
  return [
    '<defs>',
    m('dg-m-arrow', 10, [9, 5], 9, el('path', { d: 'M1 1L9 5L1 9', fill: 'none', stroke: g300, 'stroke-width': 1.3 })),
    m('dg-m-arrow-solid', 10, [9, 5], 9, el('path', { d: 'M1 1L9 5L1 9z', fill: g300 })),
    m('dg-m-triangle', 12, [11, 6], 12, el('path', { d: 'M1 1L11 6L1 11z', fill: card, stroke: g300, 'stroke-width': 1.3 })),
    m('dg-m-one', 10, [5, 5], 8, el('circle', { cx: 5, cy: 5, r: 3.5, fill: g300 }), false),
    m('dg-m-many', 10, [5, 5], 8, el('circle', { cx: 5, cy: 5, r: 3.5, fill: card, stroke: g300, 'stroke-width': 1.3 }), false),
    m('dg-g-arrow', 10, [9, 5], 8, el('path', { d: 'M1 1L9 5L1 9z', fill: g500 })),
    m('dg-g-arrow-cycle', 10, [9, 5], 8, el('path', { d: 'M1 1L9 5L1 9z', fill: danger })),
    '</defs>',
  ].join('');
}

const marker = (id) => (id ? `url(#${String(id).replace(/[^\w-]/g, '')})` : null);

function boxBody(view, paint, font) {
  const out = [];
  const g300 = paint('var(--om-gray-300)');
  for (const c of view.connectors) {
    out.push(el('path', { d: c.d, fill: 'none', stroke: g300, 'stroke-width': 1.3, 'stroke-dasharray': c.dash || null, 'marker-start': marker(c.markerStart), 'marker-end': marker(c.markerEnd) }, title(c.title)));
  }
  const card = paint('var(--om-card)');
  const raised = paint('var(--om-card-raised)');
  const border = paint('var(--om-border)');
  const strong = paint('var(--om-text-strong)');
  const muted = paint('var(--om-text-muted)');
  const value = paint('var(--om-text-value)');
  const rule = paint('var(--om-white-04)');
  for (const b of view.boxes) {
    const parts = [title(b.title)];
    parts.push(el('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 6, fill: card, stroke: border }));
    parts.push(el('rect', { x: b.x, y: b.y, width: b.w, height: HEADER_HEIGHT, rx: 6, fill: raised }));
    parts.push(el('rect', { x: b.x, y: b.y + HEADER_HEIGHT / 2, width: b.w, height: HEADER_HEIGHT / 2, fill: raised }));
    parts.push(el('line', { x1: b.x, x2: b.x + b.w, y1: b.y + HEADER_HEIGHT, y2: b.y + HEADER_HEIGHT, stroke: border }));
    parts.push(el('text', { x: b.x + 10, y: b.y + 19, 'font-family': font, 'font-size': 12, 'font-weight': 600, fill: strong }, escapeXml(b.label)));
    if (b.stereotype) parts.push(el('text', { x: b.x + b.w - 10, y: b.y + 19, 'text-anchor': 'end', 'font-family': font, 'font-size': 10, fill: muted }, escapeXml(b.stereotype)));
    for (const r of b.rows) {
      const row = [title(r.title)];
      const fill = paint(r.rowFill);
      if (fill !== 'transparent' && fill !== 'none') row.push(el('rect', { x: b.x + 1, y: r.y, width: b.w - 2, height: ROW_HEIGHT, fill }));
      if (r.index > 0) row.push(el('line', { x1: b.x, x2: b.x + b.w, y1: r.y, y2: r.y, stroke: rule }));
      if (r.key) row.push(el('text', { x: b.x + 8, y: r.y + 16, 'font-family': font, 'font-size': 9, 'font-weight': 700, fill: paint(r.keyFg) }, escapeXml(r.key)));
      row.push(el('text', { x: b.x + 32, y: r.y + 16, 'font-family': font, 'font-size': 11, fill: value }, escapeXml(r.label)));
      if (r.type) row.push(el('text', { x: b.x + b.w - 10, y: r.y + 16, 'text-anchor': 'end', 'font-family': font, 'font-size': 11, fill: muted }, escapeXml(r.type)));
      parts.push(`<g>${row.join('')}</g>`);
    }
    out.push(`<g>${parts.join('')}</g>`);
  }
  return out.join('');
}

/**
 * A route surface node's content (STAPI-008), as on the canvas: the method
 * pill in its Epic 19 colours, the path, then the documentation tag and the
 * handler and module (or the spec file). The "flow" action is canvas-only.
 */
function routeNodeParts(nd, paint, font) {
  const p = nd.pill;
  const muted = paint('var(--om-text-muted)');
  const line2 = [];
  if (nd.tag) line2.push(el('tspan', { 'font-weight': 700, fill: paint(nd.tag.fg) }, `${escapeXml(nd.tag.text)} `));
  if (nd.sub) line2.push(el('tspan', {}, escapeXml(nd.sub)));
  return [
    el('rect', { x: nd.x + 8, y: nd.y + 5, width: p.w, height: 13, rx: 6.5, fill: paint(p.bg) }),
    el('text', { x: nd.x + 8 + p.w / 2, y: nd.y + 15, 'text-anchor': 'middle', 'font-family': font, 'font-size': 8, 'font-weight': 700, fill: paint(p.fg) }, escapeXml(p.text)),
    el('text', { x: nd.x + 14 + p.w, y: nd.y + 15, 'font-family': font, 'font-size': 11, fill: paint('var(--om-text-strong)') }, escapeXml(nd.label)),
    el('text', { x: nd.x + 8, y: nd.y + 29, 'font-family': font, 'font-size': 9, fill: muted }, line2.join('')),
  ];
}

function graphBody(view, paint, font) {
  const out = [];
  const inset = paint('var(--om-inset)');
  const muted = paint('var(--om-text-muted)');
  const strong = paint('var(--om-text-strong)');
  const yellow = paint('var(--om-tone-yellow-fg)');
  const danger = paint('var(--om-danger)');
  for (const e of view.edges) {
    const parts = [title(e.title)];
    parts.push(el('path', { d: e.d, fill: 'none', stroke: paint(e.stroke), 'stroke-width': e.width, 'stroke-dasharray': e.dash || null, 'marker-end': marker(e.markerEnd) }));
    if (e.label || e.tag) {
      parts.push(el('text', {
        x: e.lx, y: e.ly - 4, 'text-anchor': 'middle', 'font-family': font, 'font-size': 9, 'font-weight': e.tag ? 700 : 400,
        fill: e.tag ? yellow : muted, stroke: inset, 'stroke-width': 3, 'paint-order': 'stroke',
      }, escapeXml(e.tag ? `${e.tag} · ${e.label}` : e.label)));
    }
    out.push(`<g>${parts.join('')}</g>`);
  }
  for (const nd of view.nodes) {
    const parts = [title(nd.title)];
    // A state machine's start dot (STAPI-004).
    if (nd.shape === 'dot') {
      parts.push(el('circle', { cx: nd.x + nd.w / 2, cy: nd.y + nd.h / 2, r: Math.min(nd.w, nd.h) / 2, fill: paint(nd.fill) }));
      out.push(`<g>${parts.join('')}</g>`);
      continue;
    }
    parts.push(el('rect', { x: nd.x, y: nd.y, width: nd.w, height: nd.h, rx: nd.rx ?? 6, fill: paint(nd.fill), stroke: paint(nd.stroke), 'stroke-width': nd.tone === 'default' ? 1 : 1.6, 'stroke-dasharray': nd.dash || null }));
    if (nd.pill) {
      parts.push(...routeNodeParts(nd, paint, font));
      out.push(`<g>${parts.join('')}</g>`);
      continue;
    }
    const twoLines = nd.sub || nd.badges.length;
    parts.push(el('text', { x: nd.x + nd.w / 2, y: nd.y + (twoLines ? 15 : 22), 'text-anchor': 'middle', 'font-family': font, 'font-size': 11, fill: strong }, escapeXml(nd.label)));
    if (twoLines) {
      const spans = nd.badges.map((b) => el('tspan', { 'font-weight': 700, fill: b.tone === 'red' ? danger : yellow }, `${escapeXml(b.text)} `));
      if (nd.sub) spans.push(el('tspan', {}, escapeXml(nd.sub)));
      parts.push(el('text', { x: nd.x + nd.w / 2, y: nd.y + 29, 'text-anchor': 'middle', 'font-family': font, 'font-size': 9, fill: muted }, spans.join('')));
    }
    out.push(`<g>${parts.join('')}</g>`);
  }
  return out.join('');
}

/**
 * A sequence diagram (CALLG-006, handoff §12): participant boxes, dashed
 * lifelines, condition frames, solid numbered calls with a filled arrow,
 * dashed returns with an open arrow, and self-calls looping back.
 */
function sequenceDrawing(view, paint, font) {
  const out = [];
  const card = paint('var(--om-card-raised)');
  const border = paint('var(--om-border)');
  const strong = paint('var(--om-text-strong)');
  const muted = paint('var(--om-text-muted)');
  const value = paint('var(--om-text-value)');
  const line = paint('var(--om-gray-300)');
  const life = paint('var(--om-gray-500)');
  const inset = paint('var(--om-inset)');
  const blue = paint('var(--om-blue)');
  const yellow = paint('var(--om-tone-yellow-fg)');
  for (const l of view.lifelines) {
    out.push(el('line', { 'data-seq': 'lifeline', x1: l.x, x2: l.x, y1: l.y1, y2: l.y2, stroke: life, 'stroke-width': 1, 'stroke-dasharray': l.dash }));
  }
  for (const b of view.blocks) {
    const tag = `${b.kind} ${b.label}`.trim();
    out.push(`<g data-seq="block" data-kind="${escapeXml(b.kind)}">${title(b.title)}${[
      el('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 4, fill: 'none', stroke: yellow, 'stroke-width': 1, 'stroke-dasharray': '3 3' }),
      el('text', { x: b.x + 6, y: b.y + 12, 'font-family': font, 'font-size': 9, 'font-weight': 700, fill: yellow }, escapeXml(tag)),
    ].join('')}</g>`);
  }
  for (const p of view.participants) {
    out.push(`<g data-seq="participant" data-kind="${escapeXml(p.kind)}">${title(p.title)}${[
      el('rect', { x: p.x, y: p.y, width: p.w, height: p.h, rx: 6, fill: card, stroke: border, 'stroke-dasharray': p.kind === 'external' ? '4 3' : null }),
      el('text', { x: p.cx, y: p.y + p.h / 2 + 4, 'text-anchor': 'middle', 'font-family': font, 'font-size': 11, 'font-weight': 600, fill: p.kind === 'external' ? muted : strong }, escapeXml(p.label)),
    ].join('')}</g>`);
  }
  for (const m of view.messages) {
    const isReturn = m.kind === 'return';
    const spans = [];
    if (m.number !== null) spans.push(el('tspan', { 'font-weight': 700, fill: blue }, `${m.number}.`), ' ');
    spans.push(el('tspan', {}, escapeXml(m.label)));
    out.push(`<g data-seq="message" data-kind="${isReturn ? 'return' : 'call'}" data-self="${m.self ? 'true' : 'false'}">${title(m.title)}${[
      el('path', { d: m.d, fill: 'none', stroke: line, 'stroke-width': 1.3, 'stroke-dasharray': m.dash || null, 'marker-end': marker(isReturn ? 'dg-m-arrow' : 'dg-m-arrow-solid') }),
      el('text', {
        x: m.lx, y: m.ly, 'text-anchor': m.anchor, 'font-family': font, 'font-size': 11, fill: isReturn ? muted : value,
        stroke: inset, 'stroke-width': 3, 'paint-order': 'stroke',
      }, spans.join('')),
    ].join('')}</g>`);
  }
  return { width: view.width, height: view.height, body: out.join('') };
}

const GIT_SUBJECT_CHARS = 64;
const GIT_SUBJECT_WIDTH = 470;
const GIT_AUTHOR_WIDTH = 150;
const GIT_SHA_WIDTH = 70;

function gitDrawing(view, paint, font) {
  const textX = view.width + 20;
  const width = textX + GIT_SUBJECT_WIDTH + GIT_AUTHOR_WIDTH + GIT_SHA_WIDTH;
  const height = Math.max(view.height, view.rows.length * GIT_ROW_HEIGHT);
  const out = [];
  const rule = paint('var(--om-white-04)');
  for (const r of view.rows) {
    if (r.y > 0) out.push(el('line', { x1: 0, x2: width, y1: r.y, y2: r.y, stroke: rule }));
  }
  for (const l of view.lines) out.push(el('line', { x1: l.x1, y1: l.y1, x2: l.x2, y2: l.y2, stroke: paint(l.c), 'stroke-width': 1.8 }));
  for (const c of view.curves) out.push(el('path', { d: c.d, fill: 'none', stroke: paint(c.c), 'stroke-width': 1.8 }));
  for (const c of view.circles) {
    if (c.ring) continue;
    out.push(el('circle', { cx: c.cx, cy: c.cy, r: c.r, fill: paint(c.fill), stroke: paint(c.stroke), 'stroke-width': c.sw }));
  }
  const strong = paint('var(--om-text-strong)');
  const muted = paint('var(--om-text-muted)');
  const value = paint('var(--om-text-value)');
  const mint = paint('var(--om-mint)');
  const blue = paint('var(--om-blue)');
  for (const r of view.rows) {
    const y = r.y + GIT_ROW_HEIGHT / 2 + 4;
    const spans = r.refs.map((ref) => el('tspan', { fill: mint }, `${escapeXml(`(${ref})`)} `));
    if (r.isMerge) spans.push(el('tspan', { fill: muted, 'font-size': 9, 'font-weight': 600 }, 'MERGE '));
    spans.push(el('tspan', { fill: r.isMerge ? muted : strong }, escapeXml(clip(r.subject, GIT_SUBJECT_CHARS))));
    out.push(`<g>${title(`${r.subject} · ${r.short}`)}${el('text', { x: textX, y, 'font-family': font, 'font-size': 11 }, spans.join(''))}`
      + `${el('text', { x: textX + GIT_SUBJECT_WIDTH, y, 'font-family': font, 'font-size': 10, fill: value }, escapeXml(clip(r.author, 20)))}`
      + `${el('text', { x: width, y, 'text-anchor': 'end', 'font-family': font, 'font-size': 10, fill: blue }, escapeXml(r.short))}</g>`);
  }
  return { width, height, body: out.join('') };
}

/**
 * The diagram as a standalone SVG document.
 *
 * @param {object} model  a computed diagram model
 * @param {{layout?: object|null, readVar?: (name: string) => string}} [opts]
 *   layout: the elkjs layout for box and graph diagrams (the git graph needs none)
 * @returns {{svg: string, width: number, height: number}|null}  null when there is nothing to draw yet
 */
export function diagramSvg(model, { layout = null, readVar = documentVar } = {}) {
  if (!model || model.available === false) return null;
  const paint = (v) => resolvePaint(v, readVar);
  const font = resolveVars('var(--font-mono)', readVar, FALLBACK_MONO).replace(/var\([^)]*\)/g, '') || FALLBACK_MONO;
  let drawing;
  if (model.kind === 'git') {
    drawing = gitDrawing(buildGitView(model, null), paint, font);
  } else if (model.kind === 'sequence') {
    const view = buildSequenceView(model);
    if (view.participants.length === 0) return null;
    drawing = sequenceDrawing(view, paint, font);
  } else if (model.kind === 'box' || model.kind === 'graph') {
    if (!layout) return null;
    const view = model.kind === 'box' ? buildBoxView(model, layout) : buildGraphView(model, layout);
    drawing = { width: view.width, height: view.height, body: model.kind === 'box' ? boxBody(view, paint, font) : graphBody(view, paint, font) };
  } else {
    return null;
  }
  const note = aiMarkerText(aiAssistedInfo(model));
  const drawingHeight = Math.max(1, Math.ceil(drawing.height + 2 * PAD));
  let width = Math.max(1, Math.ceil(drawing.width + 2 * PAD));
  let height = drawingHeight;
  if (note) {
    width = Math.max(width, Math.ceil([...note].length * AI_FOOTER_CHAR_WIDTH + 2 * PAD));
    height += AI_FOOTER_HEIGHT;
  }
  const svg = [
    '<?xml version="1.0" encoding="UTF-8"?>\n',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    title(model.title),
    markerDefs(paint),
    el('rect', { x: 0, y: 0, width, height, fill: paint('var(--om-inset)') }),
    `<g transform="translate(${PAD} ${PAD})">${drawing.body}</g>`,
    note ? aiFooter(note, { width, y: drawingHeight }, paint, font) : '',
    '</svg>\n',
  ].join('');
  return { svg, width, height };
}

/**
 * The AI-assisted footer note (AIDIAG-008, NFR-036): a rule and one line of
 * escaped plain text under the drawing, in the AI colour.
 */
function aiFooter(note, { width, y }, paint, font) {
  return `<g data-ai-footer="true">${[
    el('line', { x1: 0, x2: width, y1: y, y2: y, stroke: paint('var(--om-border)') }),
    el('text', { x: PAD, y: y + AI_FOOTER_HEIGHT / 2 + 4, 'font-family': font, 'font-size': AI_FOOTER_FONT_SIZE, fill: paint('var(--ai, #a5b4fc)') }, escapeXml(note)),
  ].join('')}</g>`;
}

/** The PNG size for a drawing at `scale` (2x by default), at least 1px each way. */
export function pngSize(width, height, scale = PNG_SCALE) {
  return { width: Math.max(1, Math.round(Number(width) * scale) || 0), height: Math.max(1, Math.round(Number(height) * scale) || 0) };
}

/** Draws the SVG on a canvas through a data: URL image and encodes it as PNG. */
async function canvasRasterise(svg, width, height) {
  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error('Could not draw the diagram'));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  });
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw the diagram');
  ctx.drawImage(img, 0, 0, width, height);
  const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode the PNG'))), 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

let rasteriser = null;

/** Tests: replace the canvas rasteriser with fn(svg, width, height) → Promise<Uint8Array>; null restores it. */
export function setPngRasteriser(fn) {
  rasteriser = typeof fn === 'function' ? fn : null;
}

/** The SVG rasterised at `scale` (2x) as PNG bytes, in the renderer. */
export async function svgToPng(svg, width, height, scale = PNG_SCALE) {
  const size = pngSize(width, height, scale);
  return (rasteriser ?? canvasRasterise)(svg, size.width, size.height);
}
