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
//   *.test.*, *.spec.*, *.cy.* (JS/TS), *_test.* (Go, Python, Minitest, ...),
//   *_spec.* (RSpec), test_*.py and conftest.py (Python), test_*.rb
//   (Minitest), *Test / *Tests (Java, C#,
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
//     3. Inline tests (TSAFE-004, epic 40). A Rust source file holding at
//        least one inline test module: a rustTestRegions range
//        (./rustTestRegions.js: `#[cfg(test)]` / `#[cfg(all(..., test))]`
//        modules with a body, never `not(test)`). The caller passes the
//        ranges per file as `inlineTestRegions` (Transform step 5b computes
//        them once per Rust file from its content); this holds whether or
//        not a separate test file also maps to it. Other languages ignore
//        the field.
//   Otherwise it is 0. Generated or vendored test files never map.
//   testReasons lists which rules hold per source file: 'naming', 'import',
//   'inline' (the Tests tab's "why tested"). Only the inline rule is stored:
//   Transform writes metric_file.inline_test_* for Rust source files
//   (TSAFE-007), so readers never need the source text (NFR-044).
//
//   Ruby (RUBY-007, epic 30 FR-182) needs no rules of its own: RSpec
//   spec/**/x_spec.rb and Minitest test/**/x_test.rb / test_x.rb give the
//   stem x and map to lib/**/x.rb or app/**/x.rb, the one whose folders
//   overlap most (spec/models/user_spec.rb → app/models/user.rb,
//   spec/acme/invoice_spec.rb → lib/acme/invoice.rb), and a
//   require_relative / require from a test file that resolved to a repo
//   file maps by import (rule 2).
//
//   Rails (RAILS-008, epic 31 FR-187). Inside a detected Rails app root
//   (railsAppRoots, from ./imports/railsApps.js; the deepest root holding the
//   test), paths are taken relative to that root and a Ruby test maps by its
//   exact path instead of rule 1:
//     spec/<type>/<ns...>/x_spec.rb, test/<type>/<ns...>/x_test.rb
//         → app/<type>/<ns...>/x.rb, for any app subfolder type (models,
//           controllers, jobs, mailers, services, ...)
//     spec/requests/<ns...>/x_spec.rb, test/integration/<ns...>/x_test.rb
//         → app/controllers/<ns...>/x_controller.rb
//   (spec/requests/users_spec.rb → app/controllers/users_controller.rb). Only
//   a file that exists in the same app counts; a Rails test with no such file
//   falls back to rule 1, and imports (rule 2) still apply.
//
// Ruby test definitions (rubyTestDefinitions, used for the test entry points
// in entryPoints.js): RSpec / Minitest-spec examples `it`, `specify` and
// `example` (with a literal description, or none: `it { ... }`), Rails /
// ActiveSupport `test "..."` blocks and Minitest `def test_*` methods. The
// blocks are anonymous (no symbol), so they are read from the file's text,
// line by line: a definition is a line that starts with one of these calls.
// Comments, `=begin` / `=end` blocks and heredoc bodies are skipped.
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

/** Request / integration test folders whose tests cover a controller. */
const CONTROLLER_TEST_DIRS = Object.freeze({ spec: 'requests', test: 'integration' });
const RAILS_TEST_SUFFIX = Object.freeze({ spec: '_spec.rb', test: '_test.rb' });

/** The deepest Rails app root holding a path ('' = repo root), or null. */
function railsRootOf(filePath, roots) {
  let best = null;
  for (const root of roots) {
    const inside = root === '' || filePath.startsWith(`${root}/`);
    if (inside && (best === null || root.length > best.length)) best = root;
  }
  return best;
}

/**
 * The app file a Rails test maps to by path (see the header), or null when
 * the test is outside every app root or not under spec/<type> / test/<type>.
 *
 * @param {string} testPath
 * @param {string[]} roots  detected Rails app roots
 * @returns {string|null}
 */
export function railsTestSubjectPath(testPath, roots) {
  const root = railsRootOf(testPath, roots);
  if (root === null) return null;
  const rel = segmentsOf(root === '' ? testPath : testPath.slice(root.length + 1));
  if (rel.length < 3) return null;
  const [top, type] = rel;
  const suffix = RAILS_TEST_SUFFIX[top];
  const base = rel.at(-1);
  if (!suffix || !base.endsWith(suffix) || base.length === suffix.length) return null;
  const name = base.slice(0, -suffix.length);
  const ns = rel.slice(2, -1);
  const appRel =
    type === CONTROLLER_TEST_DIRS[top]
      ? ['app', 'controllers', ...ns, `${name}_controller.rb`]
      : ['app', type, ...ns, `${name}.rb`];
  return (root === '' ? [] : [root]).concat(appRel).join('/');
}

/**
 * Every test-to-source link under the rules in this module's header: which
 * test file maps to which source file by naming convention (byName) and / or
 * by importing it (byImport). Only non-generated test files link, and only to
 * source files (isSourceFile). Sorted by test path, then source path. The
 * test map diagram (epic 20 FR-139) draws these; has_test is 1 exactly for
 * the source files some link reaches (mapTestsToSources).
 *
 * @param {{files: Array<{path: string, language: string|null, isGenerated?: boolean|number}>,
 *          importEdges?: Array<{fromPath: string, toPath: string}>,
 *          railsAppRoots?: string[]}} input  railsAppRoots: detected Rails app roots ('' = repo root)
 * @returns {Array<{testPath: string, sourcePath: string, byName: boolean, byImport: boolean}>}
 */
export function testSourceLinks({ files, importEdges = [], railsAppRoots = [] }) {
  const sources = new Set();
  const sourcesByStem = new Map(); // `${family}\0${stem}` -> [{ path, dirs }]
  const tests = [];
  for (const f of files) {
    if (isSourceFile(f)) {
      sources.add(f.path);
      const segments = segmentsOf(f.path);
      const key = `${familyOf(f.language)}\0${baseStem(segments.at(-1)).toLowerCase()}`;
      let list = sourcesByStem.get(key);
      if (!list) sourcesByStem.set(key, (list = []));
      list.push({ path: f.path, dirs: new Set(segments.slice(0, -1).map((d) => d.toLowerCase())) });
    } else if (!f.isGenerated && !isGeneratedPath(f.path) && isTestPath(f.path)) {
      tests.push(f);
    }
  }

  const links = new Map(); // `${test}\0${source}` -> link
  const link = (testPath, sourcePath) => {
    const key = `${testPath}\0${sourcePath}`;
    let l = links.get(key);
    if (!l) links.set(key, (l = { testPath, sourcePath, byName: false, byImport: false }));
    return l;
  };

  // 1. Naming convention (Rails tests inside an app root by their exact path first).
  for (const t of tests) {
    if (railsAppRoots.length > 0 && t.language === 'ruby') {
      const subject = railsTestSubjectPath(t.path, railsAppRoots);
      if (subject !== null && sources.has(subject)) {
        link(t.path, subject).byName = true;
        continue;
      }
    }
    const { stem, dirs } = testSubjectOf(t.path);
    const candidates = sourcesByStem.get(`${familyOf(t.language)}\0${stem}`);
    if (!candidates) continue;
    const scored = candidates.map((c) => ({ path: c.path, score: dirs.filter((d) => c.dirs.has(d)).length }));
    const best = Math.max(...scored.map((s) => s.score));
    for (const s of scored) if (s.score === best) link(t.path, s.path).byName = true;
  }

  // 2. Imported by a test file.
  const testPaths = new Set(tests.map((t) => t.path));
  for (const e of importEdges) {
    if (testPaths.has(e.fromPath) && sources.has(e.toPath)) link(e.fromPath, e.toPath).byImport = true;
  }

  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return [...links.values()].sort((a, b) => cmp(a.testPath, b.testPath) || cmp(a.sourcePath, b.sourcePath));
}

/** True for a Rust source file with at least one inline test region (rule 3). */
function hasInlineTests(file) {
  return file.language === 'rust' && Array.isArray(file.inlineTestRegions) && file.inlineTestRegions.length > 0;
}

/**
 * Why each source file (isSourceFile) is tested, under the rules in this
 * module's header: the rules that hold, in the order 'naming', 'import',
 * 'inline' (empty when untested). Files that are not source files are
 * absent.
 *
 * @param {{files: Array<{path: string, language: string|null, isGenerated?: boolean|number,
 *                        inlineTestRegions?: Array<{startLine: number, endLine: number}>}>,
 *          importEdges?: Array<{fromPath: string, toPath: string}>,
 *          railsAppRoots?: string[]}} input  inlineTestRegions: rustTestRegions of a Rust file's text
 * @returns {Map<string, Array<'naming'|'import'|'inline'>>}
 */
export function testReasons({ files, importEdges = [], railsAppRoots = [] }) {
  const flags = new Map(); // path -> { naming, import, inline }
  for (const f of files) {
    if (isSourceFile(f)) flags.set(f.path, { naming: false, import: false, inline: hasInlineTests(f) });
  }
  for (const l of testSourceLinks({ files, importEdges, railsAppRoots })) {
    const s = flags.get(l.sourcePath);
    if (l.byName) s.naming = true;
    if (l.byImport) s.import = true;
  }
  const result = new Map();
  for (const [p, s] of flags) result.set(p, ['naming', 'import', 'inline'].filter((r) => s[r]));
  return result;
}

/**
 * has_test for every file: 1 or 0 for source files (isSourceFile), NULL for
 * every other file (test, non-code, generated or vendored). See the rules in
 * this module's header; 1 means some testSourceLinks link reaches the file
 * or it is a Rust file with inline tests (testReasons is not empty).
 *
 * @param {{files: Array<{path: string, language: string|null, isGenerated?: boolean|number,
 *                        inlineTestRegions?: Array<{startLine: number, endLine: number}>}>,
 *          importEdges?: Array<{fromPath: string, toPath: string}>,
 *          railsAppRoots?: string[]}} input  inlineTestRegions: rustTestRegions of a Rust file's text
 * @returns {Map<string, 0|1|null>}
 */
export function mapTestsToSources({ files, importEdges = [], railsAppRoots = [] }) {
  const reasons = testReasons({ files, importEdges, railsAppRoots });
  const result = new Map();
  for (const f of files) result.set(f.path, reasons.has(f.path) ? (reasons.get(f.path).length > 0 ? 1 : 0) : null);
  return result;
}

const RUBY_EXAMPLE = /^\s*(it|specify|example|test)(?:\s*\(\s*|\s+)(["'])((?:\\.|(?!\2)[^\\\n])*)\2/;
const RUBY_ANONYMOUS_EXAMPLE = /^\s*(it|specify|example)\s*(?:\{|do\b)/;
const RUBY_TEST_METHOD = /^\s*def\s+(test_\w*[?!]?)/;
const RUBY_HEREDOC = /<<([~-]?)(["'`]?)([A-Za-z_]\w*)\2/g;

/**
 * The Ruby test definitions in a test file's text, in source order (see the
 * header): `{ line, label }` for an it / specify / example / test block
 * (label the call and its description as written, or the bare call for an
 * anonymous example), `{ line, label, method }` for a `def test_*` method.
 *
 * @param {string|null} text
 * @returns {Array<{line: number, label: string, method?: string}>}
 */
export function rubyTestDefinitions(text) {
  if (typeof text !== 'string') return [];
  const out = [];
  const heredocs = []; // pending heredoc terminators, in order: { tag, indented }
  let inDoc = false;
  text.split('\n').forEach((raw, i) => {
    const line = raw.replace(/\r$/, '');
    if (heredocs.length > 0) {
      const { tag, indented } = heredocs[0];
      if ((indented ? line.trim() : line) === tag) heredocs.shift();
      return;
    }
    if (inDoc) {
      if (/^=end\b/.test(line)) inDoc = false;
      return;
    }
    if (/^=begin\b/.test(line)) {
      inDoc = true;
      return;
    }
    if (/^\s*#/.test(line)) return;
    const method = RUBY_TEST_METHOD.exec(line);
    const example = method ? null : RUBY_EXAMPLE.exec(line);
    const anonymous = method || example ? null : RUBY_ANONYMOUS_EXAMPLE.exec(line);
    if (method) out.push({ line: i + 1, label: method[1], method: method[1] });
    else if (example) out.push({ line: i + 1, label: `${example[1]} ${example[2]}${example[3]}${example[2]}` });
    else if (anonymous) out.push({ line: i + 1, label: anonymous[1] });
    for (const m of line.matchAll(RUBY_HEREDOC)) heredocs.push({ tag: m[3], indented: m[1] !== '' });
  });
  return out;
}
