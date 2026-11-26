<script setup>
// Settings → Databases (epic 37 FR-204, DBTAB-003).
// databases:list returns folders and sizes at once. databases:stats then fills
// each row, so a large database never blocks the table. Formatting and sorting
// live in lib/databasesModel.js. Deletion shares its confirmation with Welcome.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useRepoStore } from '../../stores/repoStore.js';
import DatabaseDeleteDialog from './DatabaseDeleteDialog.vue';
import {
  DATABASE_COLUMNS,
  DEFAULT_DATABASE_SORT,
  databaseBadges,
  databaseTotalsParts,
  formatDatabaseSize,
  formatLastAnalysed,
  nextDatabaseSort,
  repositoryName,
  repositoryPathText,
  sortDatabaseRows,
  statePresentation,
} from '../../lib/databasesModel.js';

const store = useInsightStore();
const repoStore = useRepoStore();
const actionMenu = ref(null);
const deletion = ref(null);
function isRunning(row) {
  return row.isRunning || (repoStore.repo?.repoId === row.repoId && repoStore.inFlight);
}
function requestDelete(row, action) {
  if (isRunning(row) || repoStore.busy) return;
  deletion.value = { repository: row, action };
  actionMenu.value = null;
}
async function deleted() {
  deletion.value = null;
  await load();
}
const rows = ref([]);
const totals = ref({ count: 0, databaseBytes: 0, modelsBytes: 0 });
const sort = ref({ ...DEFAULT_DATABASE_SORT });
const error = ref('');
const refreshing = ref(false);
const loaded = ref(false);
let generation = 0;

const totalsParts = computed(() => databaseTotalsParts(totals.value));
const viewRows = computed(() => sortDatabaseRows(rows.value, sort.value.key, sort.value.dir).map((row) => {
  const pending = row.statsLoaded !== true;
  const state = pending ? null : statePresentation(row);
  return {
    row,
    name: repositoryName(row),
    pathText: repositoryPathText(row),
    size: formatDatabaseSize(row.sizeBytes),
    badges: databaseBadges(row),
    snapshots: pending ? '' : (Number.isFinite(row.snapshotCount) ? String(row.snapshotCount) : '—'),
    lastAnalysed: pending ? '' : formatLastAnalysed(row.lastRunFinishedAt),
    state,
    pending,
  };
}));

function ariaSort(key) {
  if (sort.value.key !== key) return 'none';
  return sort.value.dir < 0 ? 'descending' : 'ascending';
}

function badgeClass(badge) {
  if (badge.tone === 'muted-red') return '';
  const tone = badge.tone === 'info' ? 'blue' : badge.tone;
  return `om-badge om-badge--flag om-tone-${tone}`;
}

const STATE_COLOR = { muted: 'var(--om-text-muted)', info: 'var(--om-tone-blue-fg)', danger: 'var(--om-danger)' };

function openEmbeddingModels() {
  store.go('settings', { stab: 'general', sanchor: 'embedding-model' });
}

async function fillOne(repoId, gen) {
  let result;
  try {
    result = await window.insight?.databases?.stats?.(repoId);
  } catch {
    return;
  }
  if (gen !== generation || !result?.ok || !result.database) return;
  const index = rows.value.findIndex((row) => row.repoId === repoId);
  if (index >= 0) rows.value[index] = result.database;
}

async function load() {
  if (refreshing.value) return;
  const gen = ++generation;
  refreshing.value = true;
  error.value = '';
  let result;
  try {
    if (typeof window.insight?.databases?.list !== 'function') {
      throw new Error('The application bridge is not available in this window.');
    }
    result = await window.insight.databases.list();
  } catch (err) {
    if (gen !== generation) return;
    error.value = err?.message || 'Could not list the databases.';
    refreshing.value = false;
    loaded.value = true;
    return;
  }
  if (gen !== generation) return;
  if (!result?.ok) {
    error.value = result?.message || 'Could not list the databases.';
    refreshing.value = false;
    loaded.value = true;
    return;
  }
  const listed = Array.isArray(result.databases) ? result.databases.map((row) => ({ ...row })) : [];
  rows.value = listed;
  totals.value = result.totals ?? {
    count: listed.length,
    databaseBytes: listed.reduce((sum, row) => sum + (Number(row.sizeBytes) || 0), 0),
    modelsBytes: 0,
  };
  refreshing.value = false;
  loaded.value = true;
  await Promise.all(listed.filter((row) => row.statsLoaded !== true).map((row) => fillOne(row.repoId, gen)));
}

onMounted(load);
onBeforeUnmount(() => { generation += 1; });
</script>

<template>
  <div data-databases-tab style="display:flex;flex-direction:column;gap:12px">
    <div data-databases-header style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:14px 16px;display:flex;align-items:center;gap:16px">
      <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:3px">
        <span style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Local databases</span>
        <span data-databases-totals style="font-size:.76rem;color:var(--om-text-muted)">{{ totalsParts.before }}<a data-databases-models-link href="#" @click.prevent="openEmbeddingModels" style="color:var(--om-teal);text-decoration:none">{{ totalsParts.link }}</a>{{ totalsParts.after }}</span>
      </div>
      <button type="button" data-databases-refresh :disabled="refreshing" @click="load" style="border:1px solid var(--om-border);background:transparent;color:var(--om-text);font-family:inherit;font-size:.76rem;font-weight:500;padding:6px 12px;border-radius:6px;cursor:pointer">Refresh</button>
    </div>

    <p v-if="error" role="alert" data-databases-error style="margin:0;font-size:.76rem;color:var(--om-danger)">{{ error }}</p>

    <div data-databases-table style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <table style="width:100%;border-collapse:collapse;font-size:.78rem">
        <thead>
          <tr style="background:var(--om-surface)">
            <th v-for="col in DATABASE_COLUMNS" :key="col.key" scope="col" :style="{ textAlign: col.align, padding: 0 }">
              <button type="button" :data-sort="col.key" :aria-sort="ariaSort(col.key)" @click="sort = nextDatabaseSort(sort, col.key)" :style="{ display: 'block', width: '100%', border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.66rem', fontWeight: 600, letterSpacing: '.04em', textTransform: 'uppercase', color: sort.key === col.key ? 'var(--om-text-strong)' : 'var(--om-text-muted)', textAlign: col.align, padding: '10px 12px', cursor: 'pointer' }">{{ col.label }}</button>
            </th>
            <th scope="col" style="width:44px;padding:10px 8px"></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="view in viewRows" :key="view.row.repoId" data-db-row :data-repo-id="view.row.repoId" style="border-top:1px solid var(--om-border)">
            <td style="padding:10px 12px;vertical-align:top">
              <div style="display:flex;flex-direction:column;gap:3px;min-width:0">
                <span data-db-name style="font-weight:600;color:var(--om-text-strong)">{{ view.name }}</span>
                <span v-if="view.pathText" data-db-path style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-muted);word-break:break-all">{{ view.pathText }}</span>
                <span style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">
                  <span v-for="badge in view.badges" :key="badge.id" :data-db-badge="badge.id" :data-tone="badge.tone" :class="badgeClass(badge)" :style="badge.tone === 'muted-red' ? 'color:var(--om-danger);opacity:.7;font-size:.7rem;font-weight:600' : null"><span v-if="badge.spinner" class="mdi mdi-loading mdi-spin"></span>{{ badge.label }}</span>
                </span>
              </div>
            </td>
            <td data-db-size style="padding:10px 12px;vertical-align:top;text-align:right;font-variant-numeric:tabular-nums;color:var(--om-text)">{{ view.size }}</td>
            <td data-db-snapshots :data-db-pending="view.pending ? 'true' : undefined" style="padding:10px 12px;vertical-align:top;color:var(--om-text)">{{ view.snapshots }}</td>
            <td data-db-last style="padding:10px 12px;vertical-align:top;color:var(--om-text)">{{ view.lastAnalysed }}</td>
            <td style="padding:10px 12px;vertical-align:top">
              <span v-if="view.state" data-db-state :data-tone="view.state.tone" :title="view.state.tooltip || undefined" :style="{ color: STATE_COLOR[view.state.tone] || 'var(--om-text)' }">{{ view.state.label }}</span>
              <span v-else data-db-state></span>
            </td>
            <td style="padding:6px 8px;vertical-align:top;text-align:right">
              <button type="button" data-db-actions aria-label="Actions" aria-haspopup="menu" :aria-expanded="actionMenu === view.row.repoId" @click="actionMenu = actionMenu === view.row.repoId ? null : view.row.repoId" style="border:none;background:transparent;color:var(--om-text-muted);cursor:pointer;padding:4px;border-radius:4px">
                <span class="mdi mdi-dots-vertical"></span>
              </button>
              <div v-if="actionMenu === view.row.repoId" role="menu" @keydown.esc.stop="actionMenu = null" style="display:flex;flex-direction:column;gap:6px;align-items:flex-end">
                <button v-if="view.row.tracked !== false" type="button" role="menuitem" data-db-delete class="om-btn om-btn--secondary" :disabled="isRunning(view.row) || repoStore.busy" :title="isRunning(view.row) ? 'Wait for the analysis to finish' : undefined" @click="requestDelete(view.row, 'delete')">Delete data</button>
                <button type="button" role="menuitem" data-db-forget class="om-btn om-btn--secondary" :disabled="isRunning(view.row) || repoStore.busy" :title="isRunning(view.row) ? 'Wait for the analysis to finish' : undefined" @click="requestDelete(view.row, 'forget')">{{ view.row.tracked === false ? 'Delete' : 'Forget repository' }}</button>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
      <div v-if="loaded && !error && viewRows.length === 0" data-databases-empty style="padding:16px;font-size:.76rem;color:var(--om-text-muted)">No repository databases.</div>
    </div>
    <DatabaseDeleteDialog v-if="deletion" :repository="deletion.repository" :action="deletion.action" @cancel="deletion = null" @deleted="deleted" />
  </div>
</template>
