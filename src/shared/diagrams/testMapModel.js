// The test map diagram type (STAPI-005, epic 20 FR-139). Built in the main
// process by src/main/diagrams/builders/testMap.js from metric_file.has_test,
// metric_import_edge and the Epic 07 test mapping rules
// (src/worker/transform/testMapping.js); served by diagrams:list (testGroups)
// and diagrams:get. An Epic 17 graph model (diagramModel.js, kind 'graph'),
// so the graph renderer, the Mermaid flowchart / PlantUML component
// generators and the exports all take it. Pure module, no I/O.
//
// Not in DIAGRAM_TYPES: the Epic 17 gallery groups stay as they are, and
// diagrams:list carries the test map as testGroups next to them.
//
// Scopes: { kind: 'repo', path: null } (the default) | { kind: 'module', path }
// (an Epic 06 module, moduleOf) | { kind: 'folder', path } ('' = the root).
//
// Module / folder scope:
//   node  'file:<path>', kind 'source' (a programming-language file that is
//         not a test) or 'test' (a test file in scope, or one that maps to a
//         source file in scope); sources first, then tests, each by path;
//         attrs status ('tested' | 'untested' | 'not_analysed' for sources,
//         'test' for tests), hasTest (metric_file.has_test: 1, 0 or null),
//         modulePath, loc, links (test links touching the file).
//   edge  'tests:file:<test>->file:<source>', kind 'tests', label 'by name',
//         'imports' or 'by name, imports'; attrs byName, byImport.
// Repo scope:
//   node  'module:<path>', kind 'module', one per module with source files,
//         by path; attrs status ('tested' all, 'partial' some, 'untested'
//         none, 'not_analysed' when nothing can be judged), tested, untested,
//         notAnalysed, analysable (tested + untested), share (tested /
//         analysable, null when analysable is 0), testFiles. No edges.
// Both carry the notes 'tested_share', 'not_analysed' and 'not_coverage'
// (NOT_COVERAGE_NOTE): "has a test" is a mapping, never line coverage.

export const TEST_MAP_TYPE = 'test_map';

/** Test diagram types, in gallery order. */
export const TEST_DIAGRAM_TYPES = Object.freeze([TEST_MAP_TYPE]);

export const TEST_MAP_LABEL = 'Test map';

/** Scope kinds the test map accepts; the first is the default. */
export const TEST_MAP_SCOPES = Object.freeze(['repo', 'module', 'folder']);

/** Source file statuses, from metric_file.has_test. */
export const TEST_STATUSES = Object.freeze(['tested', 'untested', 'not_analysed']);

/** Repo-view module statuses: the file statuses plus 'partial' (some files tested). */
export const MODULE_TEST_STATUSES = Object.freeze(['tested', 'partial', 'untested', 'not_analysed']);

/** Readable status names. */
export const TEST_STATUS_LABELS = Object.freeze({
  tested: 'Tested',
  partial: 'Partly tested',
  untested: 'Untested',
  not_analysed: 'Not analysed',
  test: 'Test file',
});

/** Shown on the view, in the footer and in the exported source. */
export const NOT_COVERAGE_NOTE = '"Has a test" means a test file maps to it by name or import, not line coverage';

export const isTestDiagramType = (type) => typeof type === 'string' && TEST_DIAGRAM_TYPES.includes(type);

/** metric_file.has_test → 'tested' (1), 'untested' (0) or 'not_analysed' (NULL). */
export function testStatusOf(hasTest) {
  if (hasTest === 1 || hasTest === true) return 'tested';
  if (hasTest === 0 || hasTest === false) return 'untested';
  return 'not_analysed';
}

/** A module's status from its counts. */
export function moduleTestStatus({ tested, analysable }) {
  if (!analysable) return 'not_analysed';
  if (tested >= analysable) return 'tested';
  return tested === 0 ? 'untested' : 'partial';
}

/** '67%' for 2 / 3; '' when nothing can be judged. */
export function sharePercent(tested, analysable) {
  return analysable > 0 ? `${Math.round((tested / analysable) * 100)}%` : '';
}

/** The edge label of a link. */
export function linkLabel({ byName, byImport }) {
  return [byName ? 'by name' : null, byImport ? 'imports' : null].filter(Boolean).join(', ');
}
