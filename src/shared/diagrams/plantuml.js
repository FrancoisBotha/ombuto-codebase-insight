// PlantUML source from a computed diagram model (CDIAG-008, FR-116, FR-117).
//
//   erd                       entity diagram: one entity per table, rows
//                             'name : type <<PK>>' ('*' marks not null),
//                             foreign keys as }o--||.
//   class                     class diagram: class / interface / enum /
//                             struct per type (other kinds as a class with a
//                             stereotype), members '+name : type' and
//                             '+name() : type', extends <|--, implements
//                             <|.., association -->.
//   infra, module_graph,      component diagram: one component per box or
//   import_neighbourhood,     node (volumes as database), edges styled like
//   cochange, package_tree    the Mermaid flowchart.
//   test_map                  component diagram (STAPI-005): one component per
//                             file or module with a <<status>> stereotype
//                             coloured in the missing-tests tones, test links
//                             solid (imports) or dotted (by name).
//   git_graph                 none: PlantUML has no git graph diagram, so
//                             the caller reports PLANTUML_GIT_REASON.
//   request_flow              sequence diagram (CALLG-006): participants,
//                             numbered calls ->, dashed returns -->,
//                             self-calls, opt / loop blocks for conditions.
//   module_api                class diagram (STAPI-006): the API as a
//                             <<module API>> class with one member per
//                             symbol ('+name(params) : return', '+name :
//                             type'), signatures cut to SIGNATURE_MAX;
//                             consumers as <<consumer>> classes, ..> 'uses N'.
//   state_machine             state diagram (STAPI-004): 'state "name" as S1'
//                             (flagged states with an <<isolated>> / <<no
//                             incoming>> / <<no outgoing>> stereotype and a
//                             coloured border), [*] --> the initial state,
//                             labelled transitions, dashed -[dashed]-> and an
//                             "inferred from N assignments" note for an
//                             inferred machine.
//   route_surface             component diagram route tree (STAPI-008): path
//                             prefixes as rectangles linked --> to their
//                             routes, each route a component with its method
//                             as the <<stereotype>> coloured in the Epic 19
//                             method tones (undocumented tagged in the text),
//                             declared-but-not-found operations <<not found>>
//                             in grey.
// Repo text is escaped by diagramText.js (NFR-032) and never used as an
// identifier. Comments (') carry the unavailable reason and the
// completeness notes. Pure, deterministic; no dependencies.
import { DIAGRAM_KIND } from './diagramModel.js';
import {
  plantUmlText as t,
  UNNAMED,
  stereotypeWord,
  visibilityMarker,
  sortById,
  uniqueById,
  idMap,
  edgesBetween,
  rowFlags,
  foreignKeyLabel,
  noteLabels,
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
import { routeNodeText, treeEdges, methodWord, methodTone, ROUTE_TONE_COLOURS } from './routeSurfaceModel.js';

/** Why the git graph cannot be exported as PlantUML (FR-117). */
export const PLANTUML_GIT_REASON = 'PlantUML has no git graph diagram. Export the Mermaid source instead.';

/** Types with no PlantUML equivalent, and why. */
export const PLANTUML_UNSUPPORTED = Object.freeze({ git_graph: PLANTUML_GIT_REASON });

const label = (v) => t(v, UNNAMED);

function header(model, o, settings) {
  const lines = ['@startuml'];
  const title = t(model.title);
  if (o.title && title !== '') lines.push(`title ${title}`);
  if (model.available === false) lines.push(`' unavailable: ${t(model.reason)}`);
  for (const n of noteLabels(model)) lines.push(`' note: ${t(n)}`);
  lines.push(...settings);
  return lines;
}

const stereotype = (value) => {
  const st = stereotypeWord(value);
  return st !== '' ? ` <<${st}>>` : '';
};

// --- entity ------------------------------------------------------------------------

const KEY_TAGS = [
  ['pk', ' <<PK>>'],
  ['fk', ' <<FK>>'],
  ['unique', ' <<UK>>'],
];

function entityRow(row) {
  const flags = rowFlags(row);
  const mandatory = flags.has('not_null') || flags.has('pk') ? '* ' : '';
  const tags = KEY_TAGS.filter(([f]) => flags.has(f)).map(([, tag]) => tag).join('');
  return `  ${mandatory}${label(row.label)} : ${t(row.type, 'unknown')}${tags}`;
}

function entityDiagram(model, o) {
  const lines = header(model, o, ['hide circle', 'skinparam linetype ortho']);
  const boxes = uniqueById(sortById(model.boxes));
  const ids = idMap(boxes, 'E');
  for (const b of boxes) {
    lines.push(`entity "${label(b.label)}" as ${ids.get(b.id)} {`);
    for (const r of Array.isArray(b.rows) ? b.rows : []) lines.push(entityRow(r));
    lines.push('}');
  }
  for (const e of edgesBetween(model.edges, ids)) lines.push(`${ids.get(e.from)} }o--|| ${ids.get(e.to)} : ${t(foreignKeyLabel(e), 'references')}`);
  return lines;
}

// --- class -------------------------------------------------------------------------

const CLASS_KEYWORDS = new Map([
  ['class', 'class'],
  ['interface', 'interface'],
  ['enum', 'enum'],
  ['struct', 'struct'],
]);

function classMember(row) {
  const type = t(row.type);
  const call = row.kind === 'method' ? '()' : '';
  return `  ${visibilityMarker(row.visibility)}${label(row.label)}${call}${type !== '' ? ` : ${type}` : ''}`;
}

function classDiagram(model, o) {
  const lines = header(model, o, ['hide empty members']);
  const boxes = uniqueById(sortById(model.boxes));
  const ids = idMap(boxes, 'C');
  for (const b of boxes) {
    const keyword = CLASS_KEYWORDS.get(b.kind) ?? 'class';
    // The keyword already says interface / enum / struct; other kinds keep their stereotype.
    const st = keyword === 'class' ? stereotype(b.stereotype ?? (b.kind !== 'class' ? b.kind : null)) : '';
    lines.push(`${keyword} "${label(b.label)}" as ${ids.get(b.id)}${st} {`);
    for (const r of Array.isArray(b.rows) ? b.rows : []) lines.push(classMember(r));
    lines.push('}');
  }
  for (const e of edgesBetween(model.edges, ids)) {
    const from = ids.get(e.from);
    const to = ids.get(e.to);
    if (e.kind === 'extends') lines.push(`${to} <|-- ${from}`);
    else if (e.kind === 'implements') lines.push(`${to} <|.. ${from}`);
    else lines.push(`${from} --> ${to}`);
  }
  return lines;
}

// --- module API class diagram (STAPI-006, FR-141) ----------------------------------

function apiMemberLine(row) {
  const m = apiMember(row);
  if (m.kind === 'call') return `  +${label(m.name)}(${t(m.params)})${m.returnType ? ` : ${t(m.returnType)}` : ''}`;
  if (m.kind === 'value') return `  +${label(m.name)}${m.type ? ` : ${t(m.type)}` : ''}`;
  if (m.kind === 'uses') return `  ${label(m.name)}`;
  return `  +${label(m.name)} : ${t(m.type)}`;
}

function moduleApiDiagram(model, o) {
  const lines = header(model, o, ['hide empty members', 'hide circle']);
  const boxes = uniqueById(sortById(model.boxes));
  const ids = idMap(boxes, 'C');
  for (const b of boxes) {
    lines.push(`class "${label(b.label)}" as ${ids.get(b.id)}${stereotype(b.stereotype)} {`);
    for (const r of Array.isArray(b.rows) ? b.rows : []) lines.push(apiMemberLine(r));
    lines.push('}');
  }
  for (const e of edgesBetween(model.edges, ids)) {
    const n = formatNumber(e.weight);
    lines.push(`${ids.get(e.from)} ..> ${ids.get(e.to)} : uses${n !== '' ? ` ${n}` : ''}`);
  }
  return lines;
}

// --- state diagram (STAPI-004, FR-138) --------------------------------------------

function stateDiagram(model, o) {
  const lines = header(model, o, ['hide empty description']);
  const sm = readStateMachine(model);
  const ids = idMap(sm.states, 'S');
  const ends = new Map(ids);
  if (sm.start) ends.set(START_NODE_ID, '[*]');
  const present = new Set(sm.states.map((s) => s.attrs?.flag));
  for (const [flag, style] of Object.entries(STATE_FLAG_STYLES)) {
    if (present.has(flag)) lines.push(`skinparam stateBorderColor<<${style.stereotype}>> ${style.stroke}`);
  }
  for (const s of sm.states) {
    const style = STATE_FLAG_STYLES[s.attrs?.flag];
    lines.push(`state "${label(s.label)}" as ${ids.get(s.id)}${style ? stereotype(style.stereotype) : ''}`);
  }
  for (const e of [...edgesBetween(sm.initial, ends), ...sm.transitions.filter((x) => ends.has(x.from) && ends.has(x.to))]) {
    const text = t(e.label);
    const arrow = e.attrs?.inferred === true ? '-[dashed]->' : '-->';
    lines.push(`${ends.get(e.from)} ${arrow} ${ends.get(e.to)}${text !== '' ? ` : ${text}` : ''}`);
  }
  const first = sm.states.find((s) => s.kind === 'state') ?? sm.states[0];
  if (sm.note && first) lines.push(`note right of ${ids.get(first.id)} : ${t(sm.note)}`);
  return lines;
}

// --- route surface component diagram (STAPI-008, FR-140) ---------------------------

const NOT_FOUND_STEREOTYPE = 'not found';

function routeSurfaceDiagram(model, o) {
  const lines = header(model, o, [o.direction === 'TB' ? 'top to bottom direction' : 'left to right direction']);
  // Model order (prefix, then its routes and operations): the tree reads top down.
  const nodes = uniqueById((Array.isArray(model.nodes) ? model.nodes : []).filter((n) => n && typeof n.id === 'string'));
  const ids = idMap(nodes, 'N');
  const stereotypeOf = (n) => (n.kind === 'declared' ? NOT_FOUND_STEREOTYPE : n.kind === 'route' ? stereotypeWord(methodWord(n.attrs?.method)) : '');
  const colours = new Map();
  for (const n of nodes) {
    const st = stereotypeOf(n);
    if (st === '' || colours.has(st)) continue;
    colours.set(st, ROUTE_TONE_COLOURS[n.kind === 'declared' ? 'neutral' : methodTone(n.attrs?.method)]);
  }
  for (const st of [...colours.keys()].sort()) {
    const c = colours.get(st);
    lines.push(`skinparam componentBackgroundColor<<${st}>> ${c.fill}`, `skinparam componentBorderColor<<${st}>> ${c.stroke}`);
  }
  for (const n of nodes) {
    const text = label(routeNodeText(n));
    if (n.kind === 'prefix') lines.push(`rectangle "${text}" as ${ids.get(n.id)}`);
    else lines.push(`component "${text}" as ${ids.get(n.id)}${stereotype(stereotypeOf(n))}`);
  }
  for (const e of treeEdges(model.edges, ids)) lines.push(`${ids.get(e.from)} --> ${ids.get(e.to)}`);
  return lines;
}

// --- component ---------------------------------------------------------------------

const PLANTUML_ARROWS = { solid: '-->', dotted: '..>', dashed: '-[dashed]->', line: '--', 'dotted-line': '..', cycle: '-[#c0392b]->' };

function componentText(model, el) {
  if (model.type === 'test_map') return testMapNodeText(el);
  if (model.type !== 'package_tree' || el.kind !== 'package') return el.label;
  const version = cleanText(el.attrs?.version);
  return `${cleanText(el.label) || UNNAMED}${version !== '' ? ` ${version}` : ''}${el.attrs?.isDev === true ? ' dev' : ''}`;
}

/** Test map stereotype per status: 'not analysed' reads better than the class name. */
const testMapStereotype = (status) => (status === 'not_analysed' ? 'not analysed' : status);

function componentDiagram(model, o) {
  const lines = header(model, o, [o.direction === 'TB' ? 'top to bottom direction' : 'left to right direction']);
  const isInfra = model.type === 'infra';
  const isTestMap = model.type === 'test_map';
  const elements = uniqueById(sortById(isInfra ? model.boxes : model.nodes));
  const ids = idMap(elements, 'N');
  if (isTestMap) {
    const present = new Set(elements.map((el) => el.attrs?.status));
    for (const [status] of TEST_MAP_CLASSES) {
      if (!present.has(status)) continue;
      const c = TEST_MAP_COLOURS[status];
      const st = testMapStereotype(status);
      lines.push(`skinparam componentBackgroundColor<<${st}>> ${c.fill}`, `skinparam componentBorderColor<<${st}>> ${c.stroke}`);
    }
  }
  for (const el of elements) {
    const keyword = isInfra && el.kind === 'volume' ? 'database' : 'component';
    const st = isInfra ? stereotype(el.stereotype) : isTestMap ? stereotype(testMapStereotype(el.attrs?.status)) : '';
    lines.push(`${keyword} "${label(componentText(model, el))}" as ${ids.get(el.id)}${st}`);
  }
  for (const e of edgesBetween(model.edges, ids)) {
    const { style, text } = graphEdgeStyle(model.type, e);
    const lbl = t(text);
    lines.push(`${ids.get(e.from)} ${PLANTUML_ARROWS[style]} ${ids.get(e.to)}${lbl !== '' ? ` : ${lbl}` : ''}`);
  }
  return lines;
}

// --- sequence (CALLG-006, FR-133) --------------------------------------------------

/**
 * Sequence diagram: one participant per file / class ("label" as P1, P2, ...
 * in model order; external packages <<external>>), calls as -> with their
 * number, returns as dashed --> (labelled 'return' when the type is unknown),
 * a self-call as an arrow to the same participant, and each run of messages
 * under one condition inside opt / loop ... end.
 */
function sequenceDiagram(model, o) {
  const lines = header(model, o, ['hide footbox']);
  const { participants, messages } = readSequence(model);
  const ids = idMap(participants, 'P');
  for (const p of participants) lines.push(`participant "${label(p.label)}" as ${ids.get(p.id)}${p.kind === 'external' ? ' <<external>>' : ''}`);
  for (const seg of sequenceSegments(messages)) {
    if (seg.condition) lines.push(`${seg.condition.kind === 'loop' ? 'loop' : 'opt'} ${t(seg.condition.label, 'condition')}`);
    for (const m of seg.messages) {
      const arrow = m.kind === 'return' ? '-->' : '->';
      const text = m.kind === 'return' ? t(m.label, 'return') : `${messageNumber(m)}${label(m.label)}`;
      lines.push(`${ids.get(m.from)} ${arrow} ${ids.get(m.to)} : ${text}`);
    }
    if (seg.condition) lines.push('end');
  }
  return lines;
}

// --- entry point -------------------------------------------------------------------

const GENERATORS = {
  erd: entityDiagram,
  class: classDiagram,
  module_api: moduleApiDiagram,
  state_machine: stateDiagram,
  route_surface: routeSurfaceDiagram,
};

/**
 * PlantUML text for a diagram model, newline-terminated; null for a type
 * with no PlantUML equivalent (PLANTUML_UNSUPPORTED).
 *
 * @param {object} model
 * @param {{direction: 'LR'|'TB', title: boolean}} o  normalised options
 * @returns {string|null}
 */
export function plantUmlLines(model, o) {
  const type = model.type;
  if (Object.hasOwn(PLANTUML_UNSUPPORTED, type)) return null;
  const generate = isSequenceDiagram(model) && SEQUENCE_TYPES.includes(type)
    ? sequenceDiagram
    : Object.hasOwn(GENERATORS, type) ? GENERATORS[type] : Object.hasOwn(DIAGRAM_KIND, type) ? componentDiagram : null;
  if (!generate) throw new Error(`Unknown diagram type: ${String(type)}`);
  return `${[...generate(model, o), '@enduml'].join('\n')}\n`;
}
