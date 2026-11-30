// Likely dead code (CQUAL-003, FR-044). Pure: works on the analysed files,
// their raw_symbol rows and the per-import resolutions resolveImportEdges
// returns (../transform/importEdges.js). Transform writes each finding to
// metric_dead_code. No parsing: whatever the import resolvers could not see
// is handled with text heuristics on the importing file, and the UI labels
// everything "likely".
//
// Reasons:
//   unreferenced_export  a top-level exported symbol of a source file that no
//                        resolved import names (never for Ruby, see
//                        NO_EXPORT_FINDINGS). Whole-module importers
//                        (`import * as ns`, `require`, Go / C# package and
//                        namespace imports, Rust `use crate::m`, Python
//                        `import m` / `from . import m`) are searched for the
//                        name as an identifier; an `export * from` barrel passes
//                        its own importers down. Go, Java and C# files share a
//                        package / namespace with their folder siblings, so
//                        siblings count as importers too. A default import is
//                        matched to the declared default export. An export
//                        its own file uses is not reported (DEADC-004): its
//                        name must occur in the file's code view only as its
//                        declaration(s). Mentions that only publish the name
//                        (`export { a, b as c }`, `export default a`,
//                        `module.exports = { a }`, `exports.a = a`, Python
//                        `__all__`) are not uses; see exportMentionCounts.
//   unimported_file      a source file (a language with an import resolver)
//                        with no inbound import edge, unless it is a test file
//                        (fileMetrics.isTestPath), an entry point or a config
//                        file (classifyEntryPoint below).
//   unused_private       a non-exported function whose name occurs only once
//                        (its declaration) in its file's code, comments and
//                        strings masked out. `main` / `init`, dunder names,
//                        Rust `#[test]` functions and decorated Python
//                        functions are runtime- or framework-invoked and skipped.
//                        So are Rust functions inside a `#[cfg(test)]` inline
//                        module (test-only code).
//                        Rust (DEADC-006): a name in the string value of a
//                        `#[serde(…)]`, `#[clap(…)]` or `#[pyo3(…)]` key
//                        (default, skip_serializing_if, with, serialize_with,
//                        deserialize_with, getter, value_parser; a path's last
//                        segment) is a use. A function with visibility
//                        'package' (pub(crate), pub(super), pub(in …)) is
//                        crate-visible: a use in any other Rust file of its
//                        crate (the nearest Cargo.toml folder) counts.
//   test_only_use        production code only tests use (DEADC-003, epic 39
//                        §5.3). File level (symbol id NULL): a source file
//                        that would otherwise be an unimported_file candidate
//                        (not an entry point) whose inbound imports all come
//                        from test files. Export level: an export every
//                        importer reaching it (named, whole-module searched for
//                        the name, barrel-propagated, folder siblings) is a
//                        test file, and whose name occurs only once in its own
//                        file's code view. A file with the file-level finding
//                        gets no export-level ones. Exports reached by nothing
//                        stay unreferenced_export.
//
// Test code (DEADC-002, epic 39 §5.2): a file isTestPath accepts (test folders,
// fixtures under them, *.test.*, *_test.go, test_*.py, ...) gets no finding of
// any reason. Test files still count as importers of the code they import.
//
// Ruby (RUBY-006): unused_private and unimported_file only. Ruby dispatch is
// too dynamic (send, method_missing, DSLs, duck typing) for a public method or
// class with no caller to be called dead, so unreferenced_export is never
// reported. unused_private covers methods with raw_symbol.visibility
// 'private' whose name (without a trailing ? ! or =) occurs only once in the
// file's code view, not counting `private :name` / `private_class_method
// :name` arguments; initialize, method_missing, respond_to_missing? and the
// other hooks Ruby itself calls are skipped, as are top-level `def`s and
// constant lambdas (callable from anywhere). Ruby entry points for
// unimported_file: bin/ and exe/ executables, a gem's lib/<name>.rb,
// Gemfile / Rakefile / Guardfile-style files, *.gemspec, *.rake and config.ru.
//
// possible_dynamic_use is set on an unreferenced_export whose file is reached
// by a dynamic import or require, a `*` re-export, or a whole-module import —
// the cases where the name may well be used without being named. In a Rails
// app (RAILS-006) it is also set on a Ruby unused_private whose name a
// callback or validation in the app names (`before_action :x`,
// `after_create :y` in a concern's model, `validate :z`, `if: :ok?`): Rails
// calls it, so it is never "likely dead".
//
// Rails (RAILS-007, epic 31 FR-186), inside detected Rails app roots only
// (./imports/railsApps.js, from `paths` and `readText`; superclass chains from
// `typeRefs`): framework-invoked methods are never likely dead, so any
// finding on one has possible_dynamic_use = 1. They are public controller
// methods, helper_method targets, public app/helpers methods, `perform` of
// jobs and Sidekiq workers, mailer and channel methods, and the short list of
// framework hooks in railsFramework.js RAILS_FRAMEWORK_HOOKS (to_param,
// to_partial_path, to_model, to_key, model_name, as_json, serializable_hash,
// to_s); the rules are documented in ./railsFramework.js. An unimported
// file holding a controller, job, Sidekiq, mailer or channel class, or under
// app/helpers, is flagged the same way (the framework loads it), and a
// config/initializers/*.rb file is an entry point (never unimported_file).
//
// C and C++ (CCPP-007, epic 53 FR-261) have their own rules in
// ./deadCodeCFamily.js: unused_private for unused `static` functions and
// file-scope variables, unused anonymous-namespace functions and unused
// private methods, and unimported_file for headers no file includes. An
// exported function with no caller is never reported (it may be a library's
// API), and a .c / .cpp file is never an unimported_file.
//
// Vue / Svelte components (DEADC-009, epic 39 §5.8) are JS-family source
// files: their <script> imports are resolved like JS / TS ones. Extraction
// (../parse/sfc.js) gives each component a synthetic exported `variable`
// symbol named after the file; it is the module's default export, so a
// default import of the component references it. That symbol is never an
// unreferenced_export itself: a component nothing imports is one
// unimported_file. A component's code view is its <script> blocks masked as
// JS / TS plus its template and markup unmasked, so a `<script setup>` or
// Svelte binding the template uses (`@click="onSave"`, `{handle}`) is a use.
//
// Generated and vendored files (raw_blob.is_generated, a generated/vendored
// path, or a "generated, do not edit" header) and `.d.ts` declaration files
// produce no findings. Exports of a package.json entry file (main, module,
// bin, exports) are the package's public API and are not reported either.
//
// Convention-loaded files (QFP-001, epic 51 FR-249): a file classifyEntryPoint
// accepts (a convention folder such as __mocks__, scripts/, pages/ or api/, an
// entry file such as main, middleware or instrumentation, a framework
// file name, a config file or Go's package main) is loaded by its framework or
// tool rather than imported by name, so it gets no unreferenced_export and no
// export-level test_only_use finding. Module roots other code imports by name
// (index, lib, mod, __init__ outside a convention folder) are still checked.
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';
import { isTestPath } from './fileMetrics.js';
import { maskSource } from './smellLexer.js';
import { rustTestRegions } from './rustTestRegions.js';
import { SFC_LANGUAGES, componentName, sfcScriptSource } from '../parse/sfc.js';
import { IMPORT_RESOLVERS } from './imports/index.js';
import { mapBuiltToSource, packageSourceEntry, rootExports, stringLeaves } from './imports/javascript.js';
import { dirOf, isInNodeModules, joinPath, parseJsonc } from './imports/pathUtils.js';
import { detectRailsApps } from './imports/railsApps.js';
import { cFamilyDeadCode } from './deadCodeCFamily.js';
import { isRailsInitializerPath, railsFrameworkFiles, railsFrameworkInvoked } from './railsFramework.js';

export const DEAD_CODE_REASONS = Object.freeze(['unreferenced_export', 'unimported_file', 'unused_private', 'test_only_use']);

/**
 * Languages whose files take part in file- and export-level findings: those with an import resolver, and Ruby.
 * C and C++ resolve includes (CCPP-004) but have their own rules (CCPP-007, ./deadCodeCFamily.js: a .c file is
 * never included, and an exported function without a caller may be library API).
 */
const C_FAMILY = new Set(['c', 'cpp']);
const SOURCE_LANGUAGES = new Set([...Object.keys(IMPORT_RESOLVERS), 'ruby'].filter((l) => !C_FAMILY.has(l)));
/** Languages whose exports are never reported: dynamic dispatch makes "no caller" meaningless. */
const NO_EXPORT_FINDINGS = new Set(['ruby']);
const JS_FAMILY = new Set(['javascript', 'typescript', 'tsx', ...SFC_LANGUAGES]);
/** Files in one folder share a package / namespace and reference each other without imports. */
const FOLDER_SCOPED = new Set(['go', 'java', 'c_sharp']);
/** Symbol kinds that are a file's own exports; methods and nested members belong to their type. */
const EXPORT_KINDS = new Set(['function', 'class', 'interface', 'struct', 'enum', 'type', 'variable']);
/** Languages whose `module` symbols (C# namespaces, Rust inline mods) hold the file's importable items. */
const MODULE_SCOPED = new Set(['c_sharp', 'rust']);
/** Python has no export keyword: module-level assignments (loggers, app objects, settings) are state, not API. */
const PYTHON_EXPORT_KINDS = new Set(['function', 'class', 'type']);
/** Functions the runtime calls by name. */
const RUNTIME_NAMES = new Set(['main', 'init']);
const DECLARATION_FILE = /\.d\.[cm]?ts$/i;
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
const NO_NAMES = new Set();

const GENERATED_HEADER_LINES = 10;
const GENERATED_MARKERS = [/@generated\b/, /<auto-generated\b/i, /^\/\/ Code generated .* DO NOT EDIT\.$/m];

// --- Entry points and config files -----------------------------------------------

/** File stems (name without its last extension, lower-cased) that are run or loaded by name. */
export const ENTRY_STEMS = Object.freeze([
  'index', // folder entry (JS / TS)
  'main', // JS / TS / Go / Rust / Java / Python
  '__main__', // python -m package
  '__init__', // Python package marker, loaded with the package
  'server', // JS server entry
  'cli', // JS command-line entry
  'preload', // Electron preload script
  'middleware', // Next.js middleware.ts (root or src/)
  'instrumentation', // Next.js instrumentation.ts
  'program', // C# Program.cs
  'startup', // ASP.NET Startup.cs
  'lib', // Rust lib.rs
  'mod', // Rust mod.rs
  'build', // Rust build.rs
  'manage', // Django manage.py
  'wsgi', // Django / Flask WSGI entry
  'asgi', // Django / Starlette ASGI entry
  'urls', // Django URL conf, loaded by name from settings
  'apps', // Django app config, loaded by name
  'admin', // Django admin registration, autodiscovered
  'celery', // Celery app module, loaded by name
  'setup', // setup.py
  'conftest', // pytest, loaded by discovery
  'noxfile', // nox sessions
  'fabfile', // Fabric tasks
  'tasks', // Invoke tasks
  'locustfile', // Locust
  'doc', // Go doc.go
  'package-info', // Java
  'module-info', // Java
  'assemblyinfo', // C#
  'globalusings', // C#
  'usings', // C#
  'sw', // service worker
  'service-worker',
]);

/**
 * ENTRY_STEMS that name a module root other code imports by name (a JS / TS
 * folder index, a Rust crate or module root, a Python package). Unlike every
 * other classifyEntryPoint rule, the exports of such a file are still checked
 * unless a convention folder holds it (exportsLoadedByConvention).
 */
const MODULE_ROOT_STEMS = new Set(['index', 'lib', 'mod', '__init__']);

/** Folder names (any depth) whose files are entry points by convention. */
export const ENTRY_DIRS = Object.freeze({
  pages: 'file-system route (Next.js, Nuxt, Gatsby, Astro)',
  routes: 'file-system route (SvelteKit, Remix, Nuxt server)',
  layouts: 'Nuxt layout',
  middleware: 'Nuxt middleware',
  plugins: 'Nuxt plugin',
  api: 'API route / serverless function',
  cmd: 'Go command',
  bin: 'executable script',
  exe: 'executable script',
  scripts: 'script run directly',
  script: 'script run directly',
  tools: 'script run directly',
  migrations: 'migration loaded by name',
  migration: 'migration loaded by name',
  seeds: 'database seed loaded by name',
  seeders: 'database seed loaded by name',
  __mocks__: 'Jest manual mock',
  examples: 'example program',
  example: 'example program',
  benches: 'benchmark',
  benchmarks: 'benchmark',
  '.storybook': 'Storybook config',
  '.github': 'CI config',
  '.vscode': 'editor config',
});

/**
 * Whether a framework or tool loads `path` by convention, so its exports are
 * not imported by name (QFP-001, epic 51 FR-249). `label` is
 * classifyEntryPoint's result for it: every convention folder and entry-file
 * rule counts, except a MODULE_ROOT_STEMS file outside any ENTRY_DIRS folder.
 */
function exportsLoadedByConvention(path, label) {
  if (label === null) return false;
  if (!MODULE_ROOT_STEMS.has(stemOf(baseOf(path)))) return true;
  return segmentsOf(path).slice(0, -1).some((d) => ENTRY_DIRS[d.toLowerCase()]);
}

/** Next.js app-router special files, inside an `app` folder. */
const NEXT_APP_STEMS = new Set(['page', 'layout', 'route', 'loading', 'error', 'not-found', 'template', 'default', 'middleware', 'instrumentation', 'global-error']);

/** Base-name conventions (framework files identified by name). */
const ENTRY_NAME_PATTERNS = Object.freeze([
  [/^\+/, 'SvelteKit route file'],
  [/\.(stories|story)\.[^.]+$/i, 'Storybook story'],
  [/application\.java$/i, 'Spring Boot application'],
  [/\.(xaml|cshtml|razor|aspx|ascx|asax|master)\.cs$/i, 'C# code-behind'],
  [/^(global|globalusings|usings)\.cs$/i, 'C# global file'],
  [/^(Gemfile|Rakefile|Vagrantfile|Brewfile|Guardfile|Capfile)$|\.(rake|gemspec)$/, 'Ruby build / config file'],
]);

/** Tools whose config lives in a code file named after them (webpack.prod.js, next.config.mjs, jest.config.ts, ...). */
const TOOL_CONFIG_STEMS = new Set([
  'webpack', 'rollup', 'vite', 'vitest', 'jest', 'babel', 'karma', 'tailwind', 'postcss', 'playwright', 'cypress', 'eslint',
  'prettier', 'commitlint', 'stylelint', 'nuxt', 'next', 'svelte', 'astro', 'remix', 'metro', 'tsup', 'turbo', 'forge',
  'gulpfile', 'gruntfile', 'knexfile', 'ormconfig', 'drizzle', 'prisma', 'capacitor', 'electron-builder', 'electron', 'wdio',
  'nx', 'lerna', 'protractor', 'nightwatch', 'sequelize', 'ecosystem', 'release', 'renovate', 'settings', 'conf', 'config',
]);
const CONFIG_NAME_PATTERNS = Object.freeze([
  /\.(config|conf)\.[^.]+$/i, // vite.config.js, gunicorn.conf.py
  /^\.[\w-]+rc(\.[^.]+)?$/i, // .eslintrc.js, .babelrc
  /^(settings|conf|config|setup)\.py$/i,
]);

const GO_PACKAGE_MAIN = /^\s*package\s+main\b/m;

/** Ruby tool files loaded by name. */
const RUBY_TOOL_FILES = new Set(['gemfile', 'rakefile', 'guardfile', 'capfile', 'vagrantfile', 'brewfile', 'podfile', 'fastfile', 'dangerfile', 'berksfile', 'thorfile']);
const RUBY_EXTENSIONS = /\.(rb|rake|gemspec|ru)$/i;

/** The Ruby convention that makes `path` an entry point, or null. */
function rubyEntryPoint(path, language) {
  const base = baseOf(path);
  const tool = RUBY_TOOL_FILES.has(base.toLowerCase());
  if (language !== 'ruby' && !RUBY_EXTENSIONS.test(base) && !tool) return null;
  if (tool) return 'Ruby tool file';
  if (/\.gemspec$/i.test(base)) return 'gemspec';
  if (/\.rake$/i.test(base)) return 'Rake task file';
  if (/\.ru$/i.test(base)) return 'Rack config';
  const segs = segmentsOf(path);
  if (segs.length > 1 && (segs[0] === 'bin' || segs[0] === 'exe')) return 'Ruby executable';
  if (segs.length === 2 && segs[0] === 'lib' && /\.rb$/i.test(base)) return 'gem entry file';
  return null;
}

function baseOf(p) {
  return p.slice(p.lastIndexOf('/') + 1);
}
function stemOf(base) {
  return base.replace(/\.[^.]+$/, '').toLowerCase();
}
function segmentsOf(p) {
  return p.split('/').filter(Boolean);
}

/**
 * The convention that makes `path` an entry point, config file or ambient
 * declaration file (a file nothing needs to import), or null. The content is
 * only consulted for Go's `package main`; the language for Ruby's
 * conventions (also applied to .rb / .rake / .gemspec / .ru paths).
 *
 * @param {string} path
 * @param {{content?: string|null, packageEntries?: Set<string>, language?: string|null}} ctx
 * @returns {string|null}
 */
export function classifyEntryPoint(path, { content = null, packageEntries, language = null } = {}) {
  if (packageEntries?.has(path)) return 'package.json entry';
  const base = baseOf(path);
  const stem = stemOf(base);
  if (DECLARATION_FILE.test(base)) return 'declaration file';
  if (CONFIG_NAME_PATTERNS.some((re) => re.test(base)) || TOOL_CONFIG_STEMS.has(base.split('.')[0].toLowerCase())) return 'config file';
  if (ENTRY_STEMS.includes(stem)) return 'index/main file';
  for (const [re, label] of ENTRY_NAME_PATTERNS) if (re.test(base)) return label;
  const dirs = segmentsOf(path).slice(0, -1);
  for (const d of dirs) {
    const label = ENTRY_DIRS[d.toLowerCase()];
    if (label) return label;
  }
  if (dirs.some((d) => d === 'app') && NEXT_APP_STEMS.has(stem)) return 'Next.js app-router file';
  if (path.endsWith('.go') && typeof content === 'string' && GO_PACKAGE_MAIN.test(content)) return 'Go main package';
  return rubyEntryPoint(path, language);
}

const ENTRY_EXTENSIONS = ['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts', '.d.ts'];

/** The repo file a package.json entry value refers to, or null. */
function probeEntry(base, paths) {
  if (base === null || base === '' || base.includes('*')) return null;
  if (paths.has(base)) return base;
  for (const ext of ENTRY_EXTENSIONS) if (paths.has(base + ext)) return base + ext;
  for (const ext of ENTRY_EXTENSIONS) if (paths.has(`${base}/index${ext}`)) return `${base}/index${ext}`;
  return null;
}

/**
 * Every string value, at any depth, of the manifest fields that name entry
 * files: `root` names the package itself (main, module, types, typings, a
 * string browser, the root exports), `other` the rest (bin, a browser map,
 * exports subpaths).
 */
function entrySpecifiers(pkg) {
  const exp = pkg.exports;
  const rootExp = rootExports(exp);
  const subpaths = rootExp === exp ? [] : Object.entries(exp).filter(([k]) => k !== '.').map(([, v]) => v);
  const browser = typeof pkg.browser === 'string' ? pkg.browser : null;
  return {
    root: stringLeaves([pkg.main, pkg.module, pkg.types, pkg.typings, browser, rootExp]),
    other: stringLeaves([pkg.bin, browser === null ? pkg.browser : null, subpaths]),
  };
}

/**
 * Repo files named by any package.json's main, module, browser, bin, exports,
 * types or typings (strings or nested objects), resolved like Node would.
 * A target not in the tree (an uncommitted dist/ build, DEADC-007) maps to
 * the source: for the package root, its source entry (packageSourceEntry:
 * `source`, the path mapped from dist|build|lib|out to src, src/index.*);
 * for other targets, the path mapped to src.
 *
 * @param {{paths: Iterable<string>, readText: (p: string) => string|null}} args
 * @returns {Set<string>}
 */
export function packageEntryPoints({ paths, readText }) {
  const pathSet = paths instanceof Set ? paths : new Set(paths);
  const out = new Set();
  for (const p of pathSet) {
    if (!(p === 'package.json' || p.endsWith('/package.json')) || isInNodeModules(p)) continue;
    const pkg = parseJsonc(readText(p));
    if (!pkg || typeof pkg !== 'object') continue;
    const dir = dirOf(p);
    const { root, other } = entrySpecifiers(pkg);
    for (const spec of root) {
      const hit = probeEntry(joinPath(dir, spec), pathSet) ?? (spec.includes('*') ? null : packageSourceEntry(dir, pkg, [spec], pathSet));
      if (hit) out.add(hit);
    }
    for (const spec of other) {
      const hit = probeEntry(joinPath(dir, spec), pathSet) ?? mapBuiltToSource(dir, spec, pathSet);
      if (hit) out.add(hit);
    }
  }
  return out;
}

// --- Text heuristics -----------------------------------------------------------------

/**
 * The code view of a Vue / Svelte component: its <script> blocks masked as JS /
 * TS (comments and strings blanked), everything else (template, markup, style)
 * kept as written, so names the template uses count. Same length as `text`.
 */
function sfcCodeView(text) {
  const src = sfcScriptSource(text);
  if (!src) return text;
  const masked = maskSource(src.text, src.language)?.code ?? src.text;
  let out = '';
  let pos = 0;
  for (const b of src.blocks) {
    out += text.slice(pos, b.start) + masked.slice(b.start, b.end);
    pos = b.end;
  }
  return out + text.slice(pos);
}

/** The synthetic default-export symbol extraction gives a component (../parse/sfc.js applySfcSymbols). */
function isSfcComponentSymbol(s, path) {
  return s.kind === 'variable' && (s.startLine ?? 1) === 1 && s.name === componentName([path]);
}

function hasGeneratedHeader(text) {
  const head = text.split('\n', GENERATED_HEADER_LINES).join('\n');
  return GENERATED_MARKERS.some((re) => re.test(head));
}

/** The name declared as a JS / TS file's default export, or null (anonymous or an expression). */
function defaultExportName(code) {
  let m = /\bexport\s+default\s+(?:async\s+)?(?:function\s*\*?|class)\s+([A-Za-z_$][\w$]*)/.exec(code);
  if (m) return m[1];
  m = /\bexport\s*\{[^}]*?\b([A-Za-z_$][\w$]*)\s+as\s+default\b/.exec(code);
  if (m) return m[1];
  m = /\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*(?:;|$)/m.exec(code);
  if (m && !['function', 'class', 'async', 'new', 'await', 'void', 'typeof'].includes(m[1])) return m[1];
  return null;
}

/**
 * Specifiers a JS / TS file re-exports wholesale (`export * from 's'`,
 * `export * as ns from 's'`, and TypeScript's `export type * from 's'`).
 */
function starReexportSpecifiers(code) {
  const out = new Set();
  for (const m of code.matchAll(/\bexport\s*(?:\btype\s+)?\*\s*(?:as\s+[\w$]+\s*)?from\s*(['"])([^'"\n]+)\1/g)) out.add(m[2]);
  return out;
}

/** Rust `use` / Java `import` paths name their item last; the module name or `*` means the whole module. */
function lastSegmentOf(specifier, language) {
  if (language === 'rust') return specifier.split('::').pop() ?? null;
  if (language === 'java') return specifier.split('.').pop() ?? null;
  return null;
}

/** Attributes directly above a Rust function (`#[test]`, `#[bench]`, `#[tokio::test]`) mean the harness calls it. */
function hasTestAttribute(lines, startLine) {
  for (let i = startLine - 2; i >= 0; i--) {
    const line = lines[i].trim();
    if (line === '' || line.startsWith('//')) continue;
    if (!line.startsWith('#[')) return false;
    if (/\b(test|bench)\b/.test(line)) return true;
  }
  return false;
}

/** `#[serde(…)]`, `#[clap(…)]`, `#[pyo3(…)]` attributes; the body may span lines. */
const RUST_NAMING_ATTRIBUTE = /#\[\s*(?:serde|clap|pyo3)\s*\(([^\]]*)\)\s*\]/g;
/** Keys of those attributes whose string value names a function (or a path ending in one). */
const RUST_NAMING_KEY = /\b(?:default|skip_serializing_if|with|serialize_with|deserialize_with|getter|value_parser)\s*=\s*"([^"]*)"/g;

/** Function names (a path's last segment) in the string values of a Rust file's serde-style attributes. */
function rustAttributeNames(text) {
  const out = new Set();
  for (const attr of text.matchAll(RUST_NAMING_ATTRIBUTE)) {
    for (const m of attr[1].matchAll(RUST_NAMING_KEY)) {
      const name = m[1].trim().split('::').pop();
      if (name) out.add(name);
    }
  }
  return out;
}

/** A Python decorator directly above a function registers it with something (routes, fixtures, signals). */
function isDecorated(lines, startLine) {
  for (let i = startLine - 2; i >= 0; i--) {
    const line = lines[i].trim();
    if (line === '' || line.startsWith('#')) continue;
    return line.startsWith('@');
  }
  return false;
}

/** Methods Ruby itself calls (object lifecycle, reflection hooks, conversions, marshalling). */
const RUBY_RUNTIME_METHODS = new Set([
  'initialize', 'initialize_copy', 'initialize_clone', 'initialize_dup', 'method_missing', 'respond_to_missing?',
  'inherited', 'included', 'extended', 'prepended', 'method_added', 'method_removed', 'singleton_method_added',
  'const_missing', 'coerce', 'to_s', 'to_str', 'to_ary', 'to_hash', 'to_proc', 'inspect', 'hash', 'eql?', 'each',
  'marshal_dump', 'marshal_load', '_dump', '_load', 'encode_with', 'init_with',
]);
const RUBY_METHOD_NAME = /^[A-Za-z_]\w*[?!=]?$/;
/** Visibility calls listing method names as symbols: `private :a, :b`. */
const RUBY_VISIBILITY_CALL = /^[ \t]*(?:private|protected|public|private_class_method|public_class_method|module_function)[ \t(]+(:[A-Za-z_]\w*[?!=]?(?:[ \t]*,[ \t]*:[A-Za-z_]\w*[?!=]?)*)/gm;

/** Name (without ? ! =) → how often it is listed in a visibility call; those mentions are not uses. */
function rubyVisibilityMentions(code) {
  const counts = new Map();
  for (const m of code.matchAll(RUBY_VISIBILITY_CALL)) {
    for (const sym of m[1].split(',')) {
      const name = sym.trim().slice(1).replace(/[?!=]$/, '');
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  }
  return counts;
}

// --- Same-file use (DEADC-004) ------------------------------------------------------------

const JS_KEYWORDS = new Set(['as', 'type', 'default', 'typeof', 'from']);
const BARE_IDENTIFIER = /^(?:\.\.\.)?\s*([A-Za-z_$][\w$]*)$/;
const KEY_VALUE_ENTRY = /^([A-Za-z_$][\w$]*)\s*:\s*([A-Za-z_$][\w$]*)$/;
const KEY_ENTRY = /^([A-Za-z_$][\w$]*)\s*:/;

/** The text between the bracket at `open` and its match, or null when unbalanced. */
function bracketBody(code, open) {
  const pairs = { '{': '}', '[': ']', '(': ')' };
  const stack = [];
  for (let i = open; i < code.length; i++) {
    const c = code[i];
    if (pairs[c]) stack.push(pairs[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return code.slice(open + 1, i);
    }
  }
  return null;
}

/** `body` split at its top-level commas. */
function topLevelEntries(body) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth--;
    else if (c === ',' && depth === 0) {
      out.push(body.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(body.slice(start).trim());
  return out.filter(Boolean);
}

/**
 * Identifier occurrences in a file's code view that only publish a name and so
 * are not uses of it: JS / TS `export { a, b as c }` lists, `export default a`,
 * `module.exports = a`, the plain `name` / `key: name` entries of
 * `module.exports = { … }` (and the keys of other entries; their values are
 * code), `exports.a = a` / `module.exports.a = a`, and Python `__all__`.
 *
 * @param {string} code  the masked code view
 * @param {string|null} language
 * @returns {Map<string, number>}
 */
export function exportMentionCounts(code, language) {
  const counts = new Map();
  const add = (name) => {
    if (name && !JS_KEYWORDS.has(name)) counts.set(name, (counts.get(name) ?? 0) + 1);
  };
  const addAll = (text) => {
    for (const m of text.matchAll(IDENTIFIER)) add(m[0]);
  };
  if (JS_FAMILY.has(language)) {
    for (const m of code.matchAll(/\bexport\s+(?:type\s+)?\{([^}]*)\}/g)) addAll(m[1]);
    for (const m of code.matchAll(/\bexport\s+default\s+([A-Za-z_$][\w$]*)\s*(?=;|$)/gm)) {
      if (!['function', 'class', 'async', 'new', 'await', 'void', 'typeof'].includes(m[1])) add(m[1]);
    }
    for (const m of code.matchAll(/\b(?:module\s*\.\s*)?exports\s*\.\s*([A-Za-z_$][\w$]*)\s*=(?!=)\s*(?:([A-Za-z_$][\w$]*)\s*(?=[;\n]|$))?/gm)) {
      add(m[1]);
      add(m[2]);
    }
    for (const m of code.matchAll(/\bmodule\s*\.\s*exports\s*=(?!=)\s*/g)) {
      const at = m.index + m[0].length;
      if (code[at] !== '{') {
        const id = /^([A-Za-z_$][\w$]*)\s*(?=;|$)/m.exec(code.slice(at));
        if (id) add(id[1]);
        continue;
      }
      const body = bracketBody(code, at);
      if (body === null) continue;
      for (const entry of topLevelEntries(body)) {
        let e;
        if ((e = BARE_IDENTIFIER.exec(entry))) add(e[1]);
        else if ((e = KEY_VALUE_ENTRY.exec(entry))) {
          add(e[1]);
          add(e[2]);
        } else if ((e = KEY_ENTRY.exec(entry))) add(e[1]);
      }
    }
  } else if (language === 'python') {
    for (const m of code.matchAll(/^__all__\s*(?:\+?=\s*|\.\s*extend\s*\(\s*)(?=[[(])/gm)) {
      const body = bracketBody(code, m.index + m[0].length);
      if (body !== null) addAll(body);
    }
  }
  return counts;
}

// --- Detection ----------------------------------------------------------------------------

/**
 * Finds the likely dead code of one commit.
 *
 * @param {object} args
 * @param {Array<{path: string, language: string|null, content: string|null|undefined, isGenerated?: number|boolean}>} args.files
 *        the analysed (non-binary) files
 * @param {Array<{id: number, path: string, kind: string, name: string, qualifiedName?: string|null, parentId: number|null,
 *                isExported: number|boolean, startLine?: number, visibility?: string|null}>} args.symbols
 *        raw_symbol rows joined to their path (visibility: Ruby's unused_private)
 * @param {Array<{fromPath: string, toPath: string, kind: string, importedNames: string[]|null, specifier: string}>} args.resolutions
 *        resolveImportEdges' per-import resolutions
 * @param {Iterable<string>} args.paths   every path in the commit's tree (package.json and Rails app discovery)
 * @param {(path: string) => string|null} args.readText
 * @param {(path: string) => Set<string>} [args.callbackNamesOf]  Ruby method names Rails callbacks and
 *        validations name in the file's app (railsCallbacks.js railsCallbackMethodNames, RAILS-006)
 * @param {Array<{symbolId: number, kind: string, targetName: string}>} [args.typeRefs]
 *        raw_type_ref rows of the commit's symbols (Rails superclass chains)
 * @returns {Array<{path: string, symbolId: number|null, reason: string, possibleDynamicUse: 0|1}>}
 *          sorted by path, reason, symbol id
 */
export function detectDeadCode({
  files,
  symbols = [],
  resolutions = [],
  paths = [],
  readText = () => null,
  callbackNamesOf = () => NO_NAMES,
  typeRefs = [],
}) {
  paths = [...paths];
  const byPath = new Map(files.map((f) => [f.path, f]));
  const symbolById = new Map(symbols.map((s) => [s.id, s]));
  const symbolsByPath = new Map();
  for (const s of symbols) {
    if (!symbolsByPath.has(s.path)) symbolsByPath.set(s.path, []);
    symbolsByPath.get(s.path).push(s);
  }
  const packageEntries = packageEntryPoints({ paths, readText });
  const railsApps = files.some((f) => f.language === 'ruby') ? detectRailsApps({ paths, readText }) : [];
  const rails = { apps: railsApps, symbols, typeRefs };
  const railsInvoked = railsApps.length > 0 ? railsFrameworkInvoked({ ...rails, readText: (p) => byPath.get(p)?.content ?? readText(p) }) : new Set();
  const railsFiles = railsApps.length > 0 ? railsFrameworkFiles(rails) : new Set();

  // Lazily computed per-file views.
  const codeCache = new Map(); // path → masked code view (or the raw text)
  const codeOf = (path) => {
    if (!codeCache.has(path)) {
      const f = byPath.get(path);
      const text = typeof f?.content === 'string' ? f.content : '';
      const view = SFC_LANGUAGES.has(f?.language) ? sfcCodeView(text) : maskSource(text, f?.language)?.code;
      codeCache.set(path, view ?? text);
    }
    return codeCache.get(path);
  };
  const identifierCache = new Map(); // path → Map<name, count>
  const identifiersOf = (path) => {
    if (!identifierCache.has(path)) {
      const counts = new Map();
      for (const m of codeOf(path).matchAll(IDENTIFIER)) counts.set(m[0], (counts.get(m[0]) ?? 0) + 1);
      identifierCache.set(path, counts);
    }
    return identifierCache.get(path);
  };
  // Same-file use (DEADC-004): the name occurs in the file's code view more often
  // than the file declares it (every raw_symbol of that name, so a Java / C#
  // constructor is not a use of its class) plus the mentions that only publish it.
  const mentionCache = new Map(); // path → { mentions: Map<name, count>, declared: Map<name, count> }
  const usedInOwnFile = (f, name) => {
    if (!mentionCache.has(f.path)) {
      const declared = new Map();
      for (const s of symbolsByPath.get(f.path) ?? []) declared.set(s.name, (declared.get(s.name) ?? 0) + 1);
      mentionCache.set(f.path, { mentions: exportMentionCounts(codeOf(f.path), f.language), declared });
    }
    const { mentions, declared } = mentionCache.get(f.path);
    return (identifiersOf(f.path).get(name) ?? 0) - (mentions.get(name) ?? 0) > Math.max(1, declared.get(name) ?? 0);
  };
  const skipFile = (f) =>
    Boolean(f.isGenerated) || isGeneratedPath(f.path) || DECLARATION_FILE.test(f.path) || (typeof f.content === 'string' && hasGeneratedHeader(f.content));
  const isTopLevel = (s, language) => {
    for (let p = s.parentId === null || s.parentId === undefined ? null : symbolById.get(s.parentId); p; p = symbolById.get(p.parentId)) {
      if (p.kind !== 'module' || !MODULE_SCOPED.has(language)) return false;
      if (p.parentId === null || p.parentId === undefined) break;
    }
    return true;
  };
  /** A Rust symbol nested (at any depth) in an inline module marked `#[cfg(test)]` (rustTestRegions). */
  const testRegionCache = new Map(); // path → [{startLine, endLine}]
  const inCfgTestModule = (f, s) => {
    if (!testRegionCache.has(f.path)) testRegionCache.set(f.path, rustTestRegions(typeof f.content === 'string' ? f.content : ''));
    const line = s.startLine ?? 1;
    return testRegionCache.get(f.path).some((r) => r.startLine <= line && line <= r.endLine);
  };
  const exportsOf = (f) => {
    const kinds = f.language === 'python' ? PYTHON_EXPORT_KINDS : EXPORT_KINDS;
    return (symbolsByPath.get(f.path) ?? []).filter((s) => s.isExported && kinds.has(s.kind) && isTopLevel(s, f.language));
  };

  // Inbound imports per target file.
  const inbound = new Map(); // toPath → { namedBy: Map<name, Set<from>>, whole: Set<from>, dynamic, reexporters: Set<from> }
  const inboundOf = (to) => {
    if (!inbound.has(to)) inbound.set(to, { namedBy: new Map(), whole: new Set(), dynamic: false, reexporters: new Set() });
    return inbound.get(to);
  };
  const starCache = new Map();
  const reexportsStar = (from, specifier) => {
    const f = byPath.get(from);
    if (!f) return false;
    if (JS_FAMILY.has(f.language)) {
      // On the raw text: the code view blanks string literals, specifiers included.
      if (!starCache.has(from)) starCache.set(from, starReexportSpecifiers(typeof f.content === 'string' ? f.content : ''));
      return starCache.get(from).has(specifier);
    }
    // Python: `from .x import *` inside a package __init__ republishes x's names.
    return f.language === 'python' && /^__init__\.pyi?$/.test(baseOf(from)) && /^\.?[\w.]*$/.test(specifier);
  };
  for (const r of resolutions) {
    if (r.fromPath === r.toPath) continue;
    const t = inboundOf(r.toPath);
    if (r.kind === 'dynamic' || r.kind === 'require') {
      t.dynamic = true;
      t.whole.add(r.fromPath);
      continue;
    }
    let names = Array.isArray(r.importedNames) && r.importedNames.length > 0 ? r.importedNames : null;
    if (names === null) {
      const last = lastSegmentOf(String(r.specifier ?? ''), byPath.get(r.fromPath)?.language);
      if (last && !['*', 'self', 'super', 'crate'].includes(last)) names = [last];
    }
    if (names === null) {
      t.whole.add(r.fromPath);
      if (reexportsStar(r.fromPath, String(r.specifier ?? ''))) t.reexporters.add(r.fromPath);
      continue;
    }
    for (const n of names) {
      if (!t.namedBy.has(n)) t.namedBy.set(n, new Set());
      t.namedBy.get(n).add(r.fromPath);
    }
  }
  // A `*` re-export passes its own importers down to the file it republishes.
  const effectiveCache = new Map();
  const effectiveInbound = (to, visiting = new Set()) => {
    if (effectiveCache.has(to)) return effectiveCache.get(to);
    const own = inboundOf(to);
    const eff = { namedBy: new Map(own.namedBy), whole: new Set(own.whole), dynamic: own.dynamic, viaStar: own.reexporters.size > 0 };
    visiting.add(to);
    for (const barrel of own.reexporters) {
      if (visiting.has(barrel)) continue;
      const up = effectiveInbound(barrel, visiting);
      for (const [n, froms] of up.namedBy) {
        if (!eff.namedBy.has(n)) eff.namedBy.set(n, new Set());
        for (const f of froms) eff.namedBy.get(n).add(f);
      }
      for (const f of up.whole) eff.whole.add(f);
      eff.dynamic = eff.dynamic || up.dynamic;
    }
    visiting.delete(to);
    effectiveCache.set(to, eff);
    return eff;
  };
  /** Files with a resolved import of `to` (named or whole-module), not through barrels. */
  const directImportersOf = (to) => {
    const inb = inbound.get(to);
    const out = new Set(inb?.whole ?? []);
    for (const froms of inb?.namedBy.values() ?? []) for (const from of froms) out.add(from);
    return out;
  };
  const siblingsOf = (f) => {
    if (!FOLDER_SCOPED.has(f.language)) return [];
    const dir = dirOf(f.path);
    return files.filter((o) => o !== f && o.language === f.language && dirOf(o.path) === dir).map((o) => o.path);
  };

  // Rust crates (DEADC-006): each Rust file belongs to the crate of its nearest
  // Cargo.toml (or a repo-wide crate when there is none). Restricted-visibility
  // items are visible across the crate, so a use in any of its files counts.
  const cargoDirs = new Set(paths.filter((p) => p === 'Cargo.toml' || p.endsWith('/Cargo.toml')).map(dirOf));
  const crateOf = (path) => {
    for (let d = dirOf(path); ; d = dirOf(d)) {
      if (cargoDirs.has(d)) return d;
      if (d === '') return null;
    }
  };
  const rustCrates = new Map(); // crate dir | null → paths of its Rust files
  for (const f of files) {
    if (f.language !== 'rust' || skipFile(f)) continue;
    const c = crateOf(f.path);
    if (!rustCrates.has(c)) rustCrates.set(c, []);
    rustCrates.get(c).push(f.path);
  }
  const attributeNamesCache = new Map(); // path → Set<name>
  const attributeNamesOf = (path) => {
    if (!attributeNamesCache.has(path)) {
      const content = byPath.get(path)?.content;
      attributeNamesCache.set(path, rustAttributeNames(typeof content === 'string' ? content : ''));
    }
    return attributeNamesCache.get(path);
  };
  /** A pub(crate) / pub(super) / pub(in …) function's name is used in another file of its crate, as code or an attribute name. */
  const usedInCrate = (path, name) =>
    (rustCrates.get(crateOf(path)) ?? []).some((p) => p !== path && ((identifiersOf(p).get(name) ?? 0) > 0 || attributeNamesOf(p).has(name)));

  // C and C++ (CCPP-007): their own rules, see ./deadCodeCFamily.js.
  const cFiles = files.filter((f) => C_FAMILY.has(f.language));
  const findings = cFiles.length === 0 ? [] : cFamilyDeadCode({
    files: cFiles.filter((f) => !skipFile(f) && !isTestPath(f.path)),
    allFiles: cFiles,
    symbols,
    resolutions,
    codeOf,
    entryPointOf: (p) => classifyEntryPoint(p, { packageEntries }),
  });
  for (const f of files) {
    if (skipFile(f) || C_FAMILY.has(f.language)) continue;
    const isSource = SOURCE_LANGUAGES.has(f.language);
    const syms = symbolsByPath.get(f.path) ?? [];
    // Test files and fixtures (DEADC-002) are not production code: no symbol-level
    // findings. They stay importers: their resolutions above still count.
    const isTest = isTestPath(f.path);

    // A file a framework or tool loads by convention (QFP-001, FR-249).
    const entryPoint = isSource && !isTest ? classifyEntryPoint(f.path, { content: f.content, packageEntries, language: f.language }) : null;
    const conventionLoaded = exportsLoadedByConvention(f.path, entryPoint);

    // unimported_file / file-level test_only_use
    let testOnlyFile = false;
    if (
      isSource &&
      !isTest &&
      entryPoint === null &&
      !(f.language === 'ruby' && isRailsInitializerPath(f.path, railsApps))
    ) {
      const importers = directImportersOf(f.path);
      const possibleDynamicUse = railsFiles.has(f.path) ? 1 : 0;
      if (importers.size === 0) {
        findings.push({ path: f.path, symbolId: null, reason: 'unimported_file', possibleDynamicUse });
      } else if ([...importers].every(isTestPath)) {
        testOnlyFile = true;
        findings.push({ path: f.path, symbolId: null, reason: 'test_only_use', possibleDynamicUse });
      }
    }

    // unreferenced_export / export-level test_only_use
    if (isSource && !isTest && !NO_EXPORT_FINDINGS.has(f.language) && !conventionLoaded && !packageEntries.has(f.path)) {
      const exports = exportsOf(f);
      if (exports.length > 0) {
        const inb = effectiveInbound(f.path);
        const exportNames = new Set(exports.map((s) => s.name));
        const namedImporters = new Map(); // export name → files naming it
        const nameImporter = (n, froms) => {
          if (!namedImporters.has(n)) namedImporters.set(n, new Set());
          for (const from of froms) namedImporters.get(n).add(from);
        };
        const wholeImporters = new Set(inb.whole);
        let unknownName = false;
        for (const [n, froms] of inb.namedBy) {
          if (exportNames.has(n)) nameImporter(n, froms);
          else if (n === 'default' && JS_FAMILY.has(f.language)) {
            // A component's default export is the component itself.
            const d = SFC_LANGUAGES.has(f.language) ? componentName([f.path]) : defaultExportName(codeOf(f.path));
            if (d && exportNames.has(d)) nameImporter(d, froms);
            else for (const from of froms) wholeImporters.add(from);
          } else {
            // The module's own name (Python `from . import m`), a nested type or an
            // alias this detector does not understand: search the importer's text.
            unknownName = true;
            for (const from of froms) wholeImporters.add(from);
          }
        }
        const flag = inb.dynamic || inb.whole.size > 0 || inb.viaStar || unknownName ? 1 : 0;
        const searchIn = [...wholeImporters, ...siblingsOf(f)];
        for (const s of exports) {
          if (SFC_LANGUAGES.has(f.language) && isSfcComponentSymbol(s, f.path)) continue;
          const reachedBy = [...(namedImporters.get(s.name) ?? []), ...searchIn.filter((p) => identifiersOf(p).has(s.name))];
          if (reachedBy.length === 0) {
            if (usedInOwnFile(f, s.name)) continue;
            findings.push({ path: f.path, symbolId: s.id, reason: 'unreferenced_export', possibleDynamicUse: flag });
          } else if (!testOnlyFile && reachedBy.every(isTestPath) && (identifiersOf(f.path).get(s.name) ?? 0) <= 1) {
            findings.push({ path: f.path, symbolId: s.id, reason: 'test_only_use', possibleDynamicUse: flag });
          }
        }
      }
    }

    // unused_private
    if (isTest) continue;
    if (f.language === 'ruby') {
      let mentions = null;
      for (const s of syms) {
        if (s.kind !== 'method' || s.visibility !== 'private') continue;
        if (RUBY_RUNTIME_METHODS.has(s.name) || !RUBY_METHOD_NAME.test(s.name)) continue;
        const base = s.name.replace(/[?!=]$/, '');
        mentions ??= rubyVisibilityMentions(codeOf(f.path));
        if ((identifiersOf(f.path).get(base) ?? 0) - (mentions.get(base) ?? 0) > 1) continue;
        const named = callbackNamesOf(f.path).has(s.name) || railsInvoked.has(s.id) ? 1 : 0;
        findings.push({ path: f.path, symbolId: s.id, reason: 'unused_private', possibleDynamicUse: named });
      }
      continue;
    }
    const lines = typeof f.content === 'string' ? f.content.split('\n') : [];
    for (const s of syms) {
      if (s.kind !== 'function' || s.isExported) continue;
      if (RUNTIME_NAMES.has(s.name) || /^__.*__$/.test(s.name)) continue;
      const startLine = s.startLine ?? 1;
      if (f.language === 'rust' && (hasTestAttribute(lines, startLine) || inCfgTestModule(f, s))) continue;
      if (f.language === 'python' && isDecorated(lines, startLine)) continue;
      if ((identifiersOf(f.path).get(s.name) ?? 0) > 1) continue;
      if (f.language === 'rust' && attributeNamesOf(f.path).has(s.name)) continue;
      if (f.language === 'rust' && s.visibility === 'package' && usedInCrate(f.path, s.name)) continue;
      findings.push({ path: f.path, symbolId: s.id, reason: 'unused_private', possibleDynamicUse: 0 });
    }
  }

  findings.sort((a, b) => cmp(a.path, b.path) || cmp(a.reason, b.reason) || (a.symbolId ?? -1) - (b.symbolId ?? -1));
  return findings;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
