// Vue / Svelte components through Extract files and Transform (DEADC-009,
// epic 39 §5.8): their imports become import and module edges, their script
// functions get complexity rows, calls from a component into an imported
// module resolve to call edges, and dead-code findings treat the component
// as a source file.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';

const FILES = {
  'web/main.ts': "import App from './App.vue';\nconsole.log(App);\n",
  'web/App.vue': [
    '<template>',
    '  <Card :label="title" @save="onSave" />',
    '</template>',
    '',
    '<script setup lang="ts">',
    "import Card from './components/Card.vue';",
    "import { shout } from './lib/text';",
    "const title = shout('hi');",
    'function onSave(ok: boolean) {',
    '  if (ok) {',
    "    console.log(shout('saved'));",
    '  }',
    '}',
    'function unusedHelper() {}',
    '</script>',
    '',
  ].join('\n'),
  'web/components/Card.vue': [
    '<template><button @click="emit(\'save\', true)">{{ label }}</button></template>',
    '<script setup>',
    "defineProps({ label: String });",
    "const emit = defineEmits(['save']);",
    '</script>',
    '',
  ].join('\n'),
  'web/lib/text.ts': 'export function shout(s: string): string {\n  return s.toUpperCase();\n}\n',
  'web/Widget.svelte': "<script>\n  import { shout } from './lib/text';\n  const t = shout('w');\n</script>\n\n<p>{t}</p>\n",
  'web/index.js': "import Widget from './Widget.svelte';\nconsole.log(Widget);\n",
};

describe('SFCs through Extract files and Transform (DEADC-009)', () => {
  let dir;
  let userDataPath;
  let db;
  let head;
  let run;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-sfc-'));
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
    head = (await git.revparse(['HEAD'])).trim();
    const grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx'] });
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(dir, { userDataPath });
    run = runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }, transformStage],
      post: () => {},
      startRun: { repoPath: dir, repoId: repoId(dir), headSha: head, branch: 'main' },
    });
  }, 60_000);
  afterAll(() => {
    if (db?.open) db.close();
    if (userDataPath) fs.rmSync(userDataPath, { recursive: true, force: true });
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('runs to done', () => {
    expect(run.status, run.error).toBe('done');
  });

  it('writes import edges into, out of and between SFCs', () => {
    const edges = db.prepare('SELECT from_path, to_path FROM metric_import_edge WHERE commit_sha = ? ORDER BY from_path, to_path').all(head);
    expect(edges.map((e) => [e.from_path, e.to_path])).toEqual([
      ['web/App.vue', 'web/components/Card.vue'],
      ['web/App.vue', 'web/lib/text.ts'],
      ['web/Widget.svelte', 'web/lib/text.ts'],
      ['web/index.js', 'web/Widget.svelte'],
      ['web/main.ts', 'web/App.vue'],
    ]);
  });

  it('gives SFC script functions complexity rows', () => {
    const rows = db
      .prepare(
        `SELECT s.name, m.cyclomatic FROM metric_function m JOIN raw_symbol s ON s.id = m.symbol_id
         JOIN raw_tree_entry t ON t.blob_sha = s.blob_sha AND t.commit_sha = ?
         WHERE t.path = 'web/App.vue' ORDER BY s.name`,
      )
      .all(head);
    expect(rows).toEqual([
      { name: 'onSave', cyclomatic: 2 },
      { name: 'unusedHelper', cyclomatic: 1 },
    ]);
  });

  it('resolves a call from a component into an imported module to a call edge', () => {
    const edges = db.prepare("SELECT from_path, to_path, resolution FROM metric_call_edge WHERE commit_sha = ? AND to_path = 'web/lib/text.ts' ORDER BY from_path").all(head);
    expect(edges.map((e) => e.from_path)).toContain('web/App.vue');
    expect(edges.every((e) => e.resolution === 'import' || e.resolution === 'exact')).toBe(true);
  });

  it('reports only the really-unused <script setup> function as dead code', () => {
    const rows = db
      .prepare(
        `SELECT d.path, d.reason, s.name FROM metric_dead_code d LEFT JOIN raw_symbol s ON s.id = d.symbol_id
         WHERE d.commit_sha = ? ORDER BY d.path, d.reason, s.name`,
      )
      .all(head);
    expect(rows.map((r) => [r.path, r.reason, r.name ?? null])).toEqual([['web/App.vue', 'unused_private', 'unusedHelper']]);
  });
});
