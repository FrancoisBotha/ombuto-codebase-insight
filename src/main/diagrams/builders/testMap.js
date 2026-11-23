// Test map builder (STAPI-005, epic 20 FR-139). Reads existing tables only:
// metric_file (language, is_test, has_test), metric_import_edge,
// metric_rails_app (app roots for the Rails rules), and
// raw_blob.is_generated through the analysed tree. Test-to-source links come
// from the Epic 07 mapping rules (src/worker/transform/testMapping.js
// testSourceLinks), so a source file has_test = 1 exactly when a link reaches
// it. The model shape (nodes, edges, statuses, notes) is documented in
// src/shared/diagrams/testMapModel.js.
//
// Which files are drawn: "source files" are programming-language files
// (testMapping SOURCE_LANGUAGES) that are not tests, whatever their has_test
// (generated or vendored code is NULL: not analysed). Docs, config and data
// files are left out and counted in the 'other_files' note. Paths outside the
// analysed tree or matching the exclusions are dropped (ctx.isIncluded).
//
// Module scope: files whose Epic 06 module (moduleOf) is the path. Folder
// scope: files under the folder ('' = everything). Tests drawn: every
// non-generated test file in scope, and every test file outside it that maps
// to a source file in scope. Over the node limit source files are kept before
// tests (size).
//
// Repo scope: one node per module that has source files; test-only modules
// are counted in the 'test_only_modules' note.
import { moduleOf } from '../../../worker/transform/modules.js';
import { testSourceLinks, SOURCE_LANGUAGES } from '../../../worker/transform/testMapping.js';
import { isGeneratedPath } from '../../../shared/files/fileHeuristics.js';
import { note, plural, sourceAt, compareStrings } from '../../../shared/diagrams/diagramModel.js';
import { inFolder } from '../diagramContext.js';
import {
  TEST_MAP_LABEL,
  NOT_COVERAGE_NOTE,
  testStatusOf,
  moduleTestStatus,
  sharePercent,
  linkLabel,
} from '../../../shared/diagrams/testMapModel.js';

/** Sizes that keep source files ahead of tests over the node limit. */
const SOURCE_RANK = 1_000_000;

function loadFiles(ctx) {
  const rows = ctx.db
    .prepare(
      `SELECT m.path, m.language, m.loc, m.is_test, m.has_test, COALESCE(b.is_generated, 0) AS is_generated
         FROM metric_file m
         LEFT JOIN raw_tree_entry t ON t.commit_sha = m.commit_sha AND t.path = m.path
         LEFT JOIN raw_blob b ON b.blob_sha = t.blob_sha
        WHERE m.commit_sha = ?
        ORDER BY m.path`,
    )
    .all(ctx.commitSha)
    .filter((r) => ctx.isIncluded(r.path));
  return rows.map((r) => {
    const generated = r.is_generated === 1 || isGeneratedPath(r.path);
    const isTest = r.is_test === 1;
    return {
      path: r.path,
      language: r.language,
      loc: r.loc,
      isGenerated: generated,
      hasTest: r.has_test === null || r.has_test === undefined ? null : Number(r.has_test),
      isTest,
      // A file that can appear as a source node (has_test may still be NULL: generated / vendored).
      isSource: !isTest && SOURCE_LANGUAGES.includes(r.language),
      // A test file that can link (Epic 07 skips generated / vendored tests).
      isLinkingTest: isTest && !generated,
    };
  });
}

function loadLinks(ctx, files) {
  const included = new Set(files.map((f) => f.path));
  const importEdges = ctx.db
    .prepare('SELECT from_path AS fromPath, to_path AS toPath FROM metric_import_edge WHERE commit_sha = ?')
    .all(ctx.commitSha)
    .filter((e) => included.has(e.fromPath) && included.has(e.toPath));
  // The commit's detected Rails app roots (metric_rails_app), so the Rails rules match has_test.
  const railsAppRoots = ctx.db.prepare('SELECT app_root FROM metric_rails_app WHERE commit_sha = ?').pluck().all(ctx.commitSha);
  return testSourceLinks({
    files: files.map((f) => ({ path: f.path, language: f.language, isGenerated: f.isGenerated })),
    importEdges,
    railsAppRoots,
  });
}

const sharedNotes = (tested, analysable, notAnalysed) => [
  note('tested_share', analysable, `${tested} of ${plural(analysable, 'source file')} ${analysable === 1 ? 'has' : 'have'} a test (${sharePercent(tested, analysable)})`),
  note('not_analysed', notAnalysed, `${notAnalysed} not analysed (generated or vendored)`),
  note('not_coverage', 1, NOT_COVERAGE_NOTE),
];

// --- module / folder scope ---------------------------------------------------------

function scopeTitle(scope) {
  if (scope.kind === 'module' && scope.path === '.') return `${TEST_MAP_LABEL} of the repository root`;
  if (scope.kind === 'folder' && scope.path === '') return `${TEST_MAP_LABEL} of the repository`;
  return `${TEST_MAP_LABEL} of ${scope.path}`;
}

function collectScope(ctx, scope) {
  const inScope = scope.kind === 'module' ? (p) => moduleOf(p) === scope.path : (p) => inFolder(p, scope.path);
  const files = loadFiles(ctx);
  const byPath = new Map(files.map((f) => [f.path, f]));
  const sources = files.filter((f) => f.isSource && inScope(f.path));
  const sourceSet = new Set(sources.map((f) => f.path));
  const links = loadLinks(ctx, files).filter((l) => sourceSet.has(l.sourcePath));

  const testPaths = new Set(files.filter((f) => f.isLinkingTest && inScope(f.path)).map((f) => f.path));
  for (const l of links) testPaths.add(l.testPath);
  const linkCount = new Map();
  for (const l of links) {
    linkCount.set(l.testPath, (linkCount.get(l.testPath) ?? 0) + 1);
    linkCount.set(l.sourcePath, (linkCount.get(l.sourcePath) ?? 0) + 1);
  }

  const node = (f, kind, status) => ({
    id: `file:${f.path}`,
    label: f.path,
    kind,
    source: sourceAt(f.path, null),
    ref: { kind: 'file', path: f.path },
    size: (kind === 'source' ? SOURCE_RANK : 0) + (linkCount.get(f.path) ?? 0) * 1000 + (Number(f.loc) || 0),
    attrs: { status, hasTest: kind === 'source' ? f.hasTest : null, modulePath: moduleOf(f.path), loc: f.loc, links: linkCount.get(f.path) ?? 0 },
  });
  const elements = [
    ...sources.map((f) => node(f, 'source', testStatusOf(f.hasTest))),
    ...[...testPaths].sort(compareStrings).map((p) => node(byPath.get(p), 'test', 'test')),
  ];
  const edges = links.map((l) => ({
    id: `tests:file:${l.testPath}->file:${l.sourcePath}`,
    from: `file:${l.testPath}`,
    to: `file:${l.sourcePath}`,
    kind: 'tests',
    label: linkLabel(l),
    source: sourceAt(l.testPath, null),
    attrs: { byName: l.byName, byImport: l.byImport },
  }));

  const tested = sources.filter((f) => f.hasTest === 1).length;
  const untested = sources.filter((f) => f.hasTest === 0).length;
  const notAnalysed = sources.length - tested - untested;
  const other = files.filter((f) => !f.isSource && !f.isTest && inScope(f.path)).length;
  return {
    title: scopeTitle(scope),
    source: scope.path === '' ? 'Repository' : scope.path,
    elements,
    edges,
    notes: [...sharedNotes(tested, tested + untested, notAnalysed), note('other_files', other, `${plural(other, 'non-code file')} not shown`)],
    counts: { tested, analysable: tested + untested },
  };
}

// --- repo scope --------------------------------------------------------------------

function moduleStats(files) {
  const modules = new Map();
  const stat = (m) => {
    let s = modules.get(m);
    if (!s) modules.set(m, (s = { path: m, tested: 0, untested: 0, notAnalysed: 0, testFiles: 0, sources: 0 }));
    return s;
  };
  for (const f of files) {
    if (f.isSource) {
      const s = stat(moduleOf(f.path));
      s.sources += 1;
      if (f.hasTest === 1) s.tested += 1;
      else if (f.hasTest === 0) s.untested += 1;
      else s.notAnalysed += 1;
    } else if (f.isLinkingTest) {
      stat(moduleOf(f.path)).testFiles += 1;
    }
  }
  return [...modules.values()].sort((a, b) => compareStrings(a.path, b.path));
}

function collectRepo(ctx) {
  const all = moduleStats(loadFiles(ctx));
  const withSources = all.filter((m) => m.sources > 0);
  const elements = withSources.map((m) => {
    const analysable = m.tested + m.untested;
    return {
      id: `module:${m.path}`,
      label: m.path,
      kind: 'module',
      source: null,
      ref: { kind: 'module', path: m.path },
      size: m.sources,
      attrs: {
        status: moduleTestStatus({ tested: m.tested, analysable }),
        tested: m.tested,
        untested: m.untested,
        notAnalysed: m.notAnalysed,
        analysable,
        share: analysable > 0 ? m.tested / analysable : null,
        testFiles: m.testFiles,
      },
    };
  });
  const sum = (k) => withSources.reduce((n, m) => n + m[k], 0);
  const tested = sum('tested');
  const analysable = tested + sum('untested');
  const testOnly = all.length - withSources.length;
  return {
    title: TEST_MAP_LABEL,
    source: 'Repository',
    elements,
    edges: [],
    notes: [...sharedNotes(tested, analysable, sum('notAnalysed')), note('test_only_modules', testOnly, `${plural(testOnly, 'test-only module')} not shown`)],
    counts: { modules: elements.length, tested, analysable },
  };
}

function collect(ctx, scope) {
  return scope.kind === 'repo' ? collectRepo(ctx) : collectScope(ctx, scope);
}

export const testMapBuilder = {
  collect,
  /** The repo card, then one card per module with source files. */
  cards(ctx) {
    const repo = collectRepo(ctx);
    if (repo.elements.length === 0) return [];
    return [
      { type: 'test_map', scope: { kind: 'repo', path: null }, title: repo.title, source: repo.source, counts: repo.counts },
      ...repo.elements.map((m) => ({
        type: 'test_map',
        scope: { kind: 'module', path: m.ref.path },
        title: scopeTitle({ kind: 'module', path: m.ref.path }),
        source: m.ref.path,
        counts: { tested: m.attrs.tested, analysable: m.attrs.analysable },
      })),
    ];
  },
};
