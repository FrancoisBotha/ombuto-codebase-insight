<script setup>
// Dependencies screen (prototype `is.deps` block, lines 1386–1431) on real data
// (epic 8 FR-053, DEPHL-009): header counts, search, filter pills, sortable
// table and "Used In" links, from the dependencies:* IPC queries
// (src/main/queries/dependencyQueries.js) through the data seam. Packages that
// were not looked up (lookups off, offline, failed) show "Not checked". Package
// Size and Last Release have no data in the schema and show "-". "Used In"
// reads raw_import; without import data for the commit it shows "-".
// States: loading, unavailable (no repository), no supported lockfiles, loaded.
// Secrets tab (epic 9 FR-058, SECRT-006): the secrets:list findings (rule,
// file:line, masked preview, first-seen commit) in the same table pattern,
// CRITICAL / WARNING tones from the severity system, each row opening Files at
// the line. Empty state: nothing found, or the scan is off in Settings.
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import OmBadge from '../components/ds/OmBadge.vue';
import MetricTip from '../components/ds/MetricTip.vue';
import OriginNote from '../components/OriginNote.vue';
import {
  fetchDependencySummary, fetchDependencies, fetchDependencyAdvisories, fetchDependencyUsage,
  fetchSecretFindings, getSecretScan,
} from '../data/insightData.js';
import {
  DEP_COLUMNS, depHeader, depSubtitle, depPills, depRegistryNotice, depRow, filterDeps, sortDeps, packageKey, versionKey,
} from '../lib/depsModel.js';
import {
  SECRET_COLUMNS, secretRow, secretPills, filterSecrets, sortSecrets, secretEmpty,
} from '../lib/secretsModel.js';

const store = useInsightStore();
const repo = useRepoStore();
const S = store.state;

// --- data ----------------------------------------------------------------------

const summary = ref(null);
const list = ref([]);
const loaded = ref(false);
const usage = reactive({}); // packageKey → usedIn result (null: failed / no data)
const advisories = reactive({}); // versionKey → advisories[]
const open = ref(null); // versionKey of the row whose Used In list is expanded
const secrets = ref(null); // secrets:list result, or null (no bridge / failed)
const scanEnabled = ref(true); // Settings → Analysis "Secret scan"
let seq = 0;

/** Runs `fn` over `items` with at most `n` in flight; stops when `stop()` is true. */
async function pool(items, n, fn, stop) {
  let i = 0;
  const worker = async () => {
    while (i < items.length && !stop()) await fn(items[i++]);
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
}

async function load() {
  const s = ++seq;
  const [sum, res, sec, scan] = await Promise.all([
    fetchDependencySummary(), fetchDependencies({ filter: 'all' }), fetchSecretFindings(), getSecretScan(),
  ]);
  if (s !== seq) return;
  for (const k of Object.keys(usage)) delete usage[k];
  for (const k of Object.keys(advisories)) delete advisories[k];
  open.value = null;
  summary.value = sum;
  list.value = res?.rows ?? [];
  secrets.value = sec;
  scanEnabled.value = scan !== false;
  loaded.value = true;

  const rows = list.value;
  const vulnerable = rows.filter((r) => r.advisoryCount > 0);
  const packages = [...new Map(rows.map((r) => [packageKey(r), r])).values()];
  let noImports = false;
  await Promise.all([
    pool(vulnerable, 4, async (r) => {
      const a = await fetchDependencyAdvisories({ ecosystem: r.ecosystem, package: r.package, version: r.version });
      if (s === seq) advisories[versionKey(r)] = a?.advisories ?? [];
    }, () => s !== seq),
    pool(packages, 6, async (r) => {
      const u = await fetchDependencyUsage({ ecosystem: r.ecosystem, package: r.package });
      if (s !== seq) return;
      usage[packageKey(r)] = u;
      // No raw_import rows for the commit: every package answers the same.
      if (u && u.importsAvailable === false) noImports = true;
    }, () => s !== seq || noImports),
  ]);
  if (s === seq && noImports) for (const r of packages) usage[packageKey(r)] ??= { importsAvailable: false, files: [] };
}

onMounted(load);
// Re-read when another repository opens or a run finishes.
watch(() => [repo.repo?.repoId, repo.run?.status], () => load());

const state = computed(() => ({
  loading: !loaded.value,
  unavailable: loaded.value && !summary.value,
  empty: loaded.value && !!summary.value && list.value.length === 0,
  loaded: loaded.value && !!summary.value && list.value.length > 0,
}));

// --- view-model ----------------------------------------------------------------

const head = computed(() => depHeader(summary.value));
const subtitle = computed(() => (state.value.loaded ? depSubtitle(summary.value, list.value) : 'Lockfiles · advisories · licences'));
// DEPCK-005: one line when some packages lack a registry answer ('' hides it).
const registryNotice = computed(() => (state.value.loaded ? depRegistryNotice(summary.value) : ''));
const allRows = computed(() => list.value.map((r) => depRow(r, { advisories: advisories[versionKey(r)], usage: usage[packageKey(r)] })));
const rows = computed(() => sortDeps(filterDeps(allRows.value, S.depFilter, S.depQ), S.sortKey, S.sortDir));
const pills = computed(() => depPills(summary.value, S.depFilter).map((p) => ({
  ...p,
  bg: p.active ? 'var(--om-mint-tint-strong)' : 'transparent',
  fg: p.active ? 'var(--om-mint)' : 'var(--om-text-muted)',
  bd: p.active ? 'var(--om-mint)' : 'var(--om-border)',
  pick: () => store.setState({ depFilter: p.k }),
})));
const cols = computed(() => DEP_COLUMNS.map((c) => ({
  ...c,
  arrow: S.sortKey === c.k ? (S.sortDir > 0 ? 'mdi-arrow-up' : 'mdi-arrow-down') : '',
  fg: S.sortKey === c.k ? 'var(--om-text-strong)' : 'var(--om-text-muted)',
  pick: () => store.setState((s) => ({ sortKey: c.k, sortDir: s.sortKey === c.k ? -s.sortDir : c.dir })),
})));

const onQ = (e) => store.setState({ depQ: e.target.value });
const toggleUsed = (r) => { if (r.used.link) open.value = open.value === r.key ? null : r.key; };
const openFile = (f) => store.openFileAt(f.path, f.line, f.line);
const analyse = () => (repo.repo ? repo.refresh() : store.go('welcome'));
// --- tabs and the Secrets tab ----------------------------------------------------

const DT = computed(() => (S.depTab === 'secrets' ? 'secrets' : 'packages'));
const tabs = computed(() => [
  { k: 'packages', l: 'Packages', n: summary.value?.counts?.total ?? list.value.length },
  { k: 'secrets', l: 'Secrets', n: secrets.value?.total ?? 0 },
].map((t) => ({
  ...t,
  fg: DT.value === t.k ? 'var(--om-mint)' : 'var(--om-text-muted)',
  bd: DT.value === t.k ? 'var(--om-mint)' : 'transparent',
  pick: () => store.setState({ depTab: t.k }),
})));

const sFilter = ref('all');
const sQ = ref('');
const sSort = ref({ k: 'sev', dir: -1 });
const sAll = computed(() => (secrets.value?.findings ?? []).map(secretRow));
const sRows = computed(() => sortSecrets(filterSecrets(sAll.value, sFilter.value, sQ.value), sSort.value.k, sSort.value.dir));
const sEmpty = computed(() => (sAll.value.length ? null : secretEmpty({ scanEnabled: scanEnabled.value })));
const sPills = computed(() => secretPills(secrets.value, sFilter.value).map((p) => ({
  ...p,
  bg: p.active ? 'var(--om-mint-tint-strong)' : 'transparent',
  fg: p.active ? 'var(--om-mint)' : 'var(--om-text-muted)',
  bd: p.active ? 'var(--om-mint)' : 'var(--om-border)',
  pick: () => { sFilter.value = p.k; },
})));
const sCols = computed(() => SECRET_COLUMNS.map((c) => ({
  ...c,
  arrow: sSort.value.k === c.k ? (sSort.value.dir > 0 ? 'mdi-arrow-up' : 'mdi-arrow-down') : '',
  fg: sSort.value.k === c.k ? 'var(--om-text-strong)' : 'var(--om-text-muted)',
  pick: () => { sSort.value = { k: c.k, dir: sSort.value.k === c.k ? -sSort.value.dir : c.dir }; },
})));
const onSQ = (e) => { sQ.value = e.target.value; };
const openSecret = (r) => store.openFileAt(r.path, r.line, r.line);
const openSettings = () => store.go('settings');
const SGRID = '100px minmax(150px,1.2fr) minmax(200px,1.6fr) minmax(180px,1.4fr) minmax(180px,1.4fr)';

// Metric tooltips (epic 21 HELP-005, FR-148): the glossary id of each header
// count, tab, filter pill and metric column. Package, Current and Latest name
// the package; Size and Last Release have no data in the schema; the Secrets
// columns other than Severity describe one finding. None of those is a metric.
const COUNT_METRIC = { Critical: 'advisories', Warning: 'advisories', 'Major Behind': 'major_behind' };
const TAB_METRIC = { packages: 'package_count', secrets: 'secret_findings' };
const PILL_METRIC = { all: 'package_count', vuln: 'advisories', major: 'major_behind', license: 'license_flag', deprecated: 'deprecated_packages', registry: 'dependency_not_checked' };
const COL_METRIC = { status: 'major_behind', vulns: 'advisories', lic: 'license_flag', used: 'used_in' };
const SECRET_COL_METRIC = { sev: 'secret_findings' };
/** A MetricTip around `metric`'s element, or a plain span when it is not a metric. */
const tipWrap = (metric) => (metric ? { is: MetricTip, props: { metric } } : { is: 'span', props: {} });

const GRID = 'minmax(140px,1.3fr) 80px 80px 120px minmax(200px,2fr) minmax(110px,1fr) 70px 110px 70px';
const LOCKFILES = 'package-lock.json, yarn.lock, pnpm-lock.yaml, poetry.lock, requirements.txt, go.sum, Cargo.lock, Gemfile.lock, packages.lock.json, gradle.lockfile, pom.xml';
</script>

<template>
  <div data-test="dp-head" style="display:flex;align-items:center;gap:12px;padding:12px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0">
    <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto;min-width:0">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Dependencies</div>
      <div data-test="dp-sub" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ subtitle }}</div>
      <OriginNote :kind="DT === 'secrets' ? 'secrets' : 'dependencies'" />
    </div>
    <div v-if="state.loaded" style="display:flex;gap:16px">
      <div v-for="h in head" :key="h.k" data-test="dp-count" style="display:flex;flex-direction:column;align-items:flex-end"><span :style="{ fontFamily: 'var(--font-mono)', fontSize: '1rem', color: h.fg }">{{ h.v }}</span><span style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><MetricTip :metric="COUNT_METRIC[h.k]" :value="h.v">{{ h.k }}</MetricTip></span></div>
    </div>
  </div>

  <div v-if="!state.loading && !state.unavailable" data-test="dp-tabs" style="flex-shrink:0;display:flex;gap:4px;padding:0 20px;border-bottom:1px solid var(--om-border)">
    <MetricTip v-for="t in tabs" :key="t.k" :metric="TAB_METRIC[t.k]" :value="t.n"><button data-test="dp-tab" :data-tab="t.k" @click="t.pick" :style="{ display: 'flex', alignItems: 'center', gap: '7px', border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.8rem', fontWeight: 500, padding: '8px 12px 7px', cursor: 'pointer', color: t.fg, borderBottom: '2px solid ' + t.bd, marginBottom: '-1px', whiteSpace: 'nowrap' }">{{ t.l }}<span data-test="dp-tab-n" style="font-family:var(--font-mono);font-size:.64rem;padding:0 6px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">{{ t.n }}</span></button></MetricTip>
  </div>

  <div v-if="state.loading" data-test="dp-loading" style="flex:1;overflow:hidden;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
    <div style="display:flex;align-items:center;gap:8px;font-size:.75rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--om-teal)"></span>Loading dependencies…</div>
    <div style="height:34px;border-bottom:1px solid var(--om-border)"></div>
    <div style="height:260px;border-radius:8px;background:var(--om-card);border:1px solid var(--om-border)"></div>
  </div>

  <div v-else-if="state.unavailable || (state.empty && DT === 'packages')" :data-test="state.empty ? 'dp-empty' : 'dp-unavailable'" style="flex:1;display:flex;align-items:center;justify-content:center;padding:40px">
    <div style="max-width:460px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center">
      <div style="width:52px;height:52px;border-radius:999px;background:var(--om-inset);display:flex;align-items:center;justify-content:center"><span class="mdi mdi-package-variant-closed" style="font-size:1.6rem;color:var(--om-text-muted)"></span></div>
      <template v-if="state.empty">
        <div style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">No supported lockfiles found.</div>
        <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55;text-wrap:pretty">Dependencies are read from lockfiles at the analysed commit. None of the supported formats were found:</div>
        <div style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value);line-height:1.6">{{ LOCKFILES }}</div>
      </template>
      <template v-else>
        <div style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">No repository is open.</div>
        <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55;text-wrap:pretty">Open a repository to see its dependency health.</div>
      </template>
      <button @click="analyse" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.8rem;padding:6px 14px;border-radius:6px;cursor:pointer">{{ repo.repo ? 'Re-analyse' : 'Open Repository' }}</button>
    </div>
  </div>

  <!-- Secrets tab (FR-058) -->
  <div v-else-if="DT === 'secrets' && sEmpty" data-test="sc-empty" :data-kind="sEmpty.k" style="flex:1;display:flex;align-items:center;justify-content:center;padding:40px">
    <div style="max-width:460px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center">
      <div style="width:52px;height:52px;border-radius:999px;background:var(--om-inset);display:flex;align-items:center;justify-content:center"><span :class="'mdi ' + (sEmpty.k === 'off' ? 'mdi-shield-off-outline' : 'mdi-shield-check-outline')" style="font-size:1.6rem;color:var(--om-text-muted)"></span></div>
      <div style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">{{ sEmpty.title }}</div>
      <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55;text-wrap:pretty">{{ sEmpty.body }}</div>
      <button v-if="sEmpty.k === 'off'" data-test="sc-settings" @click="openSettings" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.8rem;padding:6px 14px;border-radius:6px;cursor:pointer">Open Settings</button>
      <button v-else @click="analyse" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.8rem;padding:6px 14px;border-radius:6px;cursor:pointer">Re-analyse</button>
    </div>
  </div>

  <template v-else-if="DT === 'secrets'">
    <div style="display:flex;align-items:center;gap:8px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-wrap:wrap;flex-shrink:0">
      <div style="position:relative;width:240px"><span class="mdi mdi-magnify" style="position:absolute;left:9px;top:50%;transform:translateY(-50%);color:var(--om-text-muted)"></span><input data-test="sc-search" class="om-input" :value="sQ" @input="onSQ" placeholder="Filter by file or rule" style="padding-left:28px;padding-top:5px;padding-bottom:5px;font-size:.78rem"></div>
      <button v-for="f in sPills" :key="f.k" data-test="sc-pill" :data-filter="f.k" @click="f.pick" :style="{ display: 'flex', alignItems: 'center', gap: '6px', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '999px', cursor: 'pointer', background: f.bg, color: f.fg, border: '1px solid ' + f.bd }">{{ f.l }}<span style="font-family:var(--font-mono);font-size:.64rem;opacity:.75">{{ f.n }}</span></button>
      <span v-if="!scanEnabled" data-test="sc-off-note" style="font-size:.68rem;color:var(--om-warning)">Secret scan is off in Settings · showing the last scan</span>
      <span data-test="sc-shown" style="margin-left:auto;font-size:.68rem;color:var(--om-text-muted)">{{ sRows.length }} shown · click a row to open it in Files</span>
    </div>
    <div style="flex:1;min-height:0;overflow:auto">
      <div data-test="sc-table" style="min-width:900px">
        <div :style="{ position: 'sticky', top: 0, zIndex: 2, display: 'grid', gridTemplateColumns: SGRID, gap: '12px', padding: '8px 20px', background: 'var(--om-surface)', borderBottom: '1px solid var(--om-border)' }">
          <component :is="tipWrap(SECRET_COL_METRIC[c.k]).is" v-for="c in sCols" :key="c.k" v-bind="tipWrap(SECRET_COL_METRIC[c.k]).props"><button data-test="sc-col" :data-col="c.k" @click="c.pick" :style="{ display: 'inline-flex', alignItems: 'center', gap: '3px', justifyContent: 'flex-start', border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: '.62rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.5px', color: c.fg, textAlign: 'left' }">{{ c.l }}<span :class="'mdi ' + c.arrow"></span></button></component>
        </div>
        <div v-for="r in sRows" :key="r.key" data-test="sc-row" :data-path="r.path" :data-line="r.line" role="button" tabindex="0" :title="'Open ' + r.loc + ' in Files'" @click="openSecret(r)" @keydown.enter="openSecret(r)" v-hover="'background:var(--om-surface)'" :style="{ display: 'grid', gridTemplateColumns: SGRID, gap: '12px', padding: '8px 20px', borderBottom: '1px solid var(--om-border)', alignItems: 'center', fontSize: '.76rem', cursor: 'pointer' }">
          <span><OmBadge data-test="sc-sev" kind="flag" :tone="r.sev.tone" :icon="r.sev.icon.replace(/^mdi-/, '')">{{ r.sev.label }}</OmBadge></span>
          <span style="color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="r.ruleId">{{ r.rule }}</span>
          <span data-test="sc-loc" style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-teal);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left" :title="r.loc"><bdi>{{ r.loc }}</bdi></span>
          <span data-test="sc-preview" style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="r.preview">{{ r.preview }}</span>
          <div v-if="r.first" data-test="sc-first" style="display:flex;flex-direction:column;min-width:0" :title="r.first.full + (r.first.subject ? ' · ' + r.first.subject : '')"><span style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-strong)">{{ r.first.sha }}<span v-if="r.first.date" style="color:var(--om-text-muted)"> · {{ r.first.date }}</span></span><span style="font-size:.62rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.first.subject }}</span></div>
          <span v-else data-test="sc-first" title="No blame for this line" style="font-family:var(--font-mono);color:var(--om-text-placeholder)">-</span>
        </div>
        <div v-if="!sRows.length" data-test="sc-nomatch" style="padding:40px;text-align:center;font-size:.8rem;color:var(--om-text-muted)">No findings match this filter.</div>
      </div>
    </div>
  </template>

  <template v-else>
    <div style="display:flex;align-items:center;gap:8px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-wrap:wrap;flex-shrink:0">
      <div style="position:relative;width:240px"><span class="mdi mdi-magnify" style="position:absolute;left:9px;top:50%;transform:translateY(-50%);color:var(--om-text-muted)"></span><input data-test="dp-search" class="om-input" :value="S.depQ" @input="onQ" placeholder="Filter packages" style="padding-left:28px;padding-top:5px;padding-bottom:5px;font-size:.78rem"></div>
      <MetricTip v-for="f in pills" :key="f.k" :metric="PILL_METRIC[f.k]" :value="f.n"><button data-test="dp-pill" :data-filter="f.k" @click="f.pick" :style="{ display: 'flex', alignItems: 'center', gap: '6px', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '999px', cursor: 'pointer', background: f.bg, color: f.fg, border: '1px solid ' + f.bd }">{{ f.l }}<span data-test="dp-pill-n" style="font-family:var(--font-mono);font-size:.64rem;opacity:.75">{{ f.n }}</span></button></MetricTip>
      <span data-test="dp-shown" style="margin-left:auto;font-size:.68rem;color:var(--om-text-muted)">{{ rows.length }} shown · click a column to sort</span>
    </div>
    <div v-if="registryNotice" data-test="dp-registry-notice" :title="registryNotice" style="flex-shrink:0;display:flex;align-items:center;gap:6px;padding:6px 20px;border-bottom:1px solid var(--om-border);font-size:.7rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden"><span class="mdi mdi-information-outline" style="color:var(--om-warning)"></span><span style="overflow:hidden;text-overflow:ellipsis">{{ registryNotice }}</span></div>
    <div style="flex:1;min-height:0;overflow:auto">
      <div style="min-width:1000px">
        <div :style="{ position: 'sticky', top: 0, zIndex: 2, display: 'grid', gridTemplateColumns: GRID, gap: '12px', padding: '8px 20px', background: 'var(--om-surface)', borderBottom: '1px solid var(--om-border)' }">
          <component :is="tipWrap(COL_METRIC[c.k]).is" v-for="c in cols" :key="c.k" v-bind="tipWrap(COL_METRIC[c.k]).props" :style="{ textAlign: c.al }"><button data-test="dp-col" :data-col="c.k" @click="c.pick" :style="{ display: 'inline-flex', alignItems: 'center', gap: '3px', justifyContent: c.al === 'right' ? 'flex-end' : 'flex-start', border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: '.62rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.5px', color: c.fg, textAlign: c.al }">{{ c.l }}<span :class="'mdi ' + c.arrow"></span></button></component>
        </div>
        <template v-for="r in rows" :key="r.key">
          <div data-test="dp-row" :data-package="r.name" v-hover="'background:var(--om-surface)'" :style="{ display: 'grid', gridTemplateColumns: GRID, gap: '12px', padding: '8px 20px', borderBottom: '1px solid var(--om-border)', alignItems: 'center', fontSize: '.76rem' }">
            <div style="display:flex;flex-direction:column;min-width:0"><span style="font-family:var(--font-mono);font-weight:500;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="r.name">{{ r.name }}</span><span style="font-size:.6rem;color:var(--om-text-muted)">{{ r.scope }}</span></div>
            <span style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="r.cur">{{ r.cur }}</span>
            <span data-test="dp-latest" :style="{ fontFamily: r.registryChecked ? 'var(--font-mono)' : 'inherit', fontSize: r.registryChecked ? undefined : '.7rem', color: r.registryChecked ? 'var(--om-text-muted)' : 'var(--om-text-placeholder)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }" :title="r.latest">{{ r.latest }}</span>
            <span><OmBadge data-test="dp-status" kind="flag" :tone="r.status.tone">{{ r.status.l }}</OmBadge></span>
            <div style="display:flex;align-items:center;gap:8px;min-width:0">
              <template v-if="r.hasV"><OmBadge kind="flag" :tone="r.vT" icon="shield-alert-outline">{{ r.vL }}</OmBadge><span style="font-size:.7rem;color:var(--om-text-value);white-space:nowrap;overflow:hidden;text-overflow:ellipsis" :title="r.vD">{{ r.vD }}</span></template>
              <span v-else-if="r.checked" style="font-size:.7rem;color:var(--om-text-placeholder)">None known</span>
              <span v-else style="font-size:.7rem;color:var(--om-text-placeholder)">Not checked</span>
            </div>
            <div style="display:flex;flex-direction:column;min-width:0"><span :style="{ fontFamily: 'var(--font-mono)', fontSize: '.72rem', color: r.licFg, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }" :title="r.lic">{{ r.lic }}</span><span v-if="r.licNote" style="font-size:.62rem;color:var(--om-warning)">{{ r.licNote }}</span></div>
            <span data-test="dp-size" style="font-family:var(--font-mono);text-align:right;color:var(--om-text-placeholder)">{{ r.size }}</span>
            <span data-test="dp-rel" style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-placeholder)">{{ r.rel }}</span>
            <button v-if="r.used.link" data-test="dp-used" @click="toggleUsed(r)" :title="'Show the files that import ' + r.name" style="justify-self:end;border:none;background:transparent;padding:0;cursor:pointer;font-family:var(--font-mono);font-size:.76rem;color:var(--om-teal);text-decoration:underline;text-underline-offset:2px">{{ r.used.text }}</button>
            <span v-else data-test="dp-used" style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ r.used.text }}</span>
          </div>
          <div v-if="open === r.key" data-test="dp-used-list" style="display:flex;flex-wrap:wrap;gap:4px 14px;padding:6px 20px 8px;border-bottom:1px solid var(--om-border);background:var(--om-inset)">
            <span style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);align-self:center">Imported in</span>
            <button v-for="f in r.used.files" :key="f.path" data-test="dp-used-file" @click="openFile(f)" :title="f.specifier + ' · line ' + f.line" v-hover="'background:var(--om-card-raised)'" style="border:none;background:transparent;padding:1px 4px;border-radius:4px;cursor:pointer;font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-strong)">{{ f.path }}</button>
          </div>
        </template>
        <div v-if="!rows.length" data-test="dp-nomatch" style="padding:40px;text-align:center;font-size:.8rem;color:var(--om-text-muted)">No packages match this filter.</div>
      </div>
    </div>
  </template>
</template>
