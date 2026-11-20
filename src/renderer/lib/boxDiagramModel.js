// Box renderer view model (CDIAG-009, epic 17 FR-113, NFR-032). Turns a box
// diagram (ERD, class, infrastructure; src/shared/diagrams/diagramModel.js)
// and its elkjs layout (src/renderer/lib/diagramLayoutCore.js) into what
// DiagramsView draws as SVG: boxes 230px wide with a 30px header and 24px
// rows (design handoff §12), PK rows amber, FK rows blue, UML visibility
// markers, and orthogonal connectors with relation markers. Module API rows
// (STAPI-006) show the symbol kind as the key (fn, cls, val, ...), the
// signature in the type column and the full signature with the consuming
// modules on hover; consumer rows show 'uses'.
//
// Repo-derived text (names, types, labels) is passed through as plain strings
// and only ever rendered by Vue text interpolation and attribute binding,
// which escape it; nothing here builds markup. Pure module, no I/O.
import { visibilityMarker } from '../../shared/diagrams/diagramText.js';

export const BOX_WIDTH = 230;
export const HEADER_HEIGHT = 30;
export const ROW_HEIGHT = 24;

/** Characters that fit in a row's name and type columns, and in the header (monospace). */
export const NAME_CHARS = 20;
export const TYPE_CHARS = 14;
export const HEADER_CHARS = 24;

export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 2;

/** A box's height: the header plus one row per row. */
export const boxHeight = (box) => HEADER_HEIGHT + (Array.isArray(box?.rows) ? box.rows.length : 0) * ROW_HEIGHT;

/** The y of a row's centre, relative to the top of its box. */
export const rowCentre = (index) => HEADER_HEIGHT + index * ROW_HEIGHT + ROW_HEIGHT / 2;

const PK_FG = 'var(--om-warning)';
const FK_FG = 'var(--om-blue)';
const MUTED_FG = 'var(--om-text-muted)';
const PK_FILL = 'color-mix(in srgb, var(--om-warning) 9%, transparent)';
const FK_FILL = 'color-mix(in srgb, var(--om-blue) 9%, transparent)';

const ROW_KIND_LABEL = Object.freeze({
  image: 'img',
  port: 'port',
  env: 'env',
  container: 'ctr',
  key: 'key',
  // module API symbols and consumer rows (STAPI-006)
  function: 'fn',
  class: 'cls',
  interface: 'ifc',
  struct: 'st',
  enum: 'enum',
  type: 'type',
  variable: 'val',
  module: 'mod',
  uses: 'use',
});
const MEMBER_KINDS = new Set(['field', 'property', 'method']);

/** Text in one line, at most `max` characters (an ellipsis when clipped). */
export function clip(text, max) {
  if (text === null || text === undefined) return '';
  const s = String(text).replace(/[\r\n\p{Zl}\p{Zp}]+/gu, ' ');
  return s.length > max ? `${s.slice(0, Math.max(0, max - 1))}…` : s;
}

/**
 * The key column of a row: PK / FK / UQ for columns (PK amber, FK blue), the
 * visibility marker (+ - # ~) for members, the row kind for infrastructure.
 * @returns {{text: string, tone: 'pk'|'fk'|'visibility'|'muted', fg: string, fill: string}}
 */
export function rowKey(row) {
  const flags = new Set(Array.isArray(row?.flags) ? row.flags : []);
  if (row?.kind === 'column') {
    if (flags.has('pk')) return { text: 'PK', tone: 'pk', fg: PK_FG, fill: PK_FILL };
    if (flags.has('fk')) return { text: 'FK', tone: 'fk', fg: FK_FG, fill: FK_FILL };
    return { text: flags.has('unique') ? 'UQ' : '', tone: 'muted', fg: MUTED_FG, fill: 'transparent' };
  }
  if (MEMBER_KINDS.has(row?.kind)) {
    const v = visibilityMarker(row.visibility);
    return { text: v, tone: v ? 'visibility' : 'muted', fg: MUTED_FG, fill: 'transparent' };
  }
  return { text: ROW_KIND_LABEL[row?.kind] ?? '', tone: 'muted', fg: MUTED_FG, fill: 'transparent' };
}

/** Line style and end markers per relation kind (marker ids are defined by DiagramsView). */
const CONNECTORS = Object.freeze({
  foreign_key: { dash: '', markerStart: 'dg-m-many', markerEnd: 'dg-m-one' },
  extends: { dash: '', markerStart: null, markerEnd: 'dg-m-triangle' },
  implements: { dash: '5 4', markerStart: null, markerEnd: 'dg-m-triangle' },
  association: { dash: '', markerStart: null, markerEnd: 'dg-m-arrow' },
  depends_on: { dash: '', markerStart: null, markerEnd: 'dg-m-arrow-solid' },
  selector: { dash: '', markerStart: null, markerEnd: 'dg-m-arrow' },
  backend: { dash: '', markerStart: null, markerEnd: 'dg-m-arrow' },
  volume: { dash: '3 3', markerStart: null, markerEnd: 'dg-m-arrow' },
  network: { dash: '3 3', markerStart: null, markerEnd: 'dg-m-arrow' },
  config: { dash: '3 3', markerStart: null, markerEnd: 'dg-m-arrow' },
});
const DEFAULT_CONNECTOR = Object.freeze({ dash: '', markerStart: null, markerEnd: 'dg-m-arrow' });

/** @returns {{dash: string, markerStart: string|null, markerEnd: string}} */
export const connectorStyle = (kind) => CONNECTORS[kind] ?? DEFAULT_CONNECTOR;

const num = (v) => String(Math.round(Number(v) * 10) / 10);

/** An SVG path through orthogonal points: M x y, then H / V per segment (L for any diagonal). */
export function orthogonalPath(points) {
  if (!Array.isArray(points) || points.length < 2) return '';
  let d = `M${num(points[0].x)} ${num(points[0].y)}`;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    if (a.x === b.x && a.y === b.y) continue;
    if (a.y === b.y) d += `H${num(b.x)}`;
    else if (a.x === b.x) d += `V${num(b.y)}`;
    else d += `L${num(b.x)} ${num(b.y)}`;
  }
  return d;
}

/**
 * A row's hover text: 'name : type'; for a module API symbol (STAPI-006) its
 * full signature and the modules that use it.
 */
export function rowTitle(r) {
  if (typeof r?.signature === 'string') {
    const users = Array.isArray(r.consumers) && r.consumers.length > 0 ? r.consumers.join(', ') : 'nothing outside the module';
    return `${r.signature}\nUsed by: ${users}`;
  }
  return [r?.label, r?.type].filter((x) => x !== null && x !== undefined && x !== '').join(' : ');
}

const stereotypeText = (box) => (box?.stereotype ? `«${clip(box.stereotype, 14)}»` : '');

/**
 * Boxes, rows and connectors to draw.
 * @param {object} model  a box diagram model
 * @param {{width: number, height: number, boxes: Record<string, {x,y,width,height}>, edges: Record<string, {points}>}} layout
 */
export function buildBoxView(model, layout) {
  const frames = layout?.boxes ?? {};
  const routes = layout?.edges ?? {};
  const boxes = [];
  for (const b of Array.isArray(model?.boxes) ? model.boxes : []) {
    const f = frames[b.id];
    if (!f) continue;
    const boxSource = b.source ?? null;
    const rows = (Array.isArray(b.rows) ? b.rows : []).map((r, i) => {
      const k = rowKey(r);
      return {
        id: r.id,
        index: i,
        y: f.y + HEADER_HEIGHT + i * ROW_HEIGHT,
        label: clip(r.label, NAME_CHARS),
        type: clip(r.type, TYPE_CHARS),
        title: rowTitle(r),
        key: k.text,
        keyFg: k.fg,
        tone: k.tone,
        rowFill: k.fill,
        source: r.source ?? boxSource,
      };
    });
    boxes.push({
      id: b.id,
      label: clip(b.label, HEADER_CHARS - (b.stereotype ? 6 : 0)),
      title: String(b.label ?? ''),
      stereotype: stereotypeText(b),
      kind: b.kind,
      x: f.x,
      y: f.y,
      w: BOX_WIDTH,
      h: boxHeight(b),
      source: boxSource,
      rows,
    });
  }
  const connectors = [];
  for (const e of Array.isArray(model?.edges) ? model.edges : []) {
    const r = routes[e.id];
    const d = orthogonalPath(r?.points);
    if (!d) continue;
    const s = connectorStyle(e.kind);
    connectors.push({ id: e.id, kind: e.kind, d, dash: s.dash, markerStart: s.markerStart, markerEnd: s.markerEnd, title: [e.kind, e.label].filter(Boolean).join(': ') });
  }
  return { width: layout?.width ?? 0, height: layout?.height ?? 0, boxes, connectors };
}

/**
 * The transform that fits a drawing into a viewport: zoom never above 1, the
 * drawing centred.
 * @returns {{zoom: number, x: number, y: number}}
 */
export function fitView(size, viewport, pad = 24) {
  const w = Math.max(1, size?.width ?? 0);
  const h = Math.max(1, size?.height ?? 0);
  const vw = Math.max(1, viewport?.width ?? 1);
  const vh = Math.max(1, viewport?.height ?? 1);
  const z = Math.min((vw - 2 * pad) / w, (vh - 2 * pad) / h);
  const zoom = Math.min(1, Math.max(ZOOM_MIN, +z.toFixed(3)));
  return { zoom, x: Math.max(0, Math.round((vw - w * zoom) / 2)), y: Math.max(0, Math.round((vh - h * zoom) / 2)) };
}

/**
 * The canvas footer: the model's completeness notes ('3 statements not
 * parsed', '4 type references unresolved', 'showing 40 of 112'), or a
 * "Complete" line when there are none.
 */
export function completenessNotes(model) {
  const notes = (Array.isArray(model?.completeness?.notes) ? model.completeness.notes : [])
    .map((n) => (n && n.label !== null && n.label !== undefined ? String(n.label) : ''))
    .filter((s) => s !== '');
  if (notes.length > 0) return notes;
  const c = model?.completeness ?? {};
  const isBox = model?.kind === 'box';
  const elements = isBox ? (model.boxes?.length ?? 0) : model?.kind === 'git' ? (model.commits?.length ?? 0) : (model?.nodes?.length ?? 0);
  const shown = c.shown ?? elements;
  const what = isBox ? 'box' : model?.kind === 'git' ? 'commit' : 'node';
  const edges = c.edgesShown ?? model?.edges?.length ?? 0;
  const plural = (n, w) => `${n} ${n === 1 ? w : w === 'box' ? 'boxes' : `${w}s`}`;
  return [`Complete · ${plural(shown, what)}, ${plural(edges, 'connector')}`];
}
