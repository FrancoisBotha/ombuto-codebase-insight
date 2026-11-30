// Import resolution (MODST-001, FR-035): the per-language resolver registry
// and the language-neutral core that turns raw imports into file → file
// edges. Each block is a small fixture repo held in memory (path → content)
// and asserts the exact edges produced, including a deliberate two-file cycle.
import { describe, it, expect } from 'vitest';
import { resolveImportEdges, formatImportStats, parseImportStats } from '../../../../src/worker/transform/importEdges.js';
import { IMPORT_RESOLVERS } from '../../../../src/worker/transform/imports/index.js';

/**
 * Builds the core's input from a fixture: `files` maps path → content, and
 * `imports` lists [fromPath, specifier, kind?, names?] per import.
 */
function resolve(files, imports, resolvers) {
  const paths = Object.keys(files);
  const language = (p) => (/\.py$/.test(p) ? 'python' : /\.tsx$/.test(p) ? 'tsx' : /\.(ts|mts|cts)$/.test(p) ? 'typescript' : 'javascript');
  return resolveImportEdges({
    paths,
    imports: imports.map(([path, specifier, kind = 'static', importedNames = null]) => ({
      path,
      language: language(path),
      specifier,
      kind,
      importedNames,
    })),
    readText: (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
    resolvers,
  });
}

const edgesOf = (result) => result.edges.map((e) => [e.fromPath, e.toPath, e.importCount]);

describe('resolver registry', () => {
  it('is keyed by language and covers every language with imports (MODST-002 adds java, c_sharp, go and rust; RUBY-003 ruby; DEADC-009 vue and svelte; CCPP-004 c and cpp)', () => {
    expect(Object.keys(IMPORT_RESOLVERS).sort()).toEqual(['c', 'c_sharp', 'cpp', 'go', 'java', 'javascript', 'python', 'ruby', 'rust', 'svelte', 'tsx', 'typescript', 'vue']);
    for (const r of Object.values(IMPORT_RESOLVERS)) {
      expect(typeof r.createContext).toBe('function');
      expect(typeof r.resolve).toBe('function');
    }
  });

  it('a new language plugs in through the registry without touching the core', () => {
    const files = { 'a.toy': '', 'b.toy': '' };
    const toy = {
      createContext: ({ paths }) => ({ paths }),
      resolve: ({ specifier }, _from, ctx) => (ctx.paths.has(`${specifier}.toy`) ? { inRepo: true, targets: [`${specifier}.toy`] } : { inRepo: false, targets: [] }),
    };
    const result = resolveImportEdges({
      paths: Object.keys(files),
      imports: [{ path: 'a.toy', language: 'toy', specifier: 'b', kind: 'use', importedNames: null }],
      readText: () => null,
      resolvers: { toy },
    });
    expect(edgesOf(result)).toEqual([['a.toy', 'b.toy', 1]]);
  });

  it('ignores imports of languages without a resolver', () => {
    const result = resolveImportEdges({
      paths: ['a.sql', 'b.sql'],
      imports: [{ path: 'a.sql', language: 'sql', specifier: './b', kind: 'static', importedNames: null }],
      readText: () => null,
    });
    expect(result).toEqual({ edges: [], resolutions: [], stats: { resolved: 0, unresolved: 0 } });
  });
});

describe('TS / JS resolution', () => {
  it('resolves relative paths with extension and index-file probing, and a two-file cycle', () => {
    const files = {
      'src/a.ts': '',
      'src/b.ts': '',
      'src/util/index.ts': '',
      'src/view.tsx': '',
      'src/legacy.js': '',
      'src/esm.ts': '',
      'src/styles.css': '',
      'lib/helper.mjs': '',
      'src/data.json': '',
    };
    const result = resolve(files, [
      ['src/a.ts', './b'], // cycle a → b
      ['src/b.ts', './a', 'type_only', ['A']], // cycle b → a
      ['src/a.ts', './util'], // index probing
      ['src/a.ts', './util/index'], // same target, counted twice
      ['src/a.ts', './view'], // .tsx probing
      ['src/view.tsx', './legacy.js'], // exact file with extension
      ['src/view.tsx', './esm.js'], // TS ESM style: .js written, .ts on disk
      ['src/view.tsx', './styles.css'], // any repo file by exact path
      ['src/view.tsx', '../lib/helper.mjs'],
      ['src/legacy.js', './data.json'],
      ['src/a.ts', 'react'], // external: not stored, not counted
      ['src/a.ts', './missing'], // relative but unresolved
      ['src/a.ts', './a'], // self import: not an edge
    ]);
    expect(edgesOf(result)).toEqual([
      ['src/a.ts', 'src/b.ts', 1],
      ['src/a.ts', 'src/util/index.ts', 2],
      ['src/a.ts', 'src/view.tsx', 1],
      ['src/b.ts', 'src/a.ts', 1],
      ['src/legacy.js', 'src/data.json', 1],
      ['src/view.tsx', 'lib/helper.mjs', 1],
      ['src/view.tsx', 'src/esm.ts', 1],
      ['src/view.tsx', 'src/legacy.js', 1],
      ['src/view.tsx', 'src/styles.css', 1],
    ]);
    expect(result.stats).toEqual({ resolved: 11, unresolved: 1 });
  });

  it('resolves in-repo workspace packages by package.json name and main', () => {
    const files = {
      'package.json': JSON.stringify({ name: 'root', workspaces: ['packages/*'] }),
      'packages/core/package.json': JSON.stringify({ name: '@acme/core', main: 'lib/main.js' }),
      'packages/core/lib/main.js': '',
      'packages/core/lib/extra.js': '',
      'packages/ui/package.json': JSON.stringify({ name: 'acme-ui' }),
      'packages/ui/index.ts': '',
      'packages/ui/src/button.ts': '',
      'node_modules/dep/package.json': JSON.stringify({ name: 'dep', main: 'index.js' }),
      'node_modules/dep/index.js': '',
      'apps/web/main.ts': '',
    };
    const result = resolve(files, [
      ['apps/web/main.ts', '@acme/core'],
      ['apps/web/main.ts', '@acme/core/lib/extra'],
      ['apps/web/main.ts', 'acme-ui'],
      ['apps/web/main.ts', 'acme-ui/src/button'],
      ['apps/web/main.ts', 'dep'], // node_modules is not a workspace package: external
      ['apps/web/main.ts', '@acme/core/nope'], // workspace package, unresolved
    ]);
    expect(edgesOf(result)).toEqual([
      ['apps/web/main.ts', 'packages/core/lib/extra.js', 1],
      ['apps/web/main.ts', 'packages/core/lib/main.js', 1],
      ['apps/web/main.ts', 'packages/ui/index.ts', 1],
      ['apps/web/main.ts', 'packages/ui/src/button.ts', 1],
    ]);
    expect(result.stats).toEqual({ resolved: 4, unresolved: 1 });
  });

  it('resolves workspace packages whose built entry is not committed to their source entry (DEADC-007)', () => {
    const files = {
      // main dist/lib.cjs → src/lib.ts (leading build folder swapped for src, source extension)
      'packages/lib/package.json': JSON.stringify({ name: '@acme/lib', main: 'dist/lib.cjs' }),
      'packages/lib/src/lib.ts': '',
      // the package.json source field wins
      'packages/src-field/package.json': JSON.stringify({ name: 'src-field', main: 'build/index.js', source: 'source/entry.tsx' }),
      'packages/src-field/source/entry.tsx': '',
      'packages/src-field/src/index.ts': '',
      // conditional exports only (LibreChat): mapped from out/ to src/
      'packages/api/package.json': JSON.stringify({
        name: '@acme/api',
        exports: {
          '.': { require: { types: './out/index.d.cts', default: './out/index.cjs' } },
          './utils': { import: './out/utils/index.mjs' },
          './feature/*': './out/feature/*.js',
        },
      }),
      'packages/api/src/index.ts': '',
      'packages/api/src/utils/index.ts': '',
      'packages/api/src/feature/one.ts': '',
      // nothing maps: src/index.*
      'packages/bundle/package.json': JSON.stringify({ name: 'bundle', main: 'lib/bundle.min.js' }),
      'packages/bundle/src/index.js': '',
      'packages/bundle/src/deep/x.js': '',
      'apps/web/main.ts': '',
    };
    const result = resolve(files, [
      ['apps/web/main.ts', '@acme/lib', 'require'],
      ['apps/web/main.ts', 'src-field'],
      ['apps/web/main.ts', '@acme/api', 'require'],
      ['apps/web/main.ts', '@acme/api/utils'],
      ['apps/web/main.ts', '@acme/api/feature/one'],
      ['apps/web/main.ts', 'bundle'],
      ['apps/web/main.ts', 'bundle/lib/deep/x.js'], // subpath into the build folder → src
      ['apps/web/main.ts', '@acme/api/missing'], // workspace package, unresolved
    ]);
    expect(edgesOf(result)).toEqual([
      ['apps/web/main.ts', 'packages/api/src/feature/one.ts', 1],
      ['apps/web/main.ts', 'packages/api/src/index.ts', 1],
      ['apps/web/main.ts', 'packages/api/src/utils/index.ts', 1],
      ['apps/web/main.ts', 'packages/bundle/src/deep/x.js', 1],
      ['apps/web/main.ts', 'packages/bundle/src/index.js', 1],
      ['apps/web/main.ts', 'packages/lib/src/lib.ts', 1],
      ['apps/web/main.ts', 'packages/src-field/source/entry.tsx', 1],
    ]);
    expect(result.stats).toEqual({ resolved: 7, unresolved: 1 });
  });

  it('resolves tsconfig / jsconfig paths and baseUrl, using the nearest config (with comments and extends)', () => {
    const files = {
      'tsconfig.base.json': `{
        // shared options
        "compilerOptions": {
          "baseUrl": ".",
          "paths": { "@app/*": ["src/app/*"], "@shared": ["src/shared/index.ts"], },
        },
      }`,
      'tsconfig.json': JSON.stringify({ extends: './tsconfig.base.json' }),
      'src/app/feature.ts': '',
      'src/app/feature2/index.ts': '',
      'src/shared/index.ts': '',
      'src/lib/tool.ts': '',
      'src/main.ts': '',
      'web/jsconfig.json': JSON.stringify({ compilerOptions: { paths: { '~/*': ['./*'] } } }),
      'web/comp/card.jsx': '',
      'web/entry.js': '',
    };
    const result = resolve(files, [
      ['src/main.ts', '@app/feature'],
      ['src/main.ts', '@app/feature2'],
      ['src/main.ts', '@shared'],
      ['src/main.ts', 'src/lib/tool'], // baseUrl
      ['src/main.ts', '@app/ghost'], // alias matched, unresolved
      ['src/main.ts', 'lodash'], // bare and not under baseUrl: external
      ['web/entry.js', '~/comp/card'], // nearest config is web/jsconfig.json, paths relative to it
    ]);
    expect(edgesOf(result)).toEqual([
      ['src/main.ts', 'src/app/feature.ts', 1],
      ['src/main.ts', 'src/app/feature2/index.ts', 1],
      ['src/main.ts', 'src/lib/tool.ts', 1],
      ['src/main.ts', 'src/shared/index.ts', 1],
      ['web/entry.js', 'web/comp/card.jsx', 1],
    ]);
    expect(result.stats).toEqual({ resolved: 5, unresolved: 1 });
  });
});

describe('Python resolution', () => {
  it('resolves relative imports, absolute imports against package roots, and a two-file cycle', () => {
    const files = {
      'app/__init__.py': '',
      'app/models.py': '',
      'app/views.py': '',
      'app/sub/__init__.py': '',
      'app/sub/deep.py': '',
      'app/sub/other.py': '',
      'tools/script.py': '',
      'tools/helpers.py': '',
      'src/lib/__init__.py': '',
      'src/lib/core.py': '',
      'top.py': '',
    };
    const result = resolve(files, [
      ['app/models.py', 'app.views', 'static'], // cycle models → views
      ['app/views.py', '.models', 'static', ['Model']], // cycle views → models (relative)
      ['app/sub/deep.py', '..', 'static', ['models']], // from .. import models → submodule
      ['app/sub/deep.py', '.', 'static', ['other', 'CONST']], // from . import other, CONST
      ['app/sub/deep.py', '..views', 'static', ['render']],
      ['app/views.py', 'app.sub', 'static', ['deep']], // from app.sub import deep → submodule
      ['app/views.py', 'app', 'static', ['models']],
      ['tools/script.py', 'lib.core'], // src layout
      ['tools/script.py', 'top'], // repo root module
      ['tools/script.py', 'helpers'], // script dir (not a package)
      ['tools/script.py', 'os'], // external
      ['tools/script.py', 'app.missing'], // local package, unresolved
      ['app/views.py', '.nothere', 'static', ['x']], // relative, unresolved
    ]);
    expect(edgesOf(result)).toEqual([
      ['app/models.py', 'app/views.py', 1],
      ['app/sub/deep.py', 'app/models.py', 1],
      ['app/sub/deep.py', 'app/sub/__init__.py', 1],
      ['app/sub/deep.py', 'app/sub/other.py', 1],
      ['app/sub/deep.py', 'app/views.py', 1],
      ['app/views.py', 'app/models.py', 2],
      ['app/views.py', 'app/sub/deep.py', 1],
      ['tools/script.py', 'src/lib/core.py', 1],
      ['tools/script.py', 'tools/helpers.py', 1],
      ['tools/script.py', 'top.py', 1],
    ]);
    expect(result.stats).toEqual({ resolved: 10, unresolved: 2 });
  });

  it('resolves absolute imports against the parent folder of a nested top-level package', () => {
    const files = {
      'backend/service/__init__.py': '',
      'backend/service/api.py': '',
      'backend/service/db.py': '',
    };
    const result = resolve(files, [['backend/service/api.py', 'service.db', 'static', ['connect']]]);
    expect(edgesOf(result)).toEqual([['backend/service/api.py', 'backend/service/db.py', 1]]);
  });

  // DEADC-010: importlib.import_module / __import__ rows (kind dynamic).
  it('resolves dynamic importlib loads like absolute imports, and relative ones from the package', () => {
    const files = {
      'app/__init__.py': '',
      'app/main.py': '',
      'app/plugins/__init__.py': '',
      'app/plugins/csv_parser.py': '',
      'app/plugins/xml_parser.py': '',
    };
    const result = resolve(files, [
      ['app/main.py', 'app.plugins.csv_parser', 'dynamic'], // importlib.import_module("app.plugins.csv_parser")
      ['app/plugins/__init__.py', '.xml_parser', 'dynamic'], // import_module(".xml_parser", package=__name__)
      ['app/main.py', 'app.plugins.gone', 'dynamic'], // in repo, unresolved
    ]);
    expect(edgesOf(result)).toEqual([
      ['app/main.py', 'app/plugins/csv_parser.py', 1],
      ['app/plugins/__init__.py', 'app/plugins/xml_parser.py', 1],
    ]);
    expect(result.resolutions.map((r) => [r.fromPath, r.toPath, r.kind])).toEqual(
      expect.arrayContaining([
        ['app/main.py', 'app/plugins/csv_parser.py', 'dynamic'],
        ['app/plugins/__init__.py', 'app/plugins/xml_parser.py', 'dynamic'],
      ]),
    );
    expect(result.stats).toEqual({ resolved: 2, unresolved: 1 });
  });
});

describe('unresolved-share stats', () => {
  it('formats and parses the transform stage note', () => {
    const note = formatImportStats({ resolved: 37, unresolved: 3 });
    expect(note).toMatch(/3 of 40/);
    expect(parseImportStats(note)).toEqual({ resolved: 37, unresolved: 3 });
    expect(parseImportStats(null)).toBeNull();
    expect(parseImportStats('blame failed for x')).toBeNull();
  });
});
