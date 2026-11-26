// Vue and Svelte single-file components downstream of extraction (DEADC-009,
// epic 39 §5.8): SFC imports are resolved with the JavaScript resolver, the
// component file is its module's default export, and `<script setup>` locals
// the template uses are not unused_private.
import { describe, it, expect } from 'vitest';
import { detectDeadCode } from '../../../../src/worker/transform/deadCode.js';
import { resolveImportEdges } from '../../../../src/worker/transform/importEdges.js';
import { IMPORT_RESOLVERS } from '../../../../src/worker/transform/imports/index.js';
import { javascriptResolver } from '../../../../src/worker/transform/imports/javascript.js';
import { externalPackageOf, importBindings } from '../../../../src/worker/transform/callEdges.js';

let nextId = 1;
function sym(path, name, opts = {}) {
  return {
    id: nextId++,
    path,
    kind: opts.kind ?? 'function',
    name,
    qualifiedName: name,
    parentId: null,
    isExported: opts.isExported === undefined ? 1 : opts.isExported ? 1 : 0,
    startLine: opts.startLine ?? 1,
    visibility: null,
  };
}
const res = (fromPath, toPath, importedNames, kind = 'static', specifier = toPath) => ({ fromPath, toPath, kind, importedNames, specifier });
const LANG = { js: 'javascript', ts: 'typescript', vue: 'vue', svelte: 'svelte' };
const file = (path, content) => ({ path, language: LANG[path.slice(path.lastIndexOf('.') + 1)] ?? null, content, isGenerated: 0 });
const detect = (files, symbols, resolutions) =>
  detectDeadCode({ files, symbols, resolutions, paths: files.map((f) => f.path), readText: (p) => files.find((f) => f.path === p)?.content ?? null });

describe('import resolution of SFCs', () => {
  it('maps vue and svelte to the JavaScript resolver', () => {
    expect(IMPORT_RESOLVERS.vue).toBe(javascriptResolver);
    expect(IMPORT_RESOLVERS.svelte).toBe(javascriptResolver);
  });

  it('produces import edges for .vue imports from JS / TS and from other SFCs, and for imports an SFC makes', () => {
    const paths = ['src/main.ts', 'src/App.vue', 'src/components/Card.vue', 'src/lib/format.js', 'src/Widget.svelte', 'src/Other.svelte'];
    const imports = [
      { path: 'src/main.ts', language: 'typescript', specifier: './App.vue', kind: 'static', importedNames: ['default'] },
      { path: 'src/App.vue', language: 'vue', specifier: './components/Card.vue', kind: 'static', importedNames: ['default'] },
      { path: 'src/components/Card.vue', language: 'vue', specifier: '../lib/format', kind: 'static', importedNames: ['format'] },
      { path: 'src/Widget.svelte', language: 'svelte', specifier: './Other.svelte', kind: 'static', importedNames: ['default'] },
    ];
    const out = resolveImportEdges({ paths, imports, readText: () => null });
    expect(out.edges.map((e) => [e.fromPath, e.toPath])).toEqual([
      ['src/App.vue', 'src/components/Card.vue'],
      ['src/Widget.svelte', 'src/Other.svelte'],
      ['src/components/Card.vue', 'src/lib/format.js'],
      ['src/main.ts', 'src/App.vue'],
    ]);
  });
});

describe('detectDeadCode on SFCs', () => {
  const card = '<template>\n  <button @click="onSave">{{ label }}</button>\n</template>\n\n<script setup>\nimport { format } from "../lib/format.js";\nconst label = format("x");\nfunction onSave() {}\n// neverCalled is only mentioned here\nfunction neverCalled() {}\n</script>\n';

  it('an imported component is not unimported_file, and a default import uses its synthetic default export', () => {
    const files = [file('src/main.js', "import Card from './Card.vue';\nconsole.log(Card);\n"), file('src/Card.vue', card), file('src/lib/format.js', 'export function format(s) { return s; }\n')];
    const symbols = [sym('src/Card.vue', 'Card', { kind: 'variable' }), sym('src/lib/format.js', 'format')];
    const out = detect(files, symbols, [res('src/main.js', 'src/Card.vue', ['default']), res('src/Card.vue', 'src/lib/format.js', ['format'])]);
    expect(out.filter((f) => f.path !== 'src/Card.vue' || f.reason !== 'unused_private')).toEqual([]);
  });

  it('a default import counts as using the synthetic export even when <script> has an anonymous `export default {}`', () => {
    const options = '<template><p>x</p></template>\n<script>\nexport default { name: "Opt" };\n</script>\n';
    const files = [file('src/main.js', "import Opt from './Opt.vue';\nnew Vue(Opt);\n"), file('src/Opt.vue', options)];
    const symbols = [sym('src/Opt.vue', 'Opt', { kind: 'variable' })];
    expect(detect(files, symbols, [res('src/main.js', 'src/Opt.vue', ['default'])])).toEqual([]);
  });

  it('a component nothing imports is one unimported_file, not also an unreferenced_export of its synthetic default', () => {
    const files = [file('src/Orphan.vue', '<template><p>x</p></template>\n')];
    const symbols = [sym('src/Orphan.vue', 'Orphan', { kind: 'variable' })];
    expect(detect(files, symbols, [])).toEqual([{ path: 'src/Orphan.vue', symbolId: null, reason: 'unimported_file', possibleDynamicUse: 0 }]);
  });

  it('<script setup> bindings used only in the template are not unused_private; one used nowhere (a comment is not a use) is', () => {
    const files = [file('src/main.js', "import Card from './Card.vue';\nconsole.log(Card);\n"), file('src/Card.vue', card)];
    const onSave = sym('src/Card.vue', 'onSave', { isExported: 0, startLine: 8 });
    const neverCalled = sym('src/Card.vue', 'neverCalled', { isExported: 0, startLine: 10 });
    const symbols = [sym('src/Card.vue', 'Card', { kind: 'variable' }), onSave, neverCalled];
    const out = detect(files, symbols, [res('src/main.js', 'src/Card.vue', ['default'])]);
    expect(out).toEqual([{ path: 'src/Card.vue', symbolId: neverCalled.id, reason: 'unused_private', possibleDynamicUse: 0 }]);
  });

  it('Svelte: a handler named in the markup is used', () => {
    const svelte = '<script>\n  function handle() {}\n  function stale() {}\n</script>\n\n<button on:click={handle}>Go</button>\n';
    const files = [file('src/main.js', "import W from './W.svelte';\nconsole.log(W);\n"), file('src/W.svelte', svelte)];
    const stale = sym('src/W.svelte', 'stale', { isExported: 0, startLine: 3 });
    const symbols = [sym('src/W.svelte', 'W', { kind: 'variable' }), sym('src/W.svelte', 'handle', { isExported: 0, startLine: 2 }), stale];
    expect(detect(files, symbols, [res('src/main.js', 'src/W.svelte', ['default'])])).toEqual([
      { path: 'src/W.svelte', symbolId: stale.id, reason: 'unused_private', possibleDynamicUse: 0 },
    ]);
  });
});

describe('call graph treats SFCs as JavaScript', () => {
  it('reads the bindings of an SFC import statement', () => {
    const imp = { language: 'vue', specifier: './lib/format.js', kind: 'static', importedNames: ['format'] };
    expect(importBindings(imp, "import { format } from './lib/format.js';")).toEqual([{ local: 'format', member: 'format' }]);
  });

  it('names the external package of an SFC import', () => {
    expect(externalPackageOf('svelte', 'svelte/store', 'static')).toBe('svelte');
    expect(externalPackageOf('vue', '@vueuse/core', 'static')).toBe('@vueuse/core');
  });
});
