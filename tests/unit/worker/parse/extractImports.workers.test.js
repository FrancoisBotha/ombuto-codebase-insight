// Worker and service-worker script loads recorded as dynamic imports
// (DEADC-011, epic 39 decision 10). The worker script is linked to the file
// that starts it, so it is no longer reported as an unimported file.
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { resolveImportEdges } from '../../../../src/worker/transform/importEdges.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx'] });
});

const importsOf = (language, text) => {
  const result = parseSource({ language, text, grammars });
  expect(result.status, result.error ?? '').toBe('parsed');
  return result.imports;
};

const dyn = (specifier, line) => ({ specifier, kind: 'dynamic', importedNames: null, line });

describe('worker script loads (JS / TS / TSX)', () => {
  const SRC = [
    "const a = new Worker('./plain.worker.js');", // 1
    "const b = new SharedWorker('./shared.js', { name: 's' });", // 2
    "const c = new Worker(new URL('./url.worker.js', import.meta.url), { type: 'module' });", // 3
    "navigator.serviceWorker.register('/sw.js');", // 4
    "const d = new Worker(path.join(__dirname, 'node.worker.js'));", // 5
    "const e = new Worker(new URL('../up.js', import.meta.url));", // 6
    "const f = new Worker('bare.js');", // 7  relative URL: becomes ./bare.js
    "window.navigator.serviceWorker.register(new URL('./sw2.js', import.meta.url));", // 8
    "const WORKER_URL = new URL('./held.js', import.meta.url);", // 9  not recorded here
    'const g = new Worker(WORKER_URL);', // 10
    "const h = new Worker(join(__dirname, 'workers', 'deep.js'));", // 11
    '',
  ].join('\n');

  const EXPECTED = [
    dyn('./plain.worker.js', 1),
    dyn('./shared.js', 2),
    dyn('./url.worker.js', 3),
    dyn('/sw.js', 4),
    dyn('./node.worker.js', 5),
    dyn('../up.js', 6),
    dyn('./bare.js', 7),
    dyn('./sw2.js', 8),
    dyn('./held.js', 10),
    dyn('./workers/deep.js', 11),
  ];

  for (const language of ['javascript', 'typescript', 'tsx']) {
    it(`records every worker form as a dynamic import in ${language}`, () => {
      expect(importsOf(language, SRC)).toEqual(EXPECTED);
    });
  }

  it('ignores non-literal arguments without error', () => {
    const text = [
      'new Worker(scriptUrl);',
      "new Worker('./w' + n + '.js');",
      'new Worker(`./w${n}.js`);',
      "new Worker(new URL(name, import.meta.url));",
      "new Worker(new URL('./x.js', base));",
      "new Worker(path.join(dir, 'x.js'));",
      'new Worker(path.join(__dirname, name));',
      'new Worker();',
      'navigator.serviceWorker.register(swUrl);',
      'navigator.serviceWorker.register();',
      "new Thing('./x.js');",
      "other.register('./y.js');",
      "const u = new URL('./unused.js', import.meta.url);",
      '',
    ].join('\n');
    expect(importsOf('typescript', text)).toEqual([]);
  });
});

describe('worker scripts of this repository (DEADC-011 criterion 2)', () => {
  const repoRoot = join(import.meta.dirname, '..', '..', '..', '..');
  const STARTERS = [
    ['src/renderer/lib/moduleLayout.js', 'src/renderer/workers/moduleLayout.worker.js'],
    ['src/worker/history/blamePool.js', 'src/worker/history/blameWorker.js'],
    ['src/worker/deps/lookups/syncBridge.js', 'src/worker/deps/lookups/syncWorker.js'],
  ];

  it('links each worker script to the file that starts it', () => {
    const paths = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' }).split('\n').filter(Boolean);
    const imports = [];
    for (const [from] of STARTERS) {
      const text = readFileSync(join(repoRoot, from), 'utf8');
      for (const imp of importsOf('javascript', text)) imports.push({ ...imp, path: from, language: 'javascript' });
    }
    const { resolutions } = resolveImportEdges({
      paths,
      imports,
      readText: (p) => readFileSync(join(repoRoot, p), 'utf8'),
    });
    for (const [from, worker] of STARTERS) {
      expect(resolutions).toContainEqual(expect.objectContaining({ fromPath: from, toPath: worker, kind: 'dynamic' }));
    }
  });
});

describe('extract version (DEADC-011)', () => {
  it('is bumped past 28 so old blobs are re-parsed', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(29);
  });
});
