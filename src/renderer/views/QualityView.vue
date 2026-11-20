<script setup>
// Code Quality screen (prototype `is.quality` block, lines 794–938) on real
// data (epic 7 FR-047, CQUAL-008): the stat strip and the Duplication, Dead
// Code, Type Safety, Docs & TODOs and Tests tabs with count pills, from the
// quality:* IPC queries (src/main/queries/qualityQueries.js) through the data
// seam. Every finding opens Files at its lines (store.openFileAt). Dead code
// is "likely" (static analysis can't see reflection, dynamic imports or
// framework entry points) with the possible-dynamic-use flag; TODOs aged two
// years or more are amber; untested files are listed by churn.
// States: loading (first fetch), unavailable (no repository / not analysed),
// loaded with a per-tab empty state when a tab has no findings.
// The Tests tab's "Test map" link (STAPI-009, epic 20 FR-143) opens the test
// map diagram for the current scope; this screen lists the whole repository,
// so that is the repository view (src/renderer/lib/stateTestApiModel.js).
import { computed, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import {
  fetchQualityStats, fetchDuplication, fetchDeadCode, fetchSmells, fetchDocsTodos, fetchUntestedFiles,
} from '../data/insightData.js';
import {
  qualityStatCells, qualityTabs, cloneRows, deadCodeRows, smellRows, todoRows, undocumentedRows, untestedRows, testTiles,
} from '../lib/qualityModel.js';
import { testMapEntryScope } from '../lib/stateTestApiModel.js';
import OmBadge from '../components/ds/OmBadge.vue';
import MetricTip from '../components/ds/MetricTip.vue';

const store = useInsightStore();
const repo = useRepoStore();
const S = store.state;

// --- data ----------------------------------------------------------------------

const res = ref(null);
const loaded = ref(false);
let seq = 0;

async function load() {
  const s = ++seq;
  const [stats, dup, dead, smells, docs, untested] = await Promise.all([
    fetchQualityStats(), fetchDuplication(), fetchDeadCode(), fetchSmells(), fetchDocsTodos(), fetchUntestedFiles(),
  ]);
  if (s !== seq) return;
  res.value = { stats, dup, dead, smells, docs, untested };
  loaded.value = true;
}

onMounted(load);
// Re-read when another repository opens or a run finishes.
watch(() => [repo.repo?.repoId, repo.run?.status], () => load());

const stats = computed(() => res.value?.stats ?? null);
const state = computed(() => ({
  loading: !loaded.value,
  unavailable: loaded.value && stats.value?.available !== true,
  loaded: loaded.value && stats.value?.available === true,
}));

// --- view-model ----------------------------------------------------------------

const QT = computed(() => S.qtab || 'dup');
const tabs = computed(() =>
  qualityTabs(stats.value, QT.value).map((t) => ({
    ...t,
    fg: t.active ? 'var(--om-mint)' : 'var(--om-text-muted)',
    bd: t.active ? 'var(--om-mint)' : 'transparent',
    pick: () => store.setState({ qtab: t.k }),
  })),
);
const cells = computed(() => qualityStatCells(stats.value));
const clones = computed(() => cloneRows(res.value?.dup));
const dead = computed(() => deadCodeRows(res.value?.dead));
const smells = computed(() => smellRows(res.value?.smells));
const rules = computed(() => res.value?.smells?.rules ?? []);
const todos = computed(() => todoRows(res.value?.docs));
const tags = computed(() => res.value?.docs?.tags ?? []);
const undoc = computed(() => undocumentedRows(res.value?.docs));
const untested = computed(() => untestedRows(res.value?.untested));
const tiles = computed(() => testTiles(stats.value));
const dupSummary = computed(() => {
  const exact = clones.value.filter((c) => c.kind === 'Exact').length;
  return `${exact} exact · ${clones.value.length - exact} near`;
});
const dynamicCount = computed(() => dead.value.filter((d) => d.dynamic).length);

const open = (f) => store.openFileAt(f.path, f.startLine, f.endLine);
/** Tests → "Test map": the test map of the current scope (the whole repository here). */
const openTestMap = () => store.openDiagram('test_map', testMapEntryScope(null));
const analyse = () => (repo.repo ? repo.refresh() : store.go('welcome'));

// Metric tooltips (epic 21 HELP-005, FR-148): the glossary id of each stat
// cell and Tests tile (by label), and of the metric columns of the clone table.
const STAT_METRIC = {
  'Duplicated lines': 'duplicated_lines',
  'Dead code': 'dead_code',
  'Type safety': 'smells',
  'TODO / FIXME / HACK': 'todo_count',
  'Test : source files': 'test_to_source_ratio',
  'Untested files': 'untested_files',
  'Test files': 'test_file_count',
  'Source files': 'source_file_count',
};
const CLONE_COLS = [
  { l: 'Type', metric: 'clone_similarity' },
  { l: 'Locations', metric: null },
  { l: 'Lines', metric: 'duplicated_lines', right: true },
  { l: 'Copies', metric: 'duplicated_lines', right: true },
  { l: 'Tokens', metric: 'clone_similarity', right: true },
  { l: 'Sim', metric: 'clone_similarity', right: true },
];
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0;flex-wrap:wrap"><div style="display:flex;flex-direction:column;gap:2px;margin-right:auto"><div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Code Quality</div><div style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">Duplication · dead code · type safety · documentation · tests</div></div></div>

  <div v-if="state.loading" data-test="q-loading" style="flex:1;overflow:hidden;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
    <div style="display:flex;align-items:center;gap:8px;font-size:.75rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--om-teal)"></span>Loading code quality…</div>
    <div style="height:62px;border-radius:8px;background:var(--om-card);border:1px solid var(--om-border)"></div>
    <div style="height:34px;border-bottom:1px solid var(--om-border)"></div>
    <div style="height:260px;border-radius:8px;background:var(--om-card);border:1px solid var(--om-border)"></div>
  </div>

  <div v-else-if="state.unavailable" data-test="q-unavailable" style="flex:1;display:flex;align-items:center;justify-content:center;padding:40px">
    <div style="max-width:440px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center">
      <div style="width:52px;height:52px;border-radius:999px;background:var(--om-inset);display:flex;align-items:center;justify-content:center"><span class="mdi mdi-check-decagram-outline" style="font-size:1.6rem;color:var(--om-text-muted)"></span></div>
      <template v-if="repo.repo">
        <div style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">This commit hasn’t been analysed yet.</div>
        <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55;text-wrap:pretty">Duplication, dead code, smells, TODOs and test mapping are computed by the Transform stage. Run the analysis to fill in Code Quality.</div>
      </template>
      <template v-else>
        <div style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">No repository is open.</div>
        <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55;text-wrap:pretty">Open a repository to see its code quality findings.</div>
      </template>
      <button @click="analyse" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.8rem;padding:6px 14px;border-radius:6px;cursor:pointer">{{ repo.repo ? 'Analyse' : 'Open Repository' }}</button>
    </div>
  </div>

  <div v-else style="flex:1;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
    <div data-test="q-stats" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px;display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:14px">
      <div v-for="s in cells" :key="s.k" data-test="q-stat" style="display:flex;flex-direction:column;gap:1px;border-left:1px solid var(--om-border);padding-left:12px;min-width:0"><span style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><MetricTip :metric="STAT_METRIC[s.k]" :value="s.v">{{ s.k }}</MetricTip></span><span style="font-family:var(--font-mono);font-size:1.05rem;color:var(--om-text-strong)">{{ s.v }}</span><span style="font-size:.6rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ s.sub }}</span></div>
    </div>
    <div style="flex-shrink:0;display:flex;border-bottom:1px solid var(--om-border);gap:4px">
      <button v-for="t in tabs" :key="t.k" data-test="q-tab" :data-tab="t.k" @click="t.pick" :style="{ display: 'flex', alignItems: 'center', gap: '7px', border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.8rem', fontWeight: 500, padding: '8px 12px 7px', cursor: 'pointer', color: t.fg, borderBottom: '2px solid ' + t.bd, marginBottom: '-1px', whiteSpace: 'nowrap' }">{{ t.l }}<span data-test="q-pill" style="font-family:var(--font-mono);font-size:.64rem;padding:0 6px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ t.n }}</span></button>
    </div>

    <!-- Duplication -->
    <div v-if="QT === 'dup'" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px 8px"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)" data-test="q-section"><MetricTip metric="duplicated_lines">Clone Groups · token-based</MetricTip></span><span style="font-size:.64rem;color:var(--om-text-muted)">{{ dupSummary }}</span></div>
      <template v-if="clones.length">
        <div style="display:grid;grid-template-columns:64px minmax(0,2fr) 50px 50px 56px 50px;gap:12px;padding:6px 16px;border-top:1px solid var(--om-border);font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><span v-for="h in CLONE_COLS" :key="h.l" data-test="q-col" :style="h.right ? 'text-align:right' : undefined"><MetricTip v-if="h.metric" :metric="h.metric">{{ h.l }}</MetricTip><template v-else>{{ h.l }}</template></span></div>
        <div v-for="c in clones" :key="c.key" data-test="q-clone" style="display:grid;grid-template-columns:64px minmax(0,2fr) 50px 50px 56px 50px;gap:12px;padding:8px 16px;border-top:1px solid var(--om-border);align-items:center;font-size:.72rem">
          <span><OmBadge kind="flag" :tone="c.tone">{{ c.kind }}</OmBadge></span>
          <div style="min-width:0;display:flex;flex-wrap:wrap;gap:4px 14px;font-family:var(--font-mono)">
            <div v-for="i in c.instances" :key="i.key" data-test="q-clone-loc" :title="i.path" @click="open(i)" v-hover="'background:var(--om-card-raised)'" style="min-width:0;display:flex;flex-direction:column;cursor:pointer;border-radius:4px;padding:1px 4px"><span style="color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ i.name }}</span><span style="font-size:.6rem;color:var(--om-text-muted)">{{ i.dir }}</span></div>
          </div>
          <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-value)">{{ c.lines }}</span>
          <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-value)">{{ c.copies }}</span>
          <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ c.tokens }}</span>
          <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-value)">{{ c.sim }}</span>
        </div>
      </template>
      <div v-else data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No duplicated code found for this commit.</div>
    </div>

    <!-- Dead Code -->
    <div v-if="QT === 'dead'" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px 8px"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)" data-test="q-section"><MetricTip metric="dead_code" :value="dead.length">Likely Dead Code · {{ dead.length }}</MetricTip></span><span style="font-size:.64rem;color:var(--om-text-muted)">static analysis can’t see reflection, dynamic imports or framework entry points<template v-if="dynamicCount"> · {{ dynamicCount }} possible dynamic use</template></span></div>
      <div v-for="d in dead" :key="d.key" data-test="q-dead" :data-path="d.path" @click="open(d)" v-hover="'background:var(--om-card-raised)'" style="display:flex;align-items:center;gap:10px;padding:7px 16px;border-top:1px solid var(--om-border);font-size:.72rem;cursor:pointer">
        <span style="font-family:var(--font-mono);color:var(--om-text-strong);min-width:130px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ d.name }}</span>
        <span style="font-family:var(--font-mono);color:var(--om-text-muted);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="d.loc">{{ d.loc }}</span>
        <OmBadge v-if="d.dynamic" data-test="q-dynamic" kind="flag" tone="yellow">Possible dynamic use</OmBadge>
        <span style="font-size:.66rem;color:var(--om-text-muted);white-space:nowrap">{{ d.reasonLabel }}</span>
        <span data-test="q-likely" title="Static analysis can’t see reflection, dynamic imports or framework entry points" style="font-size:.62rem;font-style:italic;color:var(--om-text-placeholder);white-space:nowrap">{{ d.likely }}</span>
      </div>
      <div v-if="!dead.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No likely dead code found for this commit.</div>
    </div>

    <!-- Type Safety -->
    <div v-if="QT === 'types'" style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="display:flex;align-items:center;gap:8px;padding:12px 16px 8px;flex-wrap:wrap"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);margin-right:auto" data-test="q-section"><MetricTip metric="smells">Type Safety &amp; Language Smells · signals, not a type checker</MetricTip></span>
        <span v-for="r in rules" :key="r.ruleId" style="font-family:var(--font-mono);font-size:.64rem;padding:1px 8px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ r.ruleId }} {{ r.count }}</span>
      </div>
      <div v-for="m in smells" :key="m.key" data-test="q-smell" :data-path="m.path" @click="open(m)" v-hover="'background:var(--om-card-raised)'" style="display:grid;grid-template-columns:72px minmax(0,1fr) minmax(0,1.2fr) 120px;gap:12px;padding:7px 16px;border-top:1px solid var(--om-border);align-items:center;font-size:.72rem;cursor:pointer">
        <span><OmBadge kind="flag" :tone="m.tone">{{ m.severity }}</OmBadge></span>
        <span style="font-family:var(--font-mono);color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="m.loc">{{ m.loc }}</span>
        <span style="color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="m.message">{{ m.message }}</span>
        <span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ m.rule }}</span>
      </div>
      <div v-if="!smells.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No type-safety or language smells found for this commit.</div>
    </div>

    <!-- Docs & TODOs -->
    <div v-if="QT === 'docs'" style="flex-shrink:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.6fr);gap:14px">
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden;align-self:start">
        <div style="padding:12px 16px 8px"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)" data-test="q-section"><MetricTip metric="undocumented_exports">Undocumented Exports</MetricTip></span></div>
        <div v-for="u in undoc" :key="u.key" data-test="q-undoc" :data-path="u.path" @click="open(u)" v-hover="'background:var(--om-card-raised)'" style="display:flex;flex-direction:column;gap:1px;padding:7px 16px;border-top:1px solid var(--om-border);cursor:pointer">
          <div style="display:flex;justify-content:space-between;gap:8px;font-family:var(--font-mono);font-size:.72rem"><span style="color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ u.path }}</span><span style="color:var(--om-warning)">{{ u.n }}</span></div>
          <span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ u.symbols }}</span>
        </div>
        <div v-if="!undoc.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">Every export is documented.</div>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
        <div style="display:flex;align-items:center;gap:8px;padding:12px 16px 8px"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);margin-right:auto" data-test="q-section"><MetricTip metric="todo_count">TODO / FIXME / HACK · oldest first</MetricTip></span>
          <span v-for="k in tags" :key="k.tag" style="font-family:var(--font-mono);font-size:.64rem;padding:1px 8px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ k.tag }} {{ k.count }}</span>
        </div>
        <div v-for="t in todos" :key="t.key" data-test="q-todo" :data-path="t.path" @click="open(t)" v-hover="'background:var(--om-card-raised)'" style="display:grid;grid-template-columns:64px minmax(0,1fr) 90px 60px;gap:12px;padding:8px 16px;border-top:1px solid var(--om-border);align-items:center;font-size:.72rem;cursor:pointer">
          <span><OmBadge kind="flag" :tone="t.tone">{{ t.tag }}</OmBadge></span>
          <div style="min-width:0;display:flex;flex-direction:column;gap:1px"><span style="color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ t.text }}</span><span style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted)">{{ t.loc }}</span></div>
          <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ t.author }}</span>
          <span data-test="q-todo-age" :data-aged="t.aged ? 'true' : 'false'" :style="{ fontFamily: 'var(--font-mono)', fontSize: '.7rem', textAlign: 'right', color: t.afg }"><MetricTip metric="todo_age">{{ t.age }}</MetricTip></span>
        </div>
        <div v-if="!todos.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">No TODO, FIXME or HACK comments found.</div>
      </div>
    </div>

    <!-- Tests -->
    <template v-if="QT === 'tests'">
      <div style="flex-shrink:0;display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px">
        <div v-for="t in tiles" :key="t.k" data-test="q-test-tile" style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:10px 14px;display:flex;flex-direction:column;gap:1px"><span style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><MetricTip :metric="STAT_METRIC[t.k]" :value="t.v">{{ t.k }}</MetricTip></span><span style="font-family:var(--font-mono);font-size:1.2rem;color:var(--om-text-strong)">{{ t.v }}</span><span style="font-size:.6rem;color:var(--om-text-muted)">{{ t.sub }}</span></div>
      </div>
      <div style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
        <div style="display:flex;justify-content:space-between;padding:12px 16px 8px"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)" data-test="q-section"><MetricTip metric="untested_files">Source Files Without Tests · by churn</MetricTip></span><span style="display:flex;align-items:center;gap:10px"><span style="font-size:.64rem;color:var(--om-text-muted)">matched by test naming and imports</span><button data-test="q-test-map" type="button" title="Open the test map of the repository (Diagrams → Test map)" @click="openTestMap" style="display:flex;align-items:center;gap:4px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.68rem;color:var(--om-mint);cursor:pointer"><span class="mdi mdi-test-tube"></span>Test map</button></span></div>
        <div v-for="u in untested" :key="u.key" data-test="q-untested" :data-path="u.path" @click="open(u)" v-hover="'background:var(--om-card-raised)'" style="display:flex;align-items:center;gap:10px;padding:7px 16px;border-top:1px solid var(--om-border);font-size:.72rem;cursor:pointer">
          <span style="font-family:var(--font-mono);color:var(--om-text-strong);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ u.path }}</span>
          <span style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ u.churn }}<template v-if="u.lines"> · {{ u.lines }}</template></span>
        </div>
        <div v-if="!untested.length" data-test="q-empty" style="padding:14px 16px;border-top:1px solid var(--om-border);font-size:.75rem;color:var(--om-text-muted)">Every source file has a test.</div>
      </div>
    </template>
  </div>
</template>
