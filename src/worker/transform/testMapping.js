// Test-to-source mapping for metric_file.has_test (CQUAL-005, FR-046). Pure:
// works on paths, languages and resolved import edges, no I/O.
//
// Mapping rules (the epic's §10 risk asks for them to be written down; the
// ecosystems differ, so these are conventions, not proof of coverage):
//
//   Which files are tests (is_test, src/worker/transform/fileMetrics.js
//   isTestPath): a test folder anywhere in the path (test, tests, __tests__,
//   spec, specs, testing, e2e, cypress, ...; .NET projects named Foo.Tests or
//   Foo.Test; Rust's tests/ dir is the `tests` folder), or a test file name:
//   *.test.*, *.spec.*, *.cy.* (JS/TS), *_test.* (Go, Python, ...), *_spec.*
//   (Ruby), test_*.py and conftest.py (Python), *Test / *Tests (Java, C#,
//   Kotlin, Scala, Groovy; capital T, so Latest.java is not a test) and
//   Test*.java-style JUnit names.
//
//   Which files can have a test (has_test is 0 or 1): "source files", i.e.
//   files in a programming language (SOURCE_LANGUAGES) that are not tests and
//   not generated or vendored (raw_blob.is_generated or a generated/vendored
//   path, shared/files/fileHeuristics.js). Every other file gets NULL: docs,
//   config, SQL and data files are not expected to have tests, test files are
//   tests themselves, and generated / vendored code is excluded from quality
//   findings (NFR-012).
//
//   A source file has a test (1) when either holds:
//     1. Naming convention. A test file's "subject stem" is its base name
//        without the extension and the test marker: foo.test.js, foo.spec.ts,
//        foo_test.go, test_foo.py, foo_test.py, FooTest.java, FooTests.cs,
//        TestFoo.java all give "foo" (compared case-insensitively). A file in a
//        test folder with no marker (tests/foo.rs, __tests__/foo.js,
//        spec/foo.rb) keeps its plain name. The test maps to the source files
//        with that stem in the same language family (JS/TS/JSX/TSX/Vue/Svelte
//        are one family, C/C++/Objective-C another, every other language is
//        its own). When several sources share the stem, it maps to the ones
//        whose folders overlap most with the test's folders after dropping
//        test folder names and the .Tests/.Test suffix of .NET projects
//        (src/test/java/com/x/FooTest.java → src/main/java/com/x/Foo.java,
//        tests/unit/worker/a.test.js → src/worker/a.js rather than src/main/a.js).
//     2. Import. Some test file imports it: a metric_import_edge from a test
//        file to the source file (only imports that resolved to repo files).
//   Otherwise it is 0. Generated or vendored test files never map.
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';
import { isTestPath, TEST_DIRS } from './fileMetrics.js';

/** raw_blob.language values that count as programming languages for has_test. */
export const SOURCE_LANGUAGES = Object.freeze([
  'javascript',
  'typescript',
  'tsx',
  'vue',
  'svelte',
  'python',
  'java',
  'c_sharp',
  'go',
  'rust',
  'c',
  'cpp',
  'objective_c',
  'swift',
  'kotlin',
  'scala',
  'groovy',
  'dart',
  'php',
  'ruby',
  'elixir',
  'fsharp',
  'visual_basic',
]);

/** Languages that test each other (a .test.js may cover a .ts file). */
const FAMILY = Object.freeze({
  javascript: 'js',
  typescript: 'js',
  tsx: 'js',
  vue: 'js',
  svelte: 'js',
  c: 'c',
  cpp: 'c',
  objective_c: 'c',
});

const familyOf = (language) => FAMILY[language] ?? language ?? null;

/** Test markers stripped from a base name (extension already removed) to get the subject stem. */
const STEM_MARKERS = Object.freeze([
  /\.(test|spec|cy)$/i, // foo.test, foo.spec, login.cy
  /_(test|spec)$/i, // foo_test, foo_spec
  /^test_/i, // test_foo
  /Tests?$/, // FooTest, FooTests
  /^Test(?=[A-Z])/, // TestFoo
]);

function segmentsOf(filePath) {
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.');
}

/** Base name without its last extension. */
function baseStem(base) {
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

/**
 * True for a file that can have a test: a programming-language file that is
 * not a test and not generated or vendored.
 *
 * @param {{path: string, language: string|null, isGenerated?: boolean|number}} file
 * @returns {boolean}
 */
export function isSourceFile(file) {
  if (!file || typeof file.path !== 'string') return false;
  if (file.isGenerated || isGeneratedPath(file.path)) return false;
  if (!SOURCE_LANGUAGES.includes(file.language)) return false;
  return !isTestPath(file.path);
}

/**
 * The lower-cased subject stem a test file maps to by name, and its folders
 * with test folder names removed (for choosing between same-named sources).
 *
 * @param {string} testPath
 * @returns {{stem: string, dirs: string[]}}
 */
export function testSubjectOf(testPath) {
  const segments = segmentsOf(testPath);
  let stem = baseStem(segments.at(-1) ?? '');
  for (const re of STEM_MARKERS) {
    const stripped = stem.replace(re, '');
    if (stripped !== stem && stripped !== '') {
      stem = stripped;
      break;
    }
  }
  const dirs = segments
    .slice(0, -1)
    .filter((d) => !TEST_DIRS.includes(d.toLowerCase()))
    .map((d) => d.replace(/\.tests?$/i, '').toLowerCase());
  return { stem: stem.toLowerCase(), dirs };
}

/**
 * has_test for every file: 1 or 0 for source files (isSourceFile), NULL for
 * every other file (test, non-code, generated or vendored). See the rules in
 * this module's header.
 *
 * @param {{files: Array<{path: string, language: string|null, isGenerated?: boolean|number}>,
 *          importEdges?: Array<{fromPath: string, toPath: string}>}} input
 * @returns {Map<string, 0|1|null>}
 */
export function mapTestsToSources({ files, importEdges = [] }) {
  const result = new Map();
  const sourcesByStem = new Map(); // `${family}\0${stem}` -> [{ path, dirs }]
  const tests = [];
  for (const f of files) {
    if (isSourceFile(f)) {
      result.set(f.path, 0);
      const segments = segmentsOf(f.path);
      const key = `${familyOf(f.language)}\0${baseStem(segments.at(-1)).toLowerCase()}`;
      let list = sourcesByStem.get(key);
      if (!list) sourcesByStem.set(key, (list = []));
      list.push({ path: f.path, dirs: new Set(segments.slice(0, -1).map((d) => d.toLowerCase())) });
    } else {
      result.set(f.path, null);
      if (!f.isGenerated && !isGeneratedPath(f.path) && isTestPath(f.path)) tests.push(f);
    }
  }

  // 1. Naming convention.
  for (const t of tests) {
    const { stem, dirs } = testSubjectOf(t.path);
    const candidates = sourcesByStem.get(`${familyOf(t.language)}\0${stem}`);
    if (!candidates) continue;
    const scored = candidates.map((c) => ({ path: c.path, score: dirs.filter((d) => c.dirs.has(d)).length }));
    const best = Math.max(...scored.map((s) => s.score));
    for (const s of scored) if (s.score === best) result.set(s.path, 1);
  }

  // 2. Imported by a test file.
  const testPaths = new Set(tests.map((t) => t.path));
  for (const e of importEdges) {
    if (testPaths.has(e.fromPath) && result.get(e.toPath) === 0) result.set(e.toPath, 1);
  }
  return result;
}
