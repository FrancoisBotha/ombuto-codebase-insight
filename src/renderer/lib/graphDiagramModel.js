// Graph renderer view model (CDIAG-010, epic 17 FR-114, NFR-032). Turns a graph
// diagram (module graph, import neighbourhood, co-change, package tree;
// src/shared/diagrams/diagramModel.js) and its elkjs layout
// (src/renderer/lib/diagramLayoutCore.js, run in the layout web worker) into
// the nodes and edges DiagramsView draws as SVG:
//   module graph          modules and edges in a cycle in red, a CYCLE badge
//   import neighbourhood  the focus file in mint, 1-hop and 2-hop neighbours
//                         toned apart; edges are 'imports' (from the focus
//                         side outward) or 'importer' (into it)
//   co-change             undirected edges, width by confidence, the score as
//                         the label and NO IMPORT dashed and tagged
//   package tree          direct packages solid, transitive dashed, a DEV badge
// nodeTarget(node) says what clicking a node opens: a module, a file or a
// package (null for a group).
//
// Repo-derived text is passed through as plain single-line strings and only
// ever rendered by Vue text interpolation and attribute binding. Pure, no I/O.
import { clip, orthogonalPath } from './boxDiagramModel.js';

/** Characters of a node label that fit (monospace, the widest elkjs node). */
export const NODE_LABEL_CHARS = 34;

const STROKE = Object.freeze({
  default: 'var(--om-border-hover)',
  cycle: 'var(--om-danger)',
  focus: 'var(--om-mint)',
  hop1: 'var(--om-blue)',
  hop2: 'var(--om-gray-500)',
  lockfile: 'var(--om-teal)',
  group: 'var(--om-gray-500)',
  dev: 'var(--om-tone-yellow-fg)',
});
const FILL = Object.freeze({
  default: 'var(--om-card)',
  cycle: 'color-mix(in srgb, var(--om-danger) 12%, var(--om-card))',
  focus: 'color-mix(in srgb, var(--om-mint) 14%, var(--om-card))',
  hop1: 'var(--om-card)',
  hop2: 'var(--om-inset)',
  lockfile: 'var(--om-card-raised)',
  group: 'var(--om-inset)',
  dev: 'var(--om-card)',
});

const EDGE_STROKE = 'var(--om-gray-500)';
const EDGE_CYCLE = 'var(--om-danger)';
const EDGE_COCHANGE = 'var(--om-teal)';
const EDGE_NO_IMPORT = 'var(--om-tone-yellow-fg)';

/** Co-change edge width for a confidence in 0..1 (clamped): 1px to 6px. */
export function cochangeWidth(weight) {
  const w = Number(weight);
  const c = Number.isFinite(w) ? Math.min(1, Math.max(0, w)) : 0;
  return Math.round((1 + 5 * c) * 10) / 10;
}

const oneLine = (v, max) => clip(v, max);
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function nodeStyle(type, n) {
  const a = n?.attrs ?? {};
  const badges = [];
  let tone = 'default';
  let sub = '';
  let dash = '';
  const facts = [];
  if (type === 'module_graph') {
    if (a.inCycle) {
      tone = 'cycle';
      badges.push({ text: 'CYCLE', tone: 'red' });
      facts.push('in an import cycle');
    }
    if (Number.isFinite(a.loc)) facts.push(`${a.loc} LOC`);
    if (Number.isFinite(a.fileCount)) facts.push(s(a.fileCount, 'file'));
  } else if (type === 'import_neighbourhood') {
    const hop = Number(a.hop);
    tone = a.isFocus || hop === 0 ? 'focus' : hop >= 2 ? 'hop2' : 'hop1';
    facts.push(tone === 'focus' ? 'the file' : s(hop, 'hop') + ' away');
  } else if (type === 'cochange') {
    tone = a.isFocus ? 'focus' : 'default';
    if (a.isFocus) facts.push('in scope');
  } else if (type === 'package_tree') {
    if (n.kind === 'lockfile') tone = 'lockfile';
    else if (n.kind === 'group') tone = 'group';
    else {
      sub = oneLine(a.version, 16);
      if (a.isDev) {
        tone = 'dev';
        badges.push({ text: 'DEV', tone: 'yellow' });
      }
      if (a.isDirect) facts.push('direct dependency');
      else {
        dash = '4 3';
        facts.push('transitive dependency');
      }
      if (a.isDev) facts.push('dev only');
      if (Number(a.advisoryCount) > 0) facts.push(s(Number(a.advisoryCount), 'advisory', 'advisories'));
    }
  }
  return { tone, badges, sub, dash, facts };
}

function edgeStyle(type, e, focusIds) {
  const a = e?.attrs ?? {};
  const base = { stroke: EDGE_STROKE, width: 1.3, dash: '', markerEnd: 'dg-g-arrow', label: '', tag: '', inCycle: false, noImport: false, direction: null };
  if (type === 'module_graph') {
    const inCycle = a.inCycle === true;
    return { ...base, inCycle, stroke: inCycle ? EDGE_CYCLE : EDGE_STROKE, markerEnd: inCycle ? 'dg-g-arrow-cycle' : 'dg-g-arrow', width: inCycle ? 1.8 : 1.3 };
  }
  if (type === 'import_neighbourhood') {
    return { ...base, direction: focusIds.has(e.to) ? 'importer' : 'imports' };
  }
  if (type === 'cochange') {
    const noImport = a.noImport === true;
    const w = Number(e.weight);
    return {
      ...base,
      stroke: noImport ? EDGE_NO_IMPORT : EDGE_COCHANGE,
      width: cochangeWidth(w),
      dash: noImport ? '5 4' : '',
      markerEnd: null,
      label: Number.isFinite(w) ? w.toFixed(2) : '',
      tag: noImport ? 'NO IMPORT' : '',
      noImport,
    };
  }
  if (type === 'package_tree') {
    return { ...base, dash: e.kind === 'transitive' ? '4 3' : '' };
  }
  return base;
}

/** The middle of a polyline (by length), for an edge label. */
function midpoint(points) {
  if (!Array.isArray(points) || points.length === 0) return { x: NaN, y: NaN };
  if (points.length === 1) return { x: points[0].x, y: points[0].y };
  const seg = [];
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    const l = Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
    seg.push(l);
    total += l;
  }
  let half = total / 2;
  for (let i = 0; i < seg.length; i += 1) {
    if (half <= seg[i] || i === seg.length - 1) {
      const t = seg[i] === 0 ? 0 : half / seg[i];
      const a = points[i];
      const b = points[i + 1];
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    half -= seg[i];
  }
  return { x: points[0].x, y: points[0].y };
}

/** Characters of an AI edge label that fit. */
const EDGE_LABEL_CHARS = 40;

/** Tooltip facts of an AI-assisted node: its description and members (plain text). */
function aiNodeFacts(n, facts) {
  const a = n?.attrs ?? {};
  if (typeof a.description === 'string' && a.description.trim() !== '') facts.push(oneLine(a.description, 400));
  if (Array.isArray(a.members) && a.members.length > 0) facts.push(oneLine(a.members.map(String).join(', '), 400));
}

const TARGET_KINDS = new Set(['module', 'file', 'package']);

/**
 * What clicking a node opens: { kind: 'module'|'file'|'package', path, ... },
 * or null when the node opens nothing (a group, no ref).
 */
export function nodeTarget(node) {
  const ref = node?.ref;
  if (!ref || !TARGET_KINDS.has(ref.kind) || typeof ref.path !== 'string' || ref.path === '') return null;
  return { ...ref };
}

/**
 * Nodes and edges to draw.
 * @param {object} model  a graph diagram model
 * @param {{width: number, height: number, nodes: Record<string, {x,y,width,height}>, edges: Record<string, {points}>}} layout
 */
export function buildGraphView(model, layout) {
  const frames = layout?.nodes ?? {};
  const routes = layout?.edges ?? {};
  const type = model?.type ?? null;
  const modelNodes = Array.isArray(model?.nodes) ? model.nodes : [];
  const ai = Boolean(model?.aiAssisted);
  const focusIds = new Set(modelNodes.filter((n) => n?.attrs?.isFocus || n?.attrs?.hop === 0).map((n) => n.id));
  const nodes = [];
  for (const n of modelNodes) {
    const f = frames[n.id];
    if (!f) continue;
    const st = nodeStyle(type, n);
    // AI-assisted diagrams (AIDIAG-006): the model-written description and members go in the tooltip, as plain text.
    if (ai) aiNodeFacts(n, st.facts);
    const target = nodeTarget(n);
    const label = String(n.label ?? n.id);
    nodes.push({
      id: n.id,
      kind: n.kind,
      label: oneLine(label, NODE_LABEL_CHARS),
      sub: st.sub,
      title: [oneLine(label, 400), ...st.facts].join(' · '),
      x: f.x,
      y: f.y,
      w: f.width,
      h: f.height,
      tone: st.tone,
      stroke: STROKE[st.tone] ?? STROKE.default,
      fill: FILL[st.tone] ?? FILL.default,
      dash: st.dash,
      badges: st.badges,
      isDirect: type === 'package_tree' && n.kind === 'package' ? n.attrs?.isDirect === true : null,
      clickable: target !== null,
    });
  }
  const edges = [];
  for (const e of Array.isArray(model?.edges) ? model.edges : []) {
    const r = routes[e.id];
    const d = orthogonalPath(r?.points);
    if (!d) continue;
    const st = edgeStyle(type, e, focusIds);
    // AI-assisted diagrams (AIDIAG-006): the model-written edge label, one clipped line of plain text.
    if (ai && !st.label && e.label) st.label = oneLine(String(e.label), EDGE_LABEL_CHARS);
    const mid = midpoint(r.points);
    const facts = [e.kind];
    if (type === 'cochange') {
      const a = e.attrs ?? {};
      if (Number.isFinite(Number(a.coCommits))) facts.push(`${s(Number(a.coCommits), 'commit')} together`);
      if (st.label) facts.push(`confidence ${st.label}`);
      if (st.noImport) facts.push('no import between them');
    } else if (Number.isFinite(Number(e.weight)) && e.weight !== null) {
      facts.push(s(Number(e.weight), 'import'));
    }
    if (st.inCycle) facts.push('in a cycle');
    edges.push({ id: e.id, kind: e.kind, d, ...st, lx: mid.x, ly: mid.y, title: facts.join(' · ') });
  }
  return { width: layout?.width ?? 0, height: layout?.height ?? 0, nodes, edges };
}
