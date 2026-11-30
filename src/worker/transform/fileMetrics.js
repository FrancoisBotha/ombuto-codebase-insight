// Pure per-file transforms for metric_file (FR-012): lines of code without
// blank and comment lines, test-file detection from path conventions, and
// the folder-level module a file belongs to. No I/O.
//
// Comment detection is a line-level heuristic on the raw text, not a parse:
// it is good enough for loc and runs for every text file, including languages
// with no grammar. Comment markers inside string literals are miscounted; that
// is accepted.

// --- loc ---------------------------------------------------------------------

/**
 * Comment syntax per raw_blob.language. `line` are line-comment prefixes;
 * `block` are [open, close] delimiter pairs. Languages not listed have no
 * comment syntax for loc purposes: only blank lines are excluded.
 */
const C_LIKE = Object.freeze({ line: ['//'], block: [['/*', '*/']] });
const HASH = Object.freeze({ line: ['#'], block: [] });
const MARKUP = Object.freeze({ line: [], block: [['<!--', '-->']] });

export const COMMENT_SYNTAX = Object.freeze({
  javascript: C_LIKE,
  typescript: C_LIKE,
  tsx: C_LIKE,
  java: C_LIKE,
  c_sharp: C_LIKE,
  go: C_LIKE,
  rust: C_LIKE,
  c: C_LIKE,
  cpp: C_LIKE,
  objective_c: C_LIKE,
  swift: C_LIKE,
  kotlin: C_LIKE,
  scala: C_LIKE,
  groovy: C_LIKE,
  dart: C_LIKE,
  php: C_LIKE,
  css: Object.freeze({ line: [], block: [['/*', '*/']] }),
  scss: C_LIKE,
  less: C_LIKE,
  protobuf: C_LIKE,
  graphql: HASH,
  // Standalone docstrings count as comments; triple quotes mid-line are code.
  python: Object.freeze({ line: ['#'], block: [['"""', '"""'], ["'''", "'''"]] }),
  sql: Object.freeze({ line: ['--'], block: [['/*', '*/']] }),
  shell: HASH,
  powershell: Object.freeze({ line: ['#'], block: [['<#', '#>']] }),
  yaml: HASH,
  toml: HASH,
  ini: Object.freeze({ line: ['#', ';'], block: [] }),
  properties: Object.freeze({ line: ['#', '!'], block: [] }),
  dotenv: HASH,
  dockerfile: HASH,
  makefile: HASH,
  cmake: HASH,
  gitignore: HASH,
  gitattributes: HASH,
  ruby: Object.freeze({ line: ['#'], block: [['=begin', '=end']] }),
  perl: HASH,
  r: HASH,
  elixir: HASH,
  nix: HASH,
  terraform: Object.freeze({ line: ['#', '//'], block: [['/*', '*/']] }),
  lua: Object.freeze({ line: ['--'], block: [['--[[', ']]']] }),
  haskell: Object.freeze({ line: ['--'], block: [['{-', '-}']] }),
  erlang: Object.freeze({ line: ['%'], block: [] }),
  clojure: Object.freeze({ line: [';'], block: [] }),
  latex: Object.freeze({ line: ['%'], block: [] }),
  batch: Object.freeze({ line: ['::', 'rem ', 'REM '], block: [] }),
  visual_basic: Object.freeze({ line: ["'"], block: [] }),
  fsharp: Object.freeze({ line: ['//'], block: [['(*', '*)']] }),
  html: MARKUP,
  xml: MARKUP,
  vue: Object.freeze({ line: ['//'], block: [['<!--', '-->'], ['/*', '*/']] }),
  svelte: Object.freeze({ line: ['//'], block: [['<!--', '-->'], ['/*', '*/']] }),
  markdown: MARKUP,
});

/**
 * Lines of code: lines that are neither blank nor entirely comment. A line
 * holding both code and a comment counts as code.
 *
 * @param {string} text
 * @param {string|null} language  raw_blob.language
 * @returns {number}
 */
export function countLoc(text, language) {
  if (typeof text !== 'string' || text === '') return 0;
  const syntax = (language && COMMENT_SYNTAX[language]) || null;
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop(); // trailing newline, not an extra line
  let loc = 0;
  let open = null; // the [open, close] pair of the block comment we are inside

  for (const raw of lines) {
    let rest = raw.replace(/\r$/, '').trim();
    if (rest === '') continue;
    if (!syntax) {
      loc++;
      continue;
    }

    let isCode = false;
    // Consume the line left to right: block comments may close and reopen.
    for (;;) {
      if (open) {
        const end = rest.indexOf(open[1]);
        if (end === -1) {
          rest = '';
          break;
        }
        rest = rest.slice(end + open[1].length).trim();
        open = null;
        if (rest === '') break;
        continue;
      }
      if (syntax.line.some((m) => rest.startsWith(m))) {
        rest = '';
        break;
      }
      const pair = syntax.block.find(([o]) => rest.startsWith(o));
      if (pair) {
        const closeAt = rest.indexOf(pair[1], pair[0].length);
        if (closeAt === -1) {
          open = pair;
          rest = '';
          break;
        }
        rest = rest.slice(closeAt + pair[1].length).trim();
        if (rest === '') break;
        continue;
      }
      // Code. A block comment opened later on this line may run on.
      isCode = true;
      const opener = syntax.block
        .map((p) => [p, rest.indexOf(p[0])])
        .filter(([, at]) => at !== -1)
        .sort((a, b) => a[1] - b[1])[0];
      if (opener) {
        const [p, at] = opener;
        if (rest.indexOf(p[1], at + p[0].length) === -1) open = p;
      }
      break;
    }
    if (isCode) loc++;
  }
  return loc;
}

// --- is_test -------------------------------------------------------------------

/** Folder names (any depth, case-insensitive) that hold tests. */
export const TEST_DIRS = Object.freeze([
  'test',
  'tests',
  '__tests__',
  'spec',
  'specs',
  'testing',
  'e2e',
  'cypress',
  'integration-tests',
  'unit-tests',
]);

/**
 * Base-name patterns of test files. The JVM/.NET ones are case-sensitive on
 * the capital T (FooTest.java, FooTests.cs, TestFoo.java), so names that merely
 * end in "test" (Latest.java, Contest.cs) are not tests. The mapping of tests
 * to source files is documented in src/worker/transform/testMapping.js.
 */
const TEST_NAME_PATTERNS = Object.freeze([
  /\.(test|spec|cy)\.[^.]+$/i, // foo.test.js, foo.spec.ts, login.cy.ts
  /_(test|spec)\.[^.]+$/i, // foo_test.go, foo_test.py, foo_spec.rb
  /^test_[^.]+\.(py|rb|c|cc|cpp|cxx|c\+\+)$/i, // test_foo.py, test_foo.rb (Minitest), test_foo.c / .cpp (CCPP-008)
  /_tests\.(c|cc|cpp|cxx|c\+\+)$/i, // foo_tests.c, foo_tests.cpp (CCPP-008; foo_test.c matches _(test|spec) above)
  /_unittest\.(cc|cpp|cxx)$/i, // foo_unittest.cc (Chromium / GoogleTest style, CCPP-008)
  /^conftest\.py$/i,
  /Tests?\.(java|cs|kt|scala|groovy)$/, // FooTest.java, FooTests.cs
  /^Test[A-Z][^.]*\.(java|kt|scala|groovy)$/, // TestFoo.java (JUnit 3 style)
]);

/** Folder patterns: .NET test projects (Foo.Tests/, Foo.Test/). */
const TEST_DIR_PATTERNS = Object.freeze([/\.tests?$/i]);

function segmentsOf(filePath) {
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.');
}

/**
 * True when the path follows a test-file convention: a test folder in the path
 * or a test-style file name. Only names are consulted, never content.
 *
 * @param {string} filePath  repo-relative path, forward or back slashes
 * @returns {boolean}
 */
export function isTestPath(filePath) {
  if (typeof filePath !== 'string' || filePath === '') return false;
  const segments = segmentsOf(filePath);
  if (segments.length === 0) return false;
  const base = segments.at(-1);
  const dirs = segments.slice(0, -1);
  if (dirs.some((d) => TEST_DIRS.includes(d.toLowerCase()) || TEST_DIR_PATTERNS.some((re) => re.test(d)))) return true;
  return TEST_NAME_PATTERNS.some((re) => re.test(base));
}

// --- module_path ------------------------------------------------------------------

/**
 * The folder-level module a file belongs to: its parent folder with forward
 * slashes, or '.' for a file at the repository root.
 *
 * @param {string} filePath  repo-relative path, forward or back slashes
 * @returns {string}
 */
export function modulePathOf(filePath) {
  if (typeof filePath !== 'string' || filePath === '') {
    throw new TypeError(`modulePathOf: path must be a non-empty string (got ${JSON.stringify(filePath)})`);
  }
  const dirs = segmentsOf(filePath).slice(0, -1);
  return dirs.length === 0 ? '.' : dirs.join('/');
}
