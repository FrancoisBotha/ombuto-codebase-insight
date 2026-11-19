// AI-assisted diagrams in the Diagrams gallery (AIDIAG-006, epic 18 FR-121,
// FR-122, FR-124..FR-127, NFR-036). Pure view model, no I/O:
//   - the "+ Generate diagram" AI options (sequence, domain map, question)
//     from diagrams:list aiGroups, disabled with the reason when unavailable,
//     and the request each sends to diagrams:generateAi;
//   - the gallery's AI-assisted cards (the repo domain map and the AI
//     diagrams generated this session);
//   - the indigo notice strip ("Structure traced from code; labels and
//     grouping written by <model>. …", the dropped count, "out of date");
//   - generation progress: the graph's node events as Ask-style thinking steps;
//   - the stored result as an Epic 17 graph model (aiResultToModel) for the
//     graph renderer, the generators and the exports, marked `aiAssisted`;
//   - the Annotate side panel's caption and notes, and Ask-style citation chips.
//
// The model only interprets the skeleton: every element and edge drawn comes
// from the skeleton, under its own id. Model-written labels and descriptions
// stay plain strings; the views render them with Vue text interpolation and
// the generators escape them (NFR-032, NFR-036). Nothing here builds HTML.
import { aiProviderLabel } from './explainModel.js';
import { answerSource, citationChip, askErrorKind, guardBlockCopy } from './askModel.js';

/** The AI types "+ Generate diagram" offers (C4 lives on Architecture; Annotate on each computed diagram). */
export const AI_GENERATE_KINDS = Object.freeze(['sequence', 'domain', 'question']);

export const AI_KIND_LABELS = Object.freeze({
  sequence: 'Sequence diagram',
  c4: 'C4 · Containers',
  domain: 'Domain map',
  annotation: 'Annotation',
  question: 'Diagram from a question',
});

/** Gallery thumbnail per AI type (Material Design Icons). */
const AI_THUMBS = Object.freeze({
  sequence: 'mdi-swap-horizontal',
  c4: 'mdi-cube-outline',
  domain: 'mdi-shape-outline',
  annotation: 'mdi-comment-text-outline',
  question: 'mdi-chat-question-outline',
});

/** What the input of each generate option asks for. */
const NEEDS = Object.freeze({ sequence: 'target', domain: 'folder', question: 'question' });
const HINTS = Object.freeze({
  sequence: 'POST /orders or src/billing/invoice.js#createInvoice',
  domain: 'src (empty for the whole repository)',
  question: 'Show how an order becomes an invoice',
});

const NO_AI_REASON = 'AI diagrams are not available: no analysed repository is open.';

const aiGroupsOf = (list) => (Array.isArray(list?.aiGroups) ? list.aiGroups : []);
const str = (v) => (v === null || v === undefined ? '' : String(v));

/** One AI type's availability from diagrams:list: { kind, label, available, reason }. */
export function aiTypeStatus(list, kind) {
  const g = aiGroupsOf(list).find((x) => x?.kind === kind);
  const label = AI_KIND_LABELS[kind] ?? str(kind);
  if (!g) return { kind, label, available: false, reason: NO_AI_REASON };
  const available = g.available === true;
  return { kind, label, available, reason: available ? null : str(g.reason) || 'Not available yet' };
}

/**
 * The AI options of "+ Generate diagram", in AI_GENERATE_KINDS order.
 * @returns {Array<{kind: string, value: string, label: string, available: boolean, reason: string|null, needs: string, hint: string}>}
 */
export function aiGenerateOptions(list) {
  return AI_GENERATE_KINDS.map((kind) => ({ ...aiTypeStatus(list, kind), value: `ai:${kind}`, needs: NEEDS[kind], hint: HINTS[kind] }));
}

function normaliseFolder(path) {
  let p = str(path).trim().replace(/\\/g, '/');
  while (p.startsWith('./')) p = p.slice(2);
  return p.replace(/^\/+/, '').replace(/\/+$/, '');
}

/** 'POST /orders' → 'route:POST /orders'; 'src/a.js#run' → 'function:src/a.js#run'; a prefixed ref as is. */
function sequenceScopeRef(target) {
  const t = str(target).trim();
  if (t === '') return null;
  if (/^(route|function):/.test(t)) return t;
  if (/^[A-Za-z]+\s+\S/.test(t)) {
    const [method, ...rest] = t.split(/\s+/);
    return `route:${method.toUpperCase()} ${rest.join(' ')}`;
  }
  if (/^[^#]+#.+$/.test(t)) return `function:${t.replace(/\\/g, '/')}`;
  return null;
}

/**
 * The diagrams:generateAi request for the dialog's AI choice.
 * @param {{kind: string, target?: string, question?: string}} choice
 * @returns {{ok: boolean, kind: string, scopeRef: string, question: string|null, error: string|null}}
 */
export function aiGenerateRequest({ kind, target = '', question = '' } = {}) {
  const fail = (error) => ({ ok: false, kind, scopeRef: '', question: null, error });
  if (kind === 'sequence') {
    const ref = sequenceScopeRef(target);
    if (!ref) return fail('Enter a route (POST /orders) or a function (src/file.js#name)');
    return { ok: true, kind, scopeRef: ref, question: null, error: null };
  }
  if (kind === 'question') {
    const q = str(question).trim();
    if (q === '') return fail('Enter a question');
    return { ok: true, kind, scopeRef: '', question: q, error: null };
  }
  if (kind === 'domain') return { ok: true, kind, scopeRef: normaliseFolder(target), question: null, error: null };
  return fail('Pick a diagram type');
}

/** The gallery key of an AI diagram. */
export const aiCardKey = (kind, scopeRef = '', question = null) => `ai:${kind}|${str(scopeRef)}|${str(question)}`;

/** Whether a gallery key names an AI diagram. */
export const isAiKey = (key) => typeof key === 'string' && key.startsWith('ai:');

function aiCard(req, selectedKey) {
  const kind = req.kind;
  const key = aiCardKey(kind, req.scopeRef, req.question);
  const label = AI_KIND_LABELS[kind] ?? str(kind);
  let title = label;
  let source = req.scopeRef || 'Whole repository';
  if (kind === 'question') {
    title = str(req.question);
    source = 'Question';
  } else if (kind === 'sequence') {
    title = str(req.scopeRef).replace(/^(route|function):/, '');
    source = str(req.scopeRef).startsWith('route:') ? 'Route' : 'Function';
  } else if (kind === 'domain' && req.scopeRef) {
    title = `Domains in ${req.scopeRef}`;
  }
  return {
    key,
    ai: true,
    aiKind: kind,
    type: null,
    scope: null,
    scopeRef: str(req.scopeRef),
    question: kind === 'question' ? str(req.question) : null,
    title,
    typeLabel: label,
    source,
    counts: '',
    computed: 'AI-assisted',
    icon: 'mdi-creation',
    thumb: AI_THUMBS[kind] ?? 'mdi-creation',
    selected: key === selectedKey,
  };
}

/**
 * The gallery's AI-assisted group: the repo domain map (when it can be
 * generated) and the AI diagrams generated this session (`recent`). Null when
 * diagrams:list has no AI types (main without the AI services).
 * @param {object|null} list  diagrams:list
 * @param {Array<{kind: string, scopeRef: string, question?: string|null}>} recent
 * @param {string|null} selectedKey
 */
export function aiGalleryGroup(list, recent, selectedKey) {
  if (aiGroupsOf(list).length === 0) return null;
  const reqs = [];
  if (aiTypeStatus(list, 'domain').available) reqs.push({ kind: 'domain', scopeRef: '', question: null });
  for (const r of Array.isArray(recent) ? recent : []) {
    if (!r || !AI_KIND_LABELS[r.kind] || r.kind === 'annotation') continue;
    reqs.push({ kind: r.kind, scopeRef: str(r.scopeRef), question: r.kind === 'question' ? str(r.question) : null });
  }
  const seen = new Set();
  const cards = [];
  for (const r of reqs) {
    const c = aiCard(r, selectedKey);
    if (seen.has(c.key)) continue;
    seen.add(c.key);
    cards.push(c);
  }
  const options = aiGenerateOptions(list);
  const anyAvailable = options.some((o) => o.available);
  let note = null;
  if (cards.length === 0) note = anyAvailable ? 'Generate one with + Generate diagram.' : (options.find((o) => o.kind === 'domain')?.reason ?? NO_AI_REASON);
  return { type: 'ai', ai: true, label: 'AI-assisted', available: anyAvailable, reason: anyAvailable ? null : note, note, cards };
}

// --- notice strip --------------------------------------------------------------------

/** The provider and model names of a result: { provider: 'Ollama', model: 'llama3.2' }. */
export function aiSource(result) {
  const s = answerSource({ provider: result?.provider ?? null, model: result?.model ?? null }, null);
  return { provider: s.provider || aiProviderLabel(result?.provider), model: s.model || 'the AI model' };
}

/**
 * The indigo notice strip of an AI result.
 * @returns {{text: string, provider: string, model: string, dropped: string|null, outOfDate: boolean}}
 */
export function aiNotice(result) {
  const { provider, model } = aiSource(result);
  const n = Number(result?.dropped);
  const dropped = Number.isFinite(n) && n > 0 ? `${n} ${n === 1 ? 'item' : 'items'} dropped by validation` : null;
  return {
    text: `Structure traced from code; labels and grouping written by ${model}. Check against source before sharing.`,
    provider,
    model,
    dropped,
    outOfDate: result?.outOfDate === true,
  };
}

// --- progress ------------------------------------------------------------------------

/** Thinking-step labels for the diagram graph's node steps (src/main/ai/diagramNodes/context.js). */
export const AI_STEP_LABELS = Object.freeze({
  building_skeleton: 'Building the skeleton from the code',
  retrieving: 'Retrieving the code snippets',
  checking: 'Checking with the outbound guard',
  loading: 'Loading model',
  generating: 'Generating labels and grouping',
  validating: 'Validating against the skeleton',
  storing: 'Saving the diagram',
  retrying: 'The JSON was invalid — asking again',
});

export const aiStepLabel = (step) => AI_STEP_LABELS[step] ?? str(step);

/** A new run for a request, before main has answered with its request id. */
export function startAiRun({ kind, scopeRef = '', question = null } = {}) {
  return { requestId: null, kind, scopeRef: str(scopeRef), question: question ?? null, key: aiRunKey({ kind, scopeRef, question }), status: 'starting', steps: [], error: null, reason: null };
}

/** The key a run's result is stored under: the AI card key, or for an annotation the computed diagram's key. */
export const aiRunKey = ({ kind, scopeRef = '', question = null }) => aiCardKey(kind, scopeRef, kind === 'question' ? question : null);

const finishSteps = (steps) => steps.map((s) => ({ ...s, state: 'done' }));

/** The run after one DIAGRAMS_AI_EVENT (pure: returns a new run). */
export function applyAiEvent(run, event) {
  if (!run || !event) return run;
  const base = { ...run, requestId: run.requestId ?? event.requestId ?? null };
  switch (event.type) {
    case 'node': {
      const steps = base.steps.map((s) => ({ ...s, state: 'done' }));
      const last = base.steps[base.steps.length - 1];
      if (last && last.step === event.step && last.state === 'active') return { ...base, status: 'running', steps: base.steps };
      steps.push({ key: steps.length, step: event.step, label: aiStepLabel(event.step), state: 'active' });
      return { ...base, status: 'running', steps };
    }
    case 'retry': {
      const steps = finishSteps(base.steps);
      steps.push({ key: steps.length, step: 'retrying', label: aiStepLabel('retrying'), state: 'active' });
      return { ...base, status: 'running', steps };
    }
    case 'token':
      return base.status === 'starting' ? { ...base, status: 'running' } : base;
    case 'done':
      return { ...base, status: 'done', steps: finishSteps(base.steps), result: event.result ?? null };
    case 'cancelled':
      return { ...base, status: 'cancelled' };
    case 'error':
      return { ...base, status: 'error', error: { code: event.error?.code ?? 'diagram_failed', message: str(event.error?.message) || 'The diagram could not be generated.' } };
    case 'unavailable':
      return { ...base, status: 'unavailable', reason: str(event.reason) || 'This diagram is not available for this target.' };
    default:
      return base;
  }
}

/** A failed run as the screen shows it; a guard block reads as in Ask. */
export function aiErrorView(error) {
  const kind = askErrorKind(error) === 'blocked' ? 'blocked' : 'generic';
  const message = str(error?.message) || 'The diagram could not be generated.';
  if (kind === 'blocked') {
    const copy = guardBlockCopy(error?.code);
    return { kind, title: copy.title, message, hint: copy.hint };
  }
  return { kind, title: 'The diagram couldn’t be generated.', message, hint: '' };
}

// --- result → Epic 17 graph model ------------------------------------------------------

const elementsById = (skeleton) => new Map((Array.isArray(skeleton?.elements) ? skeleton.elements : []).filter((e) => e && typeof e.id === 'string').map((e) => [e.id, e]));
const edgesById = (skeleton) => new Map((Array.isArray(skeleton?.edges) ? skeleton.edges : []).filter((e) => e && typeof e.id === 'string').map((e) => [e.id, e]));
const fileRef = (el) => (el && typeof el.path === 'string' && el.path !== '' ? { kind: 'file', path: el.path } : null);
const sourceOf = (el) => (el && typeof el.path === 'string' && el.path !== '' ? { path: el.path, line: Number.isInteger(el.startLine) ? el.startLine : null } : null);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';

function node(id, label, kind, { ref = null, source = null, description = null, size = 1, members = null } = {}) {
  const attrs = {};
  if (nonEmpty(description)) attrs.description = description;
  if (Array.isArray(members)) attrs.members = members;
  return { id, label: str(label), kind, source, ref, size, attrs };
}
const edge = (id, from, to, kind, label = '', weight = null, source = null) => ({ id, from, to, kind, label: str(label), fromRow: null, toRow: null, weight, source, attrs: {} });

function domainGraph(result, els, eds) {
  const domains = Array.isArray(result?.diagram?.domains) ? result.diagram.domains : [];
  const nodes = [];
  const domainOf = new Map();
  for (const d of domains) {
    if (!d || !nonEmpty(d.id)) continue;
    const id = `domain:${d.id}`;
    const members = (Array.isArray(d.members) ? d.members : []).filter((m) => els.has(m));
    for (const m of members) if (!domainOf.has(m)) domainOf.set(m, id);
    nodes.push(node(id, nonEmpty(d.name) ? d.name : d.id, 'group', { description: d.description ?? null, size: members.length, members: members.map((m) => els.get(m).label ?? m) }));
  }
  // import edges between modules, folded into domain edges (weight = imports)
  const folded = new Map();
  for (const e of eds.values()) {
    const a = domainOf.get(e.from);
    const b = domainOf.get(e.to);
    if (!a || !b || a === b) continue;
    const id = `${a}->${b}`;
    const prev = folded.get(id);
    folded.set(id, prev ? { ...prev, weight: prev.weight + 1 } : edge(id, a, b, 'imports', '', 1));
  }
  return { nodes, edges: [...folded.values()] };
}

function sequenceGraph(result, els, eds) {
  const d = result?.diagram ?? {};
  const nodes = [];
  const seen = new Set();
  for (const p of Array.isArray(d.participants) ? d.participants : []) {
    const el = els.get(p?.id);
    if (!el || seen.has(el.id)) continue;
    seen.add(el.id);
    nodes.push(node(el.id, nonEmpty(p.label) ? p.label : el.label, 'participant', { ref: fileRef(el), source: sourceOf(el) }));
  }
  const edges = [];
  let i = 0;
  for (const m of Array.isArray(d.messages) ? d.messages : []) {
    const e = eds.get(m?.id);
    if (!e || !seen.has(e.from) || !seen.has(e.to)) continue;
    i += 1;
    edges.push(edge(e.id, e.from, e.to, 'call', `${i}. ${nonEmpty(m.label) ? m.label : e.label ?? 'call'}`, null, sourceOf(e)));
    if (nonEmpty(m.returnLabel)) edges.push(edge(`${e.id}:return`, e.to, e.from, 'return', `${i}. ↩ ${m.returnLabel}`));
  }
  return { nodes, edges };
}

function questionGraph(result, els, eds) {
  const d = result?.diagram ?? {};
  const nodes = [];
  const seen = new Set();
  for (const x of Array.isArray(d.elements) ? d.elements : []) {
    const el = els.get(x?.id);
    if (!el || seen.has(el.id)) continue;
    seen.add(el.id);
    nodes.push(node(el.id, nonEmpty(x.label) ? x.label : el.label, el.kind ?? 'symbol', { ref: fileRef(el), source: sourceOf(el) }));
  }
  const edges = [];
  for (const x of Array.isArray(d.edges) ? d.edges : []) {
    const e = eds.get(x?.id);
    if (!e || !seen.has(e.from) || !seen.has(e.to)) continue;
    edges.push(edge(e.id, e.from, e.to, e.kind ?? 'link', nonEmpty(x.label) ? x.label : '', null, sourceOf(e)));
  }
  return { nodes, edges };
}

function c4Graph(result, els) {
  const d = result?.diagram ?? {};
  const nodes = [];
  const ids = new Set();
  const add = (n) => {
    if (ids.has(n.id)) return;
    ids.add(n.id);
    nodes.push(n);
  };
  const containerIds = new Map();
  for (const c of Array.isArray(d.containers) ? d.containers : []) {
    if (!c || !nonEmpty(c.id)) continue;
    const id = `container:${c.id}`;
    containerIds.set(c.id, id);
    const members = (Array.isArray(c.members) ? c.members : []).filter((m) => els.has(m));
    add(node(id, nonEmpty(c.name) ? c.name : c.id, 'group', { description: [c.technology, c.description].filter(nonEmpty).join(' · ') || null, size: members.length, members: members.map((m) => els.get(m).label ?? m) }));
  }
  for (const x of Array.isArray(d.externals) ? d.externals : []) {
    const el = els.get(x?.id);
    if (!el) continue;
    add(node(el.id, nonEmpty(x.name) ? x.name : el.label, 'external', { description: x.description ?? null }));
  }
  const endpoint = (ref) => {
    if (containerIds.has(ref)) return containerIds.get(ref);
    const el = els.get(ref);
    if (!el) return null;
    add(node(el.id, el.label, el.kind ?? 'element', { ref: fileRef(el), source: sourceOf(el) }));
    return el.id;
  };
  const edges = [];
  let i = 0;
  for (const r of Array.isArray(d.relationships) ? d.relationships : []) {
    const from = endpoint(r?.from);
    const to = endpoint(r?.to);
    if (!from || !to) continue;
    i += 1;
    edges.push(edge(`rel:${i}`, from, to, 'link', nonEmpty(r.label) ? r.label : ''));
  }
  return { nodes, edges };
}

const GRAPHS = { domain: domainGraph, sequence: sequenceGraph, question: questionGraph, c4: c4Graph };

/**
 * An AI result (diagrams:getAi / the done event) as an Epic 17 graph diagram
 * model, drawn by the graph renderer and exported by the Epic 17 generators,
 * with the AI-assisted marker. Null for an annotation (it never replaces the
 * computed diagram) or no result.
 */
export function aiResultToModel(result) {
  if (!result || typeof result !== 'object') return null;
  const kind = result.kind;
  const build = GRAPHS[kind];
  if (!build) return null;
  const els = elementsById(result.skeleton);
  const eds = edgesById(result.skeleton);
  const { nodes, edges } = build(result, els, eds);
  const { provider, model } = aiSource(result);
  const titled = nonEmpty(result.diagram?.title) ? result.diagram.title : kind === 'question' && nonEmpty(result.question) ? result.question : nonEmpty(result.skeleton?.title) ? result.skeleton.title : AI_KIND_LABELS[kind];
  const c = result.skeleton?.completeness;
  const notes = [];
  if (c && c.truncated === true) notes.push({ key: 'ai_cap', count: Number(c.shown) || 0, label: `Skeleton capped: showing ${Number(c.shown) || 0} of ${Number(c.total) || 0} ${str(c.unit) || 'elements'}` });
  return {
    // The Epic 17 graph renderer and generators draw it as a graph diagram.
    type: 'module_graph',
    kind: 'graph',
    aiKind: kind,
    commitSha: result.commitSha ?? null,
    title: str(titled),
    scope: null,
    source: kind === 'question' ? 'Diagram from a question' : str(result.scopeRef).replace(/^(route|function):/, '') || 'Whole repository',
    available: true,
    reason: null,
    boxes: [],
    nodes,
    edges,
    commits: [],
    completeness: { shown: nodes.length, total: nodes.length, limit: null, truncated: false, edgesShown: edges.length, edgesTotal: edges.length, notes },
    aiAssisted: { provider, model, commit: result.commitSha ?? null },
  };
}

// --- annotation panel and citations -----------------------------------------------------

/** What a note's target is called on the computed diagram: a box / node label, or 'from → to' for an edge. */
function targetLabel(computed, target) {
  const items = [...(computed?.boxes ?? []), ...(computed?.nodes ?? [])];
  const el = items.find((x) => x?.id === target);
  if (el) return str(el.label ?? el.id);
  const e = (computed?.edges ?? []).find((x) => x?.id === target);
  if (e) {
    const name = (id) => str(items.find((x) => x?.id === id)?.label ?? id);
    return `${name(e.from)} → ${name(e.to)}`;
  }
  return str(target);
}

/** The Annotate panel: { caption, notes: [{ key, target, targetLabel, note }] }; the computed model is only read. */
export function annotationView(result, computed) {
  const d = result?.diagram ?? {};
  const notes = (Array.isArray(d.notes) ? d.notes : [])
    .filter((n) => n && nonEmpty(n.note))
    .map((n, i) => ({ key: `${i}:${str(n.target)}`, target: str(n.target), targetLabel: targetLabel(computed, n.target), note: str(n.note) }));
  return { caption: str(d.caption), notes };
}

/** Citation chips as in Ask; stored citations passed validation against raw_* lines. */
export function aiCitationChips(result) {
  return (Array.isArray(result?.citations) ? result.citations : []).map((c) => citationChip({ ...c, isValid: c?.isValid ?? true }));
}
