// Extract files parses Vue and Svelte single-file components (DEADC-008, epic
// 39 §3.8): every <script> / <script setup> block is parsed with the JS grammar
// (lang="ts" → TypeScript) at its original line numbers, and its symbols,
// functions, imports, calls and fingerprints are written under the .vue /
// .svelte blob. <script setup> bindings are not exports; the component itself
// is a synthetic default export named after the file.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { extractScriptBlocks } from '../../../src/worker/parse/sfc.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';

const OPTIONS_API = `<template>
  <div @click="toggle">{{ label }}</div>
</template>

<script>
import { formatLabel } from './format.js';

export default {
  name: 'Toggle',
  methods: {
    toggle() {
      if (this.on) {
        this.on = false;
      }
      formatLabel(this.label);
    },
  },
};
</script>

<style scoped>
div { color: red; }
</style>
`;

const SETUP_TS = `<script setup lang="ts">
import { ref } from 'vue';
import type { User } from '@/types';

const count = ref<number>(0);

function increment(step: number): void {
  if (step > 0) {
    count.value += step;
  }
  track(step);
}
</script>

<template>
  <button @click="increment(1)">{{ count }}</button>
</template>
`;

const TWO_BLOCKS = `<script lang="ts">
export interface Props {
  title: string;
}
export const SHARED = 1;
</script>

<script setup lang="ts">
import { computed } from 'vue';

const props = defineProps<Props>();
function shout() {
  return props.title.toUpperCase();
}
</script>

<template><h1>{{ shout() }}</h1></template>
`;

const SVELTE = `<script context="module">
  export const preload = () => fetchAll();
</script>

<script>
  import { onMount } from 'svelte';
  import Child from './Child.svelte';

  export let name;

  function greet() {
    console.log(name);
  }

  onMount(() => greet());
</script>

<h1 on:click={greet}>Hello {name}</h1>
<Child />
`;

const NO_SCRIPT = `<template>
  <p>Static</p>
</template>
`;

const FILES = {
  'src/Toggle.vue': OPTIONS_API,
  'src/Counter.vue': SETUP_TS,
  'src/Titled.vue': TWO_BLOCKS,
  'src/Greeter.svelte': SVELTE,
  'src/Static.vue': NO_SCRIPT,
};

async function makeRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-sfc-'));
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
  const headSha = (await git.revparse(['HEAD'])).trim();
  const lsTree = await git.raw(['ls-tree', '-r', '-z', 'HEAD']);
  const blobs = new Map();
  for (const rec of lsTree.split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    blobs.set(p, meta.split(' ')[2]);
  }
  return { dir, headSha, blobs };
}

describe('sfc · extractScriptBlocks', () => {
  it('finds every block with its language, setup flag and original lines', () => {
    const blocks = extractScriptBlocks(TWO_BLOCKS);
    expect(blocks.map((b) => [b.language, b.setup, b.startLine])).toEqual([
      ['typescript', false, 1],
      ['typescript', true, 8],
    ]);
    expect(extractScriptBlocks(OPTIONS_API).map((b) => b.language)).toEqual(['javascript']);
    expect(extractScriptBlocks(NO_SCRIPT)).toEqual([]);
  });

  it('ignores script tags inside HTML comments', () => {
    expect(extractScriptBlocks('<!-- <script>const x = 1;</script> -->\n<p/>\n')).toEqual([]);
  });
});

describe('extractFiles · Vue and Svelte script blocks (DEADC-008)', () => {
  let repo;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    repo = await makeRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx'] });
  });
  afterAll(() => fs.rmSync(repo.dir, { recursive: true, force: true }));
  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(repo.dir, { userDataPath });
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }],
      post: () => {},
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.headSha, branch: 'main' },
    });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const sha = (p) => repo.blobs.get(p);
  const blob = (p) => db.prepare('SELECT language, parse_status, parse_error FROM raw_blob WHERE blob_sha = ?').get(sha(p));
  const symbols = (p) =>
    db
      .prepare('SELECT kind, name, qualified_name, is_exported, start_line, end_line, parent_id FROM raw_symbol WHERE blob_sha = ? ORDER BY id')
      .all(sha(p));
  const symbol = (p, qn) => symbols(p).find((s) => s.qualified_name === qn);
  const fn = (p, qn) =>
    db
      .prepare(`SELECT f.* FROM raw_function f JOIN raw_symbol s ON s.id = f.symbol_id WHERE s.blob_sha = ? AND s.qualified_name = ?`)
      .get(sha(p), qn);
  const imports = (p) =>
    db.prepare('SELECT specifier, kind, line FROM raw_import WHERE blob_sha = ? ORDER BY line, id').all(sha(p));
  const calls = (p, qn) =>
    db
      .prepare(
        `SELECT c.callee_name AS callee, c.line FROM raw_call c JOIN raw_symbol s ON s.id = c.caller_symbol_id
         WHERE c.blob_sha = ? AND s.qualified_name = ? ORDER BY c.line, c.id`,
      )
      .all(sha(p), qn);
  const count = (table, p) => db.prepare(`SELECT count(*) AS n FROM ${table} WHERE blob_sha = ?`).get(sha(p)).n;

  it('parses the Options API <script> at its original lines', () => {
    expect(blob('src/Toggle.vue')).toEqual({ language: 'vue', parse_status: 'parsed', parse_error: null });
    expect(imports('src/Toggle.vue')).toEqual([{ specifier: './format.js', kind: 'static', line: 6 }]);
    const toggle = symbols('src/Toggle.vue').find((s) => s.name === 'toggle');
    expect(toggle).toMatchObject({ kind: 'method', start_line: 11, end_line: 16 });
    expect(fn('src/Toggle.vue', toggle.qualified_name)).toMatchObject({ decision_points: 1 });
    expect(calls('src/Toggle.vue', toggle.qualified_name)).toContainEqual({ callee: 'formatLabel', line: 15 });
    expect(count('raw_fingerprint', 'src/Toggle.vue')).toBeGreaterThan(0);
  });

  it('records the component as a synthetic default export named after the file', () => {
    for (const [p, name] of [
      ['src/Toggle.vue', 'Toggle'],
      ['src/Counter.vue', 'Counter'],
      ['src/Greeter.svelte', 'Greeter'],
    ]) {
      const comp = symbols(p).filter((s) => s.is_exported === 1 && s.name === name);
      expect(comp, p).toHaveLength(1);
      expect(comp[0]).toMatchObject({ qualified_name: name, parent_id: null, start_line: 1 });
    }
  });

  it('parses <script setup lang="ts"> with TypeScript and records its bindings as not exported', () => {
    expect(blob('src/Counter.vue').parse_status).toBe('parsed');
    expect(imports('src/Counter.vue')).toEqual([
      { specifier: 'vue', kind: 'static', line: 2 },
      { specifier: '@/types', kind: 'type_only', line: 3 },
    ]);
    expect(symbol('src/Counter.vue', 'count')).toMatchObject({ kind: 'variable', is_exported: 0, start_line: 5 });
    expect(symbol('src/Counter.vue', 'increment')).toMatchObject({ kind: 'function', is_exported: 0, start_line: 7, end_line: 12 });
    expect(fn('src/Counter.vue', 'increment')).toMatchObject({ param_count: 1, decision_points: 1 });
    expect(calls('src/Counter.vue', 'increment')).toContainEqual({ callee: 'track', line: 11 });
  });

  it('parses two script blocks in one file, keeping <script> exports and hiding <script setup> bindings', () => {
    expect(blob('src/Titled.vue').parse_status).toBe('parsed');
    expect(symbol('src/Titled.vue', 'Props')).toMatchObject({ kind: 'interface', is_exported: 1, start_line: 2 });
    expect(symbol('src/Titled.vue', 'SHARED')).toMatchObject({ is_exported: 1, start_line: 5 });
    expect(symbol('src/Titled.vue', 'props')).toMatchObject({ is_exported: 0, start_line: 11 });
    expect(symbol('src/Titled.vue', 'shout')).toMatchObject({ kind: 'function', is_exported: 0, start_line: 12, end_line: 14 });
    expect(imports('src/Titled.vue')).toEqual([{ specifier: 'vue', kind: 'static', line: 9 }]);
  });

  it('parses a Svelte component (module and instance scripts)', () => {
    expect(blob('src/Greeter.svelte')).toEqual({ language: 'svelte', parse_status: 'parsed', parse_error: null });
    expect(imports('src/Greeter.svelte')).toEqual([
      { specifier: 'svelte', kind: 'static', line: 6 },
      { specifier: './Child.svelte', kind: 'static', line: 7 },
    ]);
    expect(symbol('src/Greeter.svelte', 'greet')).toMatchObject({ kind: 'function', start_line: 11, end_line: 13 });
    expect(calls('src/Greeter.svelte', 'greet')).toContainEqual({ callee: 'log', line: 12 });
    expect(symbol('src/Greeter.svelte', 'preload')).toMatchObject({ is_exported: 1, start_line: 2 });
  });

  it('parses a component without a script block with no rows', () => {
    expect(blob('src/Static.vue')).toEqual({ language: 'vue', parse_status: 'parsed', parse_error: null });
    for (const t of ['raw_symbol', 'raw_function', 'raw_import', 'raw_call', 'raw_fingerprint']) {
      expect(count(t, 'src/Static.vue'), t).toBe(0);
    }
  });

  it('bumps EXTRACT_VERSION so SFC blobs are re-parsed', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(29);
  });
});
