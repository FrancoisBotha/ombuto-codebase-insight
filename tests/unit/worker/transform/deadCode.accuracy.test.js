// Dead-code accuracy regression corpus (DEADC-001, epic 39 §3). One fixture
// folder per false-positive class the 2026-11-26 audit found, plus true-dead
// controls. Everything runs through the real Extract files and Transform
// stages on a small git repo, so the findings come from real raw_symbol and
// raw_import rows: several classes are extraction or resolution gaps, not
// detector rules, and only the whole pipeline shows them.
//
// Each class asserts the finding set its folder should have once the owning
// ticket lands (no finding for live code). A class not fixed yet is `it.fails`
// with the owning ticket id in its name; the comment above it lists what the
// detector reports today. The ticket that fixes the class turns `it.fails`
// into `it`. The controls are code nothing uses; they must keep their findings.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../../src/worker/stages/extractFiles.js';
import { transformStage } from '../../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';

/** Fixture folder → files. Each folder's `main.*` is an entry point with no exports of its own. */
const CLASSES = {
  // §3 "Export used only in its own file".
  same_file: {
    'same_file/util.js': 'export function helper(x) {\n  return x + 1;\n}\nexport function run(x) {\n  return helper(x) * 2;\n}\n',
    'same_file/main.js': "import { run } from './util.js';\nconsole.log(run(1));\n",
  },
  // §3 "Inside tests or test fixtures": test code is not production code.
  test_code: {
    'test_code/src/lib.js': 'export function add(a, b) {\n  return a + b;\n}\n',
    'test_code/main.js': "import { add } from './src/lib.js';\nconsole.log(add(1, 2));\n",
    'test_code/tests/lib.test.js':
      "import { add } from '../src/lib.js';\nimport { sample } from './fixtures/sample.js';\n\nexport function makeCase(n) {\n  return { n, want: add(n, sample) };\n}\n\nfunction unusedHelper() {\n  return 0;\n}\n\nconsole.log(makeCase(1));\n",
    'test_code/tests/fixtures/sample.js': 'export const sample = 1;\nexport function fixtureOnly() {\n  return 2;\n}\n',
  },
  // §3 "Export used by a .vue component": the SFC's imports are never read.
  vue: {
    'vue/composables/useCounter.js': 'export function useCounter() {\n  return { count: 0 };\n}\n',
    'vue/App.vue':
      "<template>\n  <p>{{ counter.count }}</p>\n</template>\n\n<script setup>\nimport { useCounter } from './composables/useCounter.js';\nconst counter = useCounter();\n</script>\n",
    'vue/main.js': "import App from './App.vue';\nconsole.log(App);\n",
  },
  // §3 "Private helper used inside ${…}".
  template_helper: {
    'template_helper/render.js': 'function bold(s) {\n  return `<b>${s}</b>`;\n}\n\nexport function render(v) {\n  return `<p>${bold(v)}</p>`;\n}\n',
    'template_helper/main.js': "import { render } from './render.js';\nconsole.log(render('x'));\n",
  },
  // §3 "Private helper used … after a regex literal": a quote or backtick in a
  // regex literal flips the code-view scanner into string mode.
  regex_literal: {
    'regex_literal/parse.js':
      "const TICKS = /`+/g;\n\nfunction strip(s) {\n  return s.trim();\n}\n\nexport function parse(s) {\n  return strip(s).replace(TICKS, '');\n}\n",
    'regex_literal/main.js': "import { parse } from './parse.js';\nconsole.log(parse(' x '));\n",
  },
  // herdr: pub(crate) items used elsewhere in the crate, serde attribute strings.
  rust: {
    'rust/Cargo.toml': '[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n',
    'rust/src/main.rs': 'mod config;\nmod util;\n\nfn main() {\n    let c = config::load();\n    println!("{} {}", util::helper(), c.on);\n}\n',
    'rust/src/util.rs': 'pub(crate) fn helper() -> u32 {\n    1\n}\n',
    'rust/src/config.rs':
      'use serde::Deserialize;\n\n#[derive(Deserialize)]\npub(crate) struct Config {\n    #[serde(default = "default_true")]\n    pub on: bool,\n}\n\nfn default_true() -> bool {\n    true\n}\n\npub(crate) fn load() -> Config {\n    Config { on: false }\n}\n',
  },
  // LibreChat: workspace packages whose package.json points at an uncommitted
  // dist/ build. @acme/lib's source entry is src/lib.ts (dist/lib.cjs mapped to
  // src/). @acme/api is LibreChat's shape: dist/index.cjs, conditional exports,
  // and a src/index.ts barrel that ends with `export type * from` (which the
  // TypeScript grammar fails on today, so the barrel records no imports).
  workspace: {
    'workspace/package.json': JSON.stringify({ name: 'ws-root', private: true, workspaces: ['packages/*', 'apps/*'] }),
    'workspace/packages/lib/package.json': JSON.stringify({ name: '@acme/lib', version: '1.0.0', main: 'dist/lib.cjs' }),
    'workspace/packages/lib/src/lib.ts': "export * from './format';\n",
    'workspace/packages/lib/src/format.ts': 'export function formatName(n: string): string {\n  return n.trim();\n}\n',
    'workspace/packages/api/package.json': JSON.stringify({
      name: '@acme/api',
      version: '1.0.0',
      main: 'dist/index.cjs',
      exports: { '.': { require: { types: './dist/index.d.cts', default: './dist/index.cjs' } } },
    }),
    'workspace/packages/api/src/index.ts': "export * from './client';\nexport type * from './types';\n",
    'workspace/packages/api/src/client.ts': 'export function createClient(url: string) {\n  return { url };\n}\n',
    'workspace/packages/api/src/types.ts': 'export interface ClientOptions {\n  url: string;\n}\n',
    'workspace/apps/web/main.ts':
      "import { formatName } from '@acme/lib';\nimport { createClient, type ClientOptions } from '@acme/api';\nconst o: ClientOptions = { url: formatName(' a ') };\nconsole.log(createClient(o.url));\n",
  },
  // jefffinance: a module loaded with importlib.import_module("…") into a
  // private module variable, then a name read off it (DEADC-010).
  python_importlib: {
    'python_importlib/__init__.py': '',
    'python_importlib/plugins/__init__.py': '',
    'python_importlib/plugins/csv_parser.py': 'class CsvImportParser:\n    def parse(self, text):\n        return text.split(",")\n',
    'python_importlib/main.py':
      'import importlib\n\n_csv_mod = importlib.import_module("python_importlib.plugins.csv_parser")\nCsvImportParser = _csv_mod.CsvImportParser\nprint(CsvImportParser().parse("a,b"))\n',
  },
  // §3 "Worker / Vue-loaded file reported as unimported".
  worker: {
    'worker/main.js': "const w = new Worker(new URL('./compute.js', import.meta.url), { type: 'module' });\nw.postMessage(2);\n",
    'worker/compute.js': 'self.onmessage = (e) => {\n  self.postMessage(e.data * 2);\n};\n',
  },
  // §5.3 test_only_use (DEADC-003): production code only tests import. lib.js's
  // prodFn is also imported by main.js (a non-test importer), so it is live;
  // testOnlyFn is reached by the test alone; helper.js is imported by tests only.
  test_only: {
    'test_only/lib.js': 'export function prodFn() {\n  return 1;\n}\n\nexport function testOnlyFn() {\n  return 2;\n}\n',
    'test_only/helper.js': 'export function buildCase() {\n  return {};\n}\n',
    'test_only/main.js': "import { prodFn } from './lib.js';\nconsole.log(prodFn());\n",
    'test_only/tests/lib.test.js':
      "import { prodFn, testOnlyFn } from '../lib.js';\nimport { buildCase } from '../helper.js';\nconsole.log(prodFn(), testOnlyFn(), buildCase());\n",
  },
  // True-dead controls.
  dead_export: {
    'dead_export/lib.js': 'export function usedFn() {\n  return 1;\n}\n\nexport function neverUsed() {\n  return 2;\n}\n',
    'dead_export/main.js': "import { usedFn } from './lib.js';\nconsole.log(usedFn());\n",
  },
  dead_private: {
    'dead_private/lib.js': 'function unusedPrivate() {\n  return 1;\n}\n\nexport function api() {\n  return 2;\n}\n',
    'dead_private/main.js': "import { api } from './lib.js';\nconsole.log(api());\n",
  },
  dead_file: {
    'dead_file/orphan.js': "const x = 1;\nconsole.log(x);\n",
  },
};

const FILES = Object.assign({}, ...Object.values(CLASSES));

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-deadcode-accuracy-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  return { dir, headSha: (await git.revparse(['HEAD'])).trim() };
}

describe('dead-code accuracy corpus (epic 39 §3) through Extract files and Transform', () => {
  let fixture;
  let userDataPath;
  let db;
  let result;

  beforeAll(async () => {
    fixture = await makeFixtureRepo();
    const grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'rust'] });
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
    result = runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: () => {},
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' },
    });
  }, 60_000);
  afterAll(() => {
    if (db?.open) db.close();
    if (userDataPath) fs.rmSync(userDataPath, { recursive: true, force: true });
    if (fixture) fs.rmSync(fixture.dir, { recursive: true, force: true });
  });

  /** The findings under one fixture folder as [path, reason, symbol name | null], sorted. */
  const findingsIn = (folder) =>
    db
      .prepare(
        `SELECT d.path, d.reason, s.name
         FROM metric_dead_code d LEFT JOIN raw_symbol s ON s.id = d.symbol_id
         WHERE d.commit_sha = ? AND d.path LIKE ? ORDER BY d.path, d.reason, s.name`,
      )
      .all(fixture.headSha, `${folder}/%`)
      .map((r) => [r.path, r.reason, r.name ?? null]);

  it('runs both stages to done', () => {
    expect(result.status).toBe('done');
  });

  // --- False-positive classes: the expected set once the owning ticket lands. ---

  // Today: same_file/util.js unreferenced_export helper.
  it.fails('same-file export: an export used in its own file is not reported (DEADC-004)', () => {
    expect(findingsIn('same_file')).toEqual([]);
  });

  it('test file / fixture: test code produces no findings (DEADC-002)', () => {
    expect(findingsIn('test_code')).toEqual([]);
  });

  // Today: vue/composables/useCounter.js unimported_file and unreferenced_export useCounter.
  it.fails('Vue importer: an export a .vue component imports is not reported (DEADC-009)', () => {
    expect(findingsIn('vue')).toEqual([]);
  });

  // Today: template_helper/render.js unused_private bold.
  it('${} helper: a private helper called inside a template interpolation is not reported (DEADC-005)', () => {
    expect(findingsIn('template_helper')).toEqual([]);
  });

  // Today: regex_literal/parse.js unused_private strip.
  it('regex-literal file: a private helper after a regex literal holding quotes is not reported (DEADC-005)', () => {
    expect(findingsIn('regex_literal')).toEqual([]);
  });

  // Fixed by DEADC-006: util.rs helper and config.rs load are pub(crate) and used from main.rs;
  // config.rs default_true is named by #[serde(default = …)].
  it('Rust pub(crate) and serde string: crate-visible items used in the crate and serde-named functions are not reported (DEADC-006)', () => {
    expect(findingsIn('rust')).toEqual([]);
  });

  // Today: @acme/lib resolves to src/lib.ts (DEADC-007), so formatName is no longer reported.
  // workspace/packages/api/src/client.ts createClient and types.ts ClientOptions unreferenced_export
  // remain: the barrel's `export type * from` line fails to parse, so it records no imports.
  it.fails('workspace package via dist/: exports reached through the package name are not reported (DEADC-007)', () => {
    expect(findingsIn('workspace')).toEqual([]);
  });

  it('Python importlib: a module loaded with importlib.import_module is not reported (DEADC-010)', () => {
    expect(findingsIn('python_importlib')).toEqual([]);
  });

  // Today: worker/compute.js unimported_file.
  it.fails('Worker URL: a file loaded with new Worker(new URL(…)) is not reported (DEADC-011)', () => {
    expect(findingsIn('worker')).toEqual([]);
  });

  it('test-only use: code reached only by tests is test_only_use; code a non-test file imports is not reported (DEADC-003)', () => {
    expect(findingsIn('test_only')).toEqual([
      ['test_only/helper.js', 'test_only_use', null],
      ['test_only/lib.js', 'test_only_use', 'testOnlyFn'],
    ]);
  });

  // --- True-dead controls: these findings are real and must stay. ---

  it('control: an export used nowhere is reported', () => {
    expect(findingsIn('dead_export')).toEqual([['dead_export/lib.js', 'unreferenced_export', 'neverUsed']]);
  });

  it('control: an unused private function is reported', () => {
    expect(findingsIn('dead_private')).toEqual([['dead_private/lib.js', 'unused_private', 'unusedPrivate']]);
  });

  it('control: a file nothing imports is reported', () => {
    expect(findingsIn('dead_file')).toEqual([['dead_file/orphan.js', 'unimported_file', null]]);
  });
});
