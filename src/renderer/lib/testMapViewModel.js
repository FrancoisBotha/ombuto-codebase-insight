// Test map on the Diagrams screen (STAPI-005, epic 20 FR-139). Pure helpers
// for DiagramsView and the graph renderer, reading the diagrams:list
// testGroups and the test map model (src/shared/diagrams/testMapModel.js):
//   testMapTone        the Code Quality missing-tests tone of a status
//                      (qualityModel.js MISSING_TESTS_TONES; test files blue)
//   testMapNodeStyle   tone, stroke / fill, sub-line and tooltip facts of a
//                      node, for graphDiagramModel.js
//   TEST_MAP_LEGEND    the canvas legend: tested, untested, not analysed (and
//                      partly tested / test file per view)
//   testMapGroup       the gallery's Test map group: the repo card and one
//                      card per module
// Repo-derived text is returned as plain strings for Vue text interpolation.
import { MISSING_TESTS_TONES } from './qualityModel.js';
import { cardKey } from './diagramGalleryModel.js';
import { TEST_MAP_LABEL, TEST_STATUS_LABELS, NOT_COVERAGE_NOTE, sharePercent } from '../../shared/diagrams/testMapModel.js';

/** Tone of a test file node (not a missing-tests status). */
const TEST_FILE_TONE = 'blue';

/** The OmBadge tone of a status ('tested', 'untested', 'not_analysed', 'partial', 'test'). */
export function testMapTone(status) {
  if (status === 'test') return TEST_FILE_TONE;
  return MISSING_TESTS_TONES[status] ?? MISSING_TESTS_TONES.not_analysed;
}

/** Fill and stroke of a status: the tone's -bg and -fg colours. */
export function testMapPaint(status) {
  const tone = testMapTone(status);
  return { fill: `var(--om-tone-${tone}-bg)`, stroke: `var(--om-tone-${tone}-fg)` };
}

const STATUSES = new Set(['tested', 'untested', 'not_analysed', 'partial', 'test']);
const s = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * How the graph renderer draws a test map node: { tone (the status), stroke,
 * fill, dash, sub, facts }.
 */
export function testMapNodeStyle(n) {
  const a = n?.attrs ?? {};
  const status = STATUSES.has(a.status) ? a.status : 'not_analysed';
  const { fill, stroke } = testMapPaint(status);
  const facts = [TEST_STATUS_LABELS[status]];
  let sub = '';
  if (n?.kind === 'module') {
    const tested = Number(a.tested) || 0;
    const analysable = Number(a.analysable) || 0;
    sub = analysable > 0 ? `${tested}/${analysable} tested · ${sharePercent(tested, analysable)}` : 'not analysed';
    if (analysable > 0) facts.push(`${tested} of ${s(analysable, 'source file')} with a test`);
    if (Number(a.notAnalysed) > 0) facts.push(`${a.notAnalysed} not analysed`);
    if (Number.isFinite(Number(a.testFiles))) facts.push(s(Number(a.testFiles), 'test file'));
  } else if (Number(a.links) > 0) {
    facts.push(s(Number(a.links), 'test link'));
  }
  return { tone: status, stroke, fill, dash: status === 'not_analysed' ? '4 3' : '', sub, facts };
}

/** Legend entries: { status, label, swatch: { fill, stroke } }. */
export function testMapLegend(model) {
  const isRepo = model?.scope?.kind === 'repo';
  const order = isRepo ? ['tested', 'partial', 'untested', 'not_analysed'] : ['tested', 'untested', 'not_analysed', 'test'];
  return order.map((status) => ({ status, label: TEST_STATUS_LABELS[status], swatch: testMapPaint(status) }));
}

/** What the view says about the meaning of "has a test". */
export const TEST_MAP_NOTE = NOT_COVERAGE_NOTE;

const str = (v) => (v === null || v === undefined ? '' : String(v));

/**
 * The gallery's Test map group, or null when the list has no test groups
 * (main without Epic 20). Cards: the repo view, then one per module.
 */
export function testMapGroup(list, selectedKey) {
  const groups = Array.isArray(list?.testGroups) ? list.testGroups : null;
  if (!groups) return null;
  const g = groups.find((x) => x?.type === 'test_map');
  if (!g) return null;
  const available = g.available !== false;
  const reason = available ? null : str(g.reason) || 'Not available yet';
  const cards = (available && Array.isArray(g.diagrams) ? g.diagrams : []).map((d) => {
    const scope = d.scope ?? null;
    const key = cardKey('test_map', scope);
    const tested = Number(d.counts?.tested) || 0;
    const analysable = Number(d.counts?.analysable) || 0;
    return {
      key,
      type: 'test_map',
      scope,
      title: str(d.title) || TEST_MAP_LABEL,
      typeLabel: TEST_MAP_LABEL,
      source: str(d.source),
      counts: analysable > 0 ? `${tested} of ${analysable} tested` : 'not analysed',
      computed: 'Computed',
      icon: 'mdi-function-variant',
      thumb: 'mdi-test-tube',
      selected: key === selectedKey,
    };
  });
  const note = !available ? reason : cards.length === 0 ? 'Needs source files in a programming language.' : null;
  return { type: 'test_map', label: str(g.label) || TEST_MAP_LABEL, available, reason, note, cards };
}
