// Mermaid source from a computed diagram model (CDIAG-008, FR-116).
//
//   erd                       erDiagram: one entity per table (alias label),
//                             one attribute per column (type, name, PK / FK /
//                             UK), foreign keys as }o--|| relationships.
//   class                     classDiagram: one class per type (label),
//                             <<stereotype>> annotation, members as
//                             'id : +type name' / 'id : +name() type',
//                             extends <|--, implements <|.., association -->.
//   infra, module_graph,      flowchart (LR by default): one node per box or
//   import_neighbourhood,     graph node, edges styled by kind (dotted for
//   cochange, package_tree    resources and transitive packages, thick for
//                             cycle imports, undirected for co-change).
//   test_map                  flowchart (STAPI-005): source files and modules
//                             as boxes, test files as stadiums, test links
//                             solid (imports) or dotted (by name), one
//                             classDef per status in the missing-tests tones.
//   git_graph                 gitGraph: commits oldest first, one branch per
//                             lane (main, lane2, ...), merges as merge.
//   request_flow              sequenceDiagram (CALLG-006): participants,
//                             numbered calls ->>, dashed returns -->>,
//                             self-calls, opt / loop blocks for conditions.
//   module_api                classDiagram (STAPI-006): the API box as a
//                             <<module API>> class, one member per symbol
//                             ('+name(params) return', '+type name',
//                             '+kind name'), signatures cut to SIGNATURE_MAX;
//                             consumers as <<consumer>> classes listing the
//                             symbols they use, linked ..> 'uses N'.
//   state_machine             stateDiagram-v2 (STAPI-004): one state per
//                             state ('state "name" as s1'), [*] --> the
//                             initial state, transitions 's1 --> s2 : event'
//                             (unlabelled for an unnamed function), an
//                             "inferred from N assignments" note on an
//                             inferred machine, flagged states as classes.
//   route_surface             flowchart route tree (STAPI-008): path prefixes
//                             as stadiums linked --> to their routes
//                             ('METHOD path · handler · module'), one
//                             classDef per method in the Epic 19 method tones,
//                             undocumented routes tagged in the text and with
//                             an amber stroke, declared-but-not-found
//                             operations grey and dashed.
// Repo text is escaped by diagramText.js (NFR-032) and never used as an
// identifier. Comments carry the unavailable reason and the completeness
// notes. Pure, deterministic; no dependencies (the mermaid library is not
// used).
import { DIAGRAM_KIND } from './diagramModel.js';
import {
  mermaidText as t,
  UNNAMED,
  identifierWord,
  stereotypeWord,
  visibilityMarker,
  sortById,
  uniqueById,
  idMap,
  edgesBetween,
  rowFlags,
  foreignKeyLabel,
  noteLabels,
  gitOrder,
  planLanes,
  cleanText,
  graphEdgeStyle,
  testMapNodeText,
  TEST_MAP_CLASSES,
  TEST_MAP_COLOURS,
  formatNumber,
} from './diagramText.js';
import { SEQUENCE_TYPES, isSequenceDiagram, readSequence, sequenceSegments, messageNumber } from './sequenceModel.js';
import { apiMember } from './moduleApiModel.js';
import { readStateMachine, START_NODE_ID, STATE_FLAG_STYLES } from './stateMachineModel.js';
import { routeNodeText, treeEdges, methodWord, methodTone, ROUTE_TONE_COLOURS, UNDOCUMENTED_STROKE } from './routeSurfaceModel.js';

const label = (v) => t(v, UNNAMED);

function header(model, o, keyword) {
  const lines = [];
  const title = t(model.title);
  if (o.title && title !== '') lines.push('---', `title: "${title}"`, '---');
  lines.push(keyword);
  if (model.available === false) lines.push(`  %% unavailable: ${t(model.reason)}`);
  for (const n of noteLabels(model)) lines.push(`  %% note: ${t(n)}`);
  return lines;
}

// --- erDiagram ---------------------------------------------------------------------

const KEY_WORDS = [
  ['pk', 'PK'],
  ['fk', 'FK'],
  ['unique', 'UK'],
];

function erAttribute(row) {
  const type = identifierWord(row.type, 'unknown');
  const name = identifierWord(row.label, 'column');
  const flags = rowFlags(row);
  const keys = KEY_WORDS.filter(([f]) => flags.has(f)).map(([, k]) => k);
  const comment = [];
  if (cleanText(row.label) !== name) comment.push(cleanText(row.label));
  if (cleanText(row.type) !== '' && cleanText(row.type) !== type) comment.push(cleanText(row.type));
  if (flags.has('not_null') && !flags.has('pk')) comment.push('not null');
  const text = t(comment.join(', '));
  return `${type} ${name}${keys.length > 0 ? ` ${keys.join(', ')}` : ''}${text !== '' ? ` "${text}"` : ''}`;
}

function erd(model, o) {
  const lines = header(model, o, 'erDiagram');
  const boxes = uniqueById(sortById(model.boxes));
  const ids = idMap(boxes, 'e');
  for (const b of boxes) {
    lines.push(`  ${ids.get(b.id)}["${label(b.label)}"] {`);
    for (const r of Array.isArray(b.rows) ? b.rows : []) lines.push(`    ${erAttribute(r)}`);
    lines.push('  }');
  }
  for (const e of edgesBetween(model.edges, ids)) lines.push(`  ${ids.get(e.from)} }o--|| ${ids.get(e.to)} : "${t(foreignKeyLabel(e), 'references')}"`);
  return lines;
}

// --- classDiagram ------------------------------------------------------------------

function classMember(row) {
  const vis = visibilityMarker(row.visibility);
  const name = label(row.label);
  const type = t(row.type);
  if (row.kind === 'method') return `${vis}${name}()${type !== '' ? ` ${type}` : ''}`;
  return `${vis}${type !== '' ? `${type} ` : ''}${name}`;
}

const boxStereotype = (b) => stereotypeWord(b.stereotype ?? (b.kind !== 'class' ? b.kind : null));

function classDiagram(model, o) {
  const lines = header(model, o, 'classDiagram');
  const boxes = uniqueById(sortById(model.boxes));
  const ids = idMap(boxes, 'c');
  for (const b of boxes) {
    const id = ids.get(b.id);
    lines.push(`  class ${id}["${label(b.label)}"]`);
    const st = boxStereotype(b);
    if (st !== '') lines.push(`  <<${st}>> ${id}`);
    for (const r of Array.isArray(b.rows) ? b.rows : []) lines.push(`  ${id} : ${classMember(r)}`);
  }
  for (const e of edgesBetween(model.edges, ids)) {
    const from = ids.get(e.from);
    const to = ids.get(e.to);
    if (e.kind === 'extends') lines.push(`  ${to} <|-- ${from}`);
    else if (e.kind === 'implements') lines.push(`  ${to} <|.. ${from}`);
    else lines.push(`  ${from} --> ${to}`);
  }
  return lines;
}

// --- module API classDiagram (STAPI-006, FR-141) ------------------------------------

function apiMemberLine(row) {
  const m = apiMember(row);
  if (m.kind === 'call') return `+${label(m.name)}(${t(m.params)})${m.returnType ? ` ${t(m.returnType)}` : ''}`;
  if (m.kind === 'value') return `+${m.type ? `${t(m.type)} ` : ''}${label(m.name)}`;
  if (m.kind === 'uses') return label(m.name);
  return `+${t(m.type)} ${label(m.name)}`;
}

function moduleApiDiagram(model, o) {
  const lines = header(model, o, 'classDiagram');
  const boxes = uniqueById(sortById(model.boxes));
  const ids = idMap(boxes, 'c');
  for (const b of boxes) {
    const id = ids.get(b.id);
    lines.push(`  class ${id}["${label(b.label)}"]`);
    const st = stereotypeWord(b.stereotype);
    if (st !== '') lines.push(`  <<${st}>> ${id}`);
    for (const r of Array.isArray(b.rows) ? b.rows : []) lines.push(`  ${id} : ${apiMemberLine(r)}`);
  }
  for (const e of edgesBetween(model.edges, ids)) {
    const n = formatNumber(e.weight);
    lines.push(`  ${ids.get(e.from)} ..> ${ids.get(e.to)} : uses${n !== '' ? ` ${n}` : ''}`);
  }
  return lines;
}

// --- stateDiagram-v2 (STAPI-004, FR-138) ------------------------------------------

function stateDiagram(model, o) {
  const lines = header(model, o, 'stateDiagram-v2');
  const sm = readStateMachine(model);
  const ids = idMap(sm.states, 's');
  const ends = new Map(ids);
  if (sm.start) ends.set(START_NODE_ID, '[*]');
  for (const s of sm.states) lines.push(`  state "${label(s.label)}" as ${ids.get(s.id)}`);
  for (const e of [...edgesBetween(sm.initial, ends), ...sm.transitions.filter((x) => ends.has(x.from) && ends.has(x.to))]) {
    const text = t(e.label);
    lines.push(`  ${ends.get(e.from)} --> ${ends.get(e.to)}${text !== '' ? ` : ${text}` : ''}`);
  }
  const first = sm.states.find((s) => s.kind === 'state') ?? sm.states[0];
  if (sm.note && first) lines.push(`  note right of ${ids.get(first.id)} : ${t(sm.note)}`);
  for (const [flag, style] of Object.entries(STATE_FLAG_STYLES)) {
    const members = sm.states.filter((s) => s.attrs?.flag === flag).map((s) => ids.get(s.id));
    if (members.length === 0) continue;
    lines.push(`  classDef ${style.cls} stroke:${style.stroke},stroke-width:2px${flag === 'isolated' ? ',stroke-dasharray:4 2' : ''}`, `  class ${members.join(',')} ${style.cls}`);
  }
  return lines;
}

// --- route surface flowchart (STAPI-008, FR-140) -----------------------------------

/** The Mermaid class of a method: its lower-case letters ('get'), 'any' when none. */
const methodClass = (method) => methodWord(method).toLowerCase().replace(/[^a-z]/g, '') || 'any';

function routeSurfaceDiagram(model, o) {
  const lines = header(model, o, `flowchart ${o.direction}`);
  // Model order (prefix, then its routes and operations): the tree reads top down.
  const nodes = uniqueById((Array.isArray(model.nodes) ? model.nodes : []).filter((n) => n && typeof n.id === 'string'));
  const ids = idMap(nodes, 'n');
  const byMethod = new Map();
  const undocumented = [];
  const notFound = [];
  for (const n of nodes) {
    const id = ids.get(n.id);
    const shape = n.kind === 'prefix' ? SHAPES.stadium : SHAPES.box;
    lines.push(`  ${id}${shape[0]}"${label(routeNodeText(n))}"${shape[1]}`);
    if (n.kind === 'declared') notFound.push(id);
    else if (n.kind === 'route') {
      const cls = methodClass(n.attrs?.method);
      if (!byMethod.has(cls)) byMethod.set(cls, { tone: methodTone(n.attrs?.method), ids: [] });
      byMethod.get(cls).ids.push(id);
      if (n.attrs?.doc === 'undocumented') undocumented.push(id);
    }
  }
  for (const e of treeEdges(model.edges, ids)) lines.push(`  ${ids.get(e.from)} --> ${ids.get(e.to)}`);
  for (const cls of [...byMethod.keys()].sort()) {
    const { tone, ids: members } = byMethod.get(cls);
    const c = ROUTE_TONE_COLOURS[tone];
    lines.push(`  classDef ${cls} fill:${c.fill},stroke:${c.stroke}`, `  class ${members.join(',')} ${cls}`);
  }
  if (undocumented.length > 0) lines.push(`  classDef undocumented stroke:${UNDOCUMENTED_STROKE},stroke-width:2px`, `  class ${undocumented.join(',')} undocumented`);
  if (notFound.length > 0) {
    const c = ROUTE_TONE_COLOURS.neutral;
    lines.push(`  classDef notfound fill:${c.fill},stroke:${c.stroke},stroke-dasharray:4 2`, `  class ${notFound.join(',')} notfound`);
  }
  return lines;
}

// --- flowchart ---------------------------------------------------------------------

const SHAPES = {
  box: ['[', ']'],
  stadium: ['([', '])'],
  subroutine: ['[[', ']]'],
  cylinder: ['[(', ')]'],
};

function infraNode(b) {
  const st = stereotypeWord(b.stereotype);
  return { shape: b.kind === 'volume' ? SHAPES.cylinder : SHAPES.box, text: st !== '' ? `${cleanText(b.label) || UNNAMED} (${st})` : b.label };
}

function graphNode(n, type) {
  const attrs = n.attrs ?? {};
  if (type === 'test_map') return { shape: n.kind === 'test' ? SHAPES.stadium : SHAPES.box, text: testMapNodeText(n) };
  if (n.kind === 'lockfile' || attrs.isFocus === true) return { shape: SHAPES.stadium, text: n.label };
  if (n.kind === 'group') return { shape: SHAPES.subroutine, text: n.label };
  if (n.kind === 'package') {
    const version = cleanText(attrs.version);
    return { shape: SHAPES.box, text: `${cleanText(n.label) || UNNAMED}${version !== '' ? ` ${version}` : ''}${attrs.isDev === true ? ' dev' : ''}` };
  }
  return { shape: SHAPES.box, text: n.label };
}

// Mermaid's -.-> is its dashed arrow; dotted and dashed share it.
const MERMAID_ARROWS = { solid: '-->', dotted: '-.->', dashed: '-.->', line: '---', 'dotted-line': '-.-', cycle: '==>' };

function flowchart(model, o) {
  const lines = header(model, o, `flowchart ${o.direction}`);
  const isInfra = model.type === 'infra';
  const elements = uniqueById(sortById(isInfra ? model.boxes : model.nodes));
  const ids = idMap(elements, 'n');
  const cycle = [];
  const dev = [];
  const statuses = new Map();
  for (const el of elements) {
    const id = ids.get(el.id);
    const { shape, text } = isInfra ? infraNode(el) : graphNode(el, model.type);
    lines.push(`  ${id}${shape[0]}"${label(text)}"${shape[1]}`);
    if (model.type === 'module_graph' && el.attrs?.inCycle === true) cycle.push(id);
    if (model.type === 'package_tree' && el.attrs?.isDev === true) dev.push(id);
    if (model.type === 'test_map') statuses.set(el.attrs?.status, [...(statuses.get(el.attrs?.status) ?? []), id]);
  }
  for (const e of edgesBetween(model.edges, ids)) {
    const { style, text } = graphEdgeStyle(model.type, e);
    const lbl = t(text);
    lines.push(`  ${ids.get(e.from)} ${MERMAID_ARROWS[style]}${lbl !== '' ? `|"${lbl}"|` : ''} ${ids.get(e.to)}`);
  }
  if (cycle.length > 0) lines.push('  classDef cycle stroke:#c0392b,stroke-width:2px', `  class ${cycle.join(',')} cycle`);
  if (dev.length > 0) lines.push('  classDef dev stroke-dasharray:4 2', `  class ${dev.join(',')} dev`);
  for (const [status, cls] of TEST_MAP_CLASSES) {
    const members = statuses.get(status);
    if (!members) continue;
    const c = TEST_MAP_COLOURS[status];
    lines.push(`  classDef ${cls} fill:${c.fill},stroke:${c.stroke}${status === 'not_analysed' ? ',stroke-dasharray:4 2' : ''}`, `  class ${members.join(',')} ${cls}`);
  }
  return lines;
}

// --- gitGraph ----------------------------------------------------------------------

const laneName = (lane) => (lane === 0 ? 'main' : `lane${lane + 1}`);

function gitGraph(model, o) {
  const lines = header(model, o, 'gitGraph');
  const plan = planLanes(gitOrder(model.commits));
  const usedIds = new Set();
  const commitId = (c) => {
    let id = t(c.shortSha, '') || t(c.sha, UNNAMED);
    if (usedIds.has(id)) id = t(c.sha, UNNAMED);
    for (let n = 2; usedIds.has(id); n++) id = `${t(c.sha, UNNAMED)} ${n}`;
    usedIds.add(id);
    return id;
  };
  const tagOf = (c) => {
    const refs = Array.isArray(c.refs) ? c.refs.map(cleanText).filter((r) => r !== '') : [];
    return refs.length > 0 ? ` tag: "${t(refs.join(', '))}"` : '';
  };

  let current = 0;
  const head = new Map();
  for (const lane of plan.startLanes) {
    lines.push(`  branch ${laneName(lane)}`);
    current = lane;
  }
  for (const { commit, parents } of plan.order) {
    const lane = plan.laneOf.get(commit.sha);
    if (lane !== current) {
      lines.push(`  checkout ${laneName(lane)}`);
      current = lane;
    }
    const merged = parents[1];
    const mergedLane = merged === undefined ? undefined : plan.laneOf.get(merged);
    const id = commitId(commit);
    if (merged !== undefined && mergedLane !== lane && head.get(mergedLane) === merged && head.has(lane)) {
      lines.push(`  merge ${laneName(mergedLane)} id: "${id}"${tagOf(commit)}`);
    } else {
      lines.push(`  commit id: "${id}"${tagOf(commit)}`);
    }
    head.set(lane, commit.sha);
    for (const next of plan.branchesAt.get(commit.sha) ?? []) {
      lines.push(`  branch ${laneName(next)}`);
      head.set(next, commit.sha);
      current = next;
    }
  }
  return lines;
}

// --- sequenceDiagram (CALLG-006, FR-133) -------------------------------------------

/**
 * sequenceDiagram: one participant per file / class (p1, p2, ... in model
 * order, the escaped label as the alias), calls as ->> with their number,
 * returns as dashed -->> (labelled 'return' when the type is unknown), a
 * self-call as an arrow to the same participant, and each run of messages
 * under one condition inside opt / loop ... end.
 */
function sequenceDiagram(model, o) {
  const lines = header(model, o, 'sequenceDiagram');
  const { participants, messages } = readSequence(model);
  const ids = idMap(participants, 'p');
  for (const p of participants) lines.push(`  participant ${ids.get(p.id)} as ${label(p.label)}`);
  for (const seg of sequenceSegments(messages)) {
    if (seg.condition) lines.push(`  ${seg.condition.kind === 'loop' ? 'loop' : 'opt'} ${t(seg.condition.label, 'condition')}`);
    for (const m of seg.messages) {
      const arrow = m.kind === 'return' ? '-->>' : '->>';
      const text = m.kind === 'return' ? t(m.label, 'return') : `${messageNumber(m)}${label(m.label)}`;
      lines.push(`  ${ids.get(m.from)}${arrow}${ids.get(m.to)}: ${text}`);
    }
    if (seg.condition) lines.push('  end');
  }
  return lines;
}

// --- entry point -------------------------------------------------------------------

const GENERATORS = {
  erd,
  class: classDiagram,
  git_graph: gitGraph,
  module_api: moduleApiDiagram,
  state_machine: stateDiagram,
  route_surface: routeSurfaceDiagram,
};

/**
 * Mermaid text for a diagram model, newline-terminated.
 *
 * @param {object} model   a diagram from src/main/diagrams (diagramModel.js shape)
 * @param {{direction?: 'LR'|'TB', title?: boolean}} o  normalised options
 * @returns {string}
 */
export function mermaidLines(model, o) {
  const type = model.type;
  const generate = isSequenceDiagram(model) && SEQUENCE_TYPES.includes(type)
    ? sequenceDiagram
    : Object.hasOwn(GENERATORS, type) ? GENERATORS[type] : Object.hasOwn(DIAGRAM_KIND, type) ? flowchart : null;
  if (!generate) throw new Error(`Unknown diagram type: ${String(model.type)}`);
  return `${generate(model, o).join('\n')}\n`;
}
