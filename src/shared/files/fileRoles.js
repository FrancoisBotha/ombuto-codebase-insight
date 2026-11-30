// File roles (epic 48 FR-234): one role per analysed file, so structure
// signals (module graph, co-change, hidden coupling) can tell code from
// lockfiles, manifests, snapshots, docs, config and data. Pure, no I/O.
//
// Order of tests; a file gets the first role that matches:
//   generated  the isGenerated flag (raw_file.is_generated); the path alone
//              does not make a file generated here
//   lockfile   a LOCKFILE_NAMES base name (fileHeuristics.js)
//   snapshot   a *.snap file, or anything under a __snapshots__/ folder
//   test       a path isTestPath accepts, or a __mocks__ / __fixtures__ /
//              fixtures / testdata folder anywhere in the path
//   manifest   a package manifest (MANIFEST_NAMES, *.csproj and friends)
//   source     a programming language (testMapping SOURCE_LANGUAGES); the
//              language is the one given, else the one of the path
//   docs       markdown, text, reStructuredText, AsciiDoc
//   config     json, yaml, toml, ini, xml, or a dotfile / dot-folder file
//   data       everything else (a .cmap, an extension-less data file, images)
import { LOCKFILE_NAMES } from './fileHeuristics.js';
import { languageForPath } from './languageByExtension.js';
import { isTestPath } from '../../worker/transform/fileMetrics.js';
import { SOURCE_LANGUAGES } from '../../worker/transform/testMapping.js';

/** Every role fileRole returns, in the order the tests run. */
export const FILE_ROLES = Object.freeze([
  'generated',
  'lockfile',
  'snapshot',
  'test',
  'manifest',
  'source',
  'docs',
  'config',
  'data',
]);

/** Folder names (any depth, case-insensitive) that hold test support files. */
export const TEST_SUPPORT_DIRS = Object.freeze(['__mocks__', '__fixtures__', 'fixtures', 'testdata']);

/** Exact package-manifest base names, in any folder. */
export const MANIFEST_NAMES = Object.freeze([
  'package.json',
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
  'requirements.txt',
  'Pipfile',
  'Gemfile',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'composer.json',
  'pubspec.yaml',
]);

/** Package-manifest extensions (.NET project files). */
const MANIFEST_EXTENSIONS = Object.freeze(['.csproj', '.fsproj', '.vbproj']);

const DOCS_EXTENSIONS = Object.freeze(['.md', '.markdown', '.mdx', '.txt', '.text', '.rst', '.adoc', '.asciidoc']);

const CONFIG_EXTENSIONS = Object.freeze([
  '.json',
  '.jsonc',
  '.json5',
  '.yml',
  '.yaml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.properties',
  '.xml',
]);

function segmentsOf(filePath) {
  return filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '' && s !== '.');
}

/**
 * True when the path is test code by the FR-234 `test` role rule: a path
 * isTestPath accepts, or a TEST_SUPPORT_DIRS folder (any depth,
 * case-insensitive) in the path. Shared, so the dependency check leaves out
 * the lockfiles of test code by the same rule (DEPFX-001, epic 52 FR-257).
 *
 * @param {string} path  repo-relative path, forward or back slashes
 * @returns {boolean}
 */
export function isTestCodePath(path) {
  if (typeof path !== 'string' || path === '') return false;
  if (isTestPath(path)) return true;
  return segmentsOf(path)
    .slice(0, -1)
    .some((d) => TEST_SUPPORT_DIRS.includes(d.toLowerCase()));
}

/** Lower-case last extension with the dot, or '' (a dot-file alone has none). */
function extensionOf(base) {
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

/**
 * The role of one file: the first FR-234 test that matches.
 *
 * @param {{path?: string, language?: string|null, isGenerated?: boolean|number}} file
 * @returns {'generated'|'lockfile'|'snapshot'|'test'|'manifest'|'source'|'docs'|'config'|'data'}
 */
export function fileRole({ path, language, isGenerated } = {}) {
  if (isGenerated) return 'generated';
  if (typeof path !== 'string' || path === '') return 'data';
  const segments = segmentsOf(path);
  if (segments.length === 0) return 'data';
  const base = segments.at(-1);
  const dirs = segments.slice(0, -1);
  const ext = extensionOf(base);

  if (LOCKFILE_NAMES.includes(base)) return 'lockfile';
  if (ext === '.snap' || dirs.includes('__snapshots__')) return 'snapshot';
  if (isTestCodePath(path)) return 'test';
  if (MANIFEST_NAMES.includes(base) || MANIFEST_EXTENSIONS.includes(ext)) return 'manifest';
  if (SOURCE_LANGUAGES.includes(language ?? languageForPath(path))) return 'source';
  if (DOCS_EXTENSIONS.includes(ext)) return 'docs';
  if (CONFIG_EXTENSIONS.includes(ext) || base.startsWith('.') || dirs.some((d) => d.startsWith('.'))) return 'config';
  return 'data';
}
