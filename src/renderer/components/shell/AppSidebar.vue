<script setup>
// Sidebar navigation (prototype lines 60–130).
import { computed, ref, onBeforeUnmount } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useRepoStore } from '../../stores/repoStore.js';
import { NAV } from '../../lib/constants.js';
import { formatRelative, shortSha } from '../../lib/indexingModel.js';
import RepoColorDot from './RepoColorDot.vue';

const store = useInsightStore();
const repoStore = useRepoStore();
const S = store.state;

const repoName = computed(() => repoStore.repo?.name || '');
// Health pill (epic 5 FR-032): the open repo's real score and tone from the
// score query; a neutral dash until the repo has a report snapshot.
const pill = computed(() => {
  const s = repoStore.score;
  if (!s || typeof s.score !== 'number') return { text: '—', tone: 'neutral', tip: 'Health score: not analysed yet' };
  const tone = s.tone || 'neutral';
  return {
    text: String(Math.round(s.score)),
    tone,
    tip: 'Health score ' + Math.round(s.score) + (s.label ? ' · ' + s.label : '') + (s.provisional ? ' (provisional)' : ''),
  };
});
// Footer "Analysed … · <sha>": real analysed time and HEAD; live while a run is in flight.
const footer = computed(() => {
  const repo = repoStore.repo;
  const run = repoStore.run;
  const sha = shortSha(repo?.headSha);
  if (run.status === 'running') return { icon: 'mdi-loading mdi-spin', fg: 'var(--om-teal)', text: 'Analysing… ' + Math.round(repoStore.progress * 100) + '%' + (sha ? ' · ' + sha : '') };
  if (run.status === 'failed') return { icon: 'mdi-alert-circle-outline', fg: 'var(--om-danger)', text: 'Analysis failed' + (sha ? ' · ' + sha : '') };
  const at = repoStore.info?.analysedAt ?? repo?.lastAnalysedAt ?? null;
  return { icon: 'mdi-check-circle-outline', fg: 'var(--om-mint)', text: 'Analysed ' + formatRelative(at) + (sha ? ' · ' + sha : '') };
});

const nav = computed(() =>
  NAV.map((n) => ({
    ...n,
    cls: 'om-board-item' + (store.scr === n.id ? ' is-active' : ''),
    ccls: 'om-collapsed-item' + (store.scr === n.id ? ' is-active' : ''),
    tip: n.hint ? n.label + '  ' + n.hint : n.label,
    // Epic 32 FR-188: the Analysis Pipeline item spins while a run is in flight.
    busy: n.id === 'indexing' && repoStore.inFlight,
    go: () => store.go(n.id),
  })),
);
const groups = computed(() => [
  { label: 'Core Insights', pad: '6px 16px 4px', items: nav.value.filter((n) => n.g === 'c') },
  // CORNAV-003: Codebase (Commit History, Files) replaces History, after Core Insights.
  { label: 'Codebase', pad: '12px 16px 4px', items: nav.value.filter((n) => n.g === 'b') },
  { label: 'Analyse', pad: '12px 16px 4px', items: nav.value.filter((n) => n.g === 'a') },
  { label: 'Understand', pad: '12px 16px 4px', items: nav.value.filter((n) => n.g === 'u') },
  // EGRS-005 (epic 35): Security (epic 29's Security screen and External Service Calls).
  { label: 'Security', pad: '12px 16px 4px', items: nav.value.filter((n) => n.g === 'x') },
  // Share Report (NAV group 's') is hidden from the sidebar; Overview's Share
  // button and the command palette still open it.
]);
// PIPE-009: Analysis Pipeline (NAV group 'r') is not a sidebar group; it sits in
// the Repository block, directly below Repository Settings.
const pipelineItem = computed(() => nav.value.find((n) => n.id === 'indexing'));
const sidebarCls = computed(() => 'om-sidebar' + (S.collapsed ? ' om-sidebar--collapsed' : ''));
const settingsCls = computed(() => 'om-board-item' + (store.scr === 'settings' ? ' is-active' : ''));
const settingsCCls = computed(() => 'om-collapsed-item' + (store.scr === 'settings' ? ' is-active' : ''));
// Epic 33 FR-190 (REPSET-003): Repository Settings, under the Repository header
// (and under the repo icon in the collapsed rail). The sidebar only renders
// with a repo open (App.vue), so the item never shows on Welcome.
const repoSettingsCls = computed(() => 'om-board-item' + (store.scr === 'repo-settings' ? ' is-active' : ''));
const repoSettingsCCls = computed(() => 'om-collapsed-item' + (store.scr === 'repo-settings' ? ' is-active' : ''));
const repoOpen = computed(() => !!repoStore.repo && store.scr !== 'welcome');
const goRepoSettings = () => store.openRepoSettings();
const toggleDrawer = () => store.setState((s) => ({ collapsed: !s.collapsed }));
const goSettings = () => store.go('settings');
// FR-090: incremental re-analysis, like ⌘R; the footer shows its progress.
const reanalyse = () => repoStore.reanalyse();

// --- Repository switcher (OPINV-009) -------------------------------------------
// The Repository header (or the collapsed rail's repo icon) opens a menu of the
// recent repositories, plus Open Folder… and All repositories… (Welcome). The
// menu is position:fixed so the sidebar's overflow:hidden doesn't clip it.
const WAIT_HINT = 'Wait for the analysis to finish';
const root = ref(null);
const switcherOpen = ref(false);
const menuPos = ref({ top: '0px', left: '0px' });
const locked = computed(() => repoStore.indexing);

const switcherRows = computed(() => {
  const currentId = repoStore.repo?.repoId ?? null;
  return repoStore.recents
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (b.e.lastOpenedAt ?? 0) - (a.e.lastOpenedAt ?? 0) || a.i - b.i)
    .map(({ e }) => {
      const current = e.repoId === currentId;
      const disabled = current || locked.value;
      return {
        id: e.repoId,
        name: e.displayName || e.path,
        path: e.path,
        // Epic 33 FR-191: the repo's title bar colour as a dot; null shows none.
        color: repoStore.recentColors[e.repoId] ?? null,
        when: e.lastAnalysedAt ? 'Analysed ' + formatRelative(e.lastAnalysedAt) : 'Not analysed yet',
        current,
        disabled,
        tip: current ? 'Current repository' : locked.value ? WAIT_HINT : e.path,
        pick: () => {
          if (disabled) return;
          closeSwitcher();
          repoStore.openPath(e.path);
        },
      };
    });
});

function onDocMouseDown(e) {
  if (root.value && !root.value.contains(e.target)) closeSwitcher();
}
function onDocKey(e) {
  if (e.key === 'Escape') closeSwitcher();
}
function openSwitcher(anchor) {
  const r = anchor?.getBoundingClientRect?.();
  if (r) {
    menuPos.value = S.collapsed
      ? { top: r.top + 'px', left: r.right + 6 + 'px' }
      : { top: r.bottom + 4 + 'px', left: r.left + 'px' };
  }
  switcherOpen.value = true;
  repoStore.loadRecents();
  document.addEventListener('mousedown', onDocMouseDown);
  window.addEventListener('keydown', onDocKey);
}
function closeSwitcher() {
  switcherOpen.value = false;
  document.removeEventListener('mousedown', onDocMouseDown);
  window.removeEventListener('keydown', onDocKey);
}
const toggleSwitcher = (e) => (switcherOpen.value ? closeSwitcher() : openSwitcher(e?.currentTarget));
const switcherOpenFolder = () => {
  if (locked.value) return;
  closeSwitcher();
  repoStore.openDialog();
};
const switcherAll = () => {
  closeSwitcher();
  store.go('welcome');
};
onBeforeUnmount(closeSwitcher);
</script>

<template>
  <div ref="root" :class="sidebarCls" style="height:auto">
    <template v-if="!S.collapsed">
      <div style="display:flex;align-items:center;gap:8px;padding:10px 12px 10px 16px;border-bottom:1px solid rgba(255,255,255,.06);min-height:48px">
        <div data-sidebar-repo-header role="button" aria-haspopup="menu" :aria-expanded="switcherOpen ? 'true' : 'false'" title="Switch repository" @click="toggleSwitcher" style="flex:1;min-width:0;display:flex;flex-direction:column;cursor:pointer">
          <span style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:rgba(255,255,255,.3)">Repository</span>
          <span style="display:flex;align-items:center;gap:4px;min-width:0">
            <span data-sidebar-repo style="font-family:var(--font-mono);font-size:.78rem;color:rgba(255,255,255,.85);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ repoName }}</span>
            <span class="mdi mdi-unfold-more-horizontal" style="font-size:.85rem;color:rgba(255,255,255,.35)"></span>
          </span>
        </div>
        <span data-health-pill :data-tone="pill.tone" :style="{ fontFamily: 'var(--font-mono)', fontSize: '.7rem', fontWeight: 600, padding: '1px 6px', borderRadius: '999px', background: 'var(--om-tone-' + pill.tone + '-bg)', color: 'var(--om-tone-' + pill.tone + '-fg)' }" :title="pill.tip">{{ pill.text }}</span>
        <button class="om-ghost-icon" @click="toggleDrawer" title="Collapse  ⌘B"><span class="mdi mdi-chevron-double-left"></span></button>
      </div>
      <div v-if="repoOpen" data-sidebar-repo-settings style="padding:6px 0;border-bottom:1px solid rgba(255,255,255,.06)">
        <div data-nav-repo-settings :class="repoSettingsCls" @click="goRepoSettings">
          <span class="om-board-icon"><span class="mdi mdi-folder-cog-outline"></span></span>
          <span style="flex:1">Repository Settings</span>
        </div>
        <div :data-nav="pipelineItem.id" :class="pipelineItem.cls" @click="pipelineItem.go">
          <span class="om-board-icon"><span :class="'mdi mdi-' + pipelineItem.icon"></span></span>
          <span style="flex:1">{{ pipelineItem.label }}</span>
          <span v-if="pipelineItem.busy" data-nav-busy class="mdi mdi-loading mdi-spin" style="font-size:.6rem;color:var(--om-teal)" title="Analysis running"></span>
        </div>
      </div>
      <div style="flex:1;overflow:auto;padding:8px 0;display:flex;flex-direction:column;gap:2px">
        <template v-for="g in groups" :key="g.label">
          <div :style="{ fontSize: '.6rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.04em', color: 'rgba(255,255,255,.28)', padding: g.pad }">{{ g.label }}</div>
          <div v-for="n in g.items" :key="n.id" :data-nav="n.id" :class="n.cls" @click="n.go">
            <span class="om-board-icon"><span :class="'mdi mdi-' + n.icon"></span></span>
            <span style="flex:1">{{ n.label }}</span>
            <span v-if="n.busy" data-nav-busy class="mdi mdi-loading mdi-spin" style="font-size:.6rem;color:var(--om-teal)" title="Analysis running"></span>
            <span v-if="n.hint" style="font-family:var(--font-mono);font-size:.6rem;color:rgba(255,255,255,.25)">{{ n.hint }}</span>
          </div>
        </template>
      </div>
      <div style="border-top:1px solid rgba(255,255,255,.06);padding:8px 0">
        <div :class="settingsCls" @click="goSettings">
          <span class="om-board-icon"><span class="mdi mdi-cog-outline"></span></span>
          <span style="flex:1">Settings</span>
          <span style="font-family:var(--font-mono);font-size:.6rem;color:rgba(255,255,255,.25)">⌘,</span>
        </div>
        <div data-sidebar-footer style="padding:6px 16px 2px;font-size:.65rem;color:rgba(255,255,255,.35);display:flex;align-items:center;gap:6px">
          <span :class="'mdi ' + footer.icon" :style="{ color: footer.fg }"></span>
          <span style="flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ footer.text }}</span>
          <span data-sidebar-refresh role="button" @click="reanalyse" style="cursor:pointer;color:rgba(255,255,255,.55)" title="Re-analyse  ⌘R"><span class="mdi mdi-refresh"></span></span>
        </div>
      </div>
    </template>
    <template v-else>
      <div style="display:flex;justify-content:center;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.06)">
        <button class="om-ghost-icon" @click="toggleDrawer" title="Expand  ⌘B"><span class="mdi mdi-chevron-double-right"></span></button>
      </div>
      <div data-rail-repo :class="'om-collapsed-item' + (switcherOpen ? ' is-active' : '')" @click="toggleSwitcher" :title="'Repository: ' + repoName" style="margin-top:6px"><span class="mdi mdi-source-repository"></span></div>
      <div v-if="repoOpen" data-rail-repo-settings :class="repoSettingsCCls" @click="goRepoSettings" title="Repository settings"><span class="mdi mdi-folder-cog-outline"></span></div>
      <div v-if="repoOpen" :data-nav="pipelineItem.id" :class="pipelineItem.ccls" @click="pipelineItem.go" :title="pipelineItem.tip" style="position:relative">
        <span :class="'mdi mdi-' + pipelineItem.icon"></span>
        <span v-if="pipelineItem.busy" data-nav-busy class="mdi mdi-loading mdi-spin" style="font-size:.6rem;color:var(--om-teal);position:absolute;top:2px;right:6px;line-height:1"></span>
      </div>
      <div style="flex:1;padding:6px 0">
        <template v-for="g in groups" :key="g.label">
          <div v-for="n in g.items" :key="n.id" :data-nav="n.id" :class="n.ccls" @click="n.go" :title="n.tip" style="position:relative">
            <span :class="'mdi mdi-' + n.icon"></span>
            <span v-if="n.busy" data-nav-busy class="mdi mdi-loading mdi-spin" style="font-size:.6rem;color:var(--om-teal);position:absolute;top:2px;right:6px;line-height:1"></span>
          </div>
        </template>
      </div>
      <div :class="settingsCCls" @click="goSettings" title="Settings  ⌘," style="margin-bottom:8px"><span class="mdi mdi-cog-outline"></span></div>
    </template>
    <div v-if="switcherOpen" data-repo-switcher role="menu" :style="{ position: 'fixed', top: menuPos.top, left: menuPos.left, zIndex: 1250, width: '320px', maxHeight: '60vh', overflow: 'auto', background: 'var(--om-dialog)', border: '1px solid var(--om-border)', borderRadius: '8px', boxShadow: '0 4px 20px rgba(0,0,0,.5)', padding: '6px', color: 'var(--om-text)' }">
      <div style="padding:6px 8px 4px;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--om-text-muted)">Recent repositories</div>
      <div v-if="locked" data-switcher-hint style="display:flex;align-items:center;gap:6px;padding:4px 8px 6px;font-size:.7rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--om-teal)"></span>{{ WAIT_HINT }}</div>
      <div v-if="switcherRows.length === 0" style="padding:6px 8px;font-size:.75rem;color:var(--om-text-muted)">No recent repositories.</div>
      <div v-for="r in switcherRows" :key="r.id" data-switcher-recent role="menuitem" :data-current="r.current ? '' : undefined" :aria-disabled="r.disabled ? 'true' : 'false'" :title="r.tip" @click="r.pick"
        :style="{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 8px', borderRadius: '6px', cursor: r.disabled ? 'default' : 'pointer', background: r.current ? 'var(--om-mint-tint)' : 'transparent', opacity: r.disabled && !r.current ? 0.5 : 1 }">
        <span :class="'mdi ' + (r.current ? 'mdi-check' : 'mdi-source-repository')" :style="{ color: r.current ? 'var(--om-mint)' : 'var(--om-text-muted)', fontSize: '1rem' }"></span>
        <span style="flex:1;min-width:0;display:flex;flex-direction:column">
          <span style="display:flex;align-items:center;gap:6px;min-width:0">
            <RepoColorDot :color="r.color" />
            <span style="font-family:var(--font-mono);font-size:.78rem;color:var(--om-text-strong);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ r.name }}</span>
            <span v-if="r.current" style="font-size:.6rem;padding:0 5px;border-radius:999px;background:var(--om-tone-neutral-bg);color:var(--om-tone-neutral-fg)">Current</span>
          </span>
          <span style="font-family:var(--font-mono);font-size:.65rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ r.path }}</span>
          <span style="font-size:.65rem;color:var(--om-text-muted)">{{ r.when }}</span>
        </span>
      </div>
      <div style="height:1px;background:var(--om-border);margin:6px 2px"></div>
      <div data-switcher-open-folder role="menuitem" :aria-disabled="locked ? 'true' : 'false'" :title="locked ? WAIT_HINT : 'Open Folder…  ⌘O'" @click="switcherOpenFolder" :style="{ display: 'flex', alignItems: 'center', gap: '8px', padding: '6px 8px', borderRadius: '6px', cursor: locked ? 'default' : 'pointer', opacity: locked ? 0.5 : 1, fontSize: '.8rem' }">
        <span class="mdi mdi-folder-open-outline" style="color:var(--om-text-muted);font-size:1rem"></span>
        <span style="flex:1">Open Folder…</span>
        <span style="font-family:var(--font-mono);font-size:.6rem;color:var(--om-text-muted)">⌘O</span>
      </div>
      <div data-switcher-all role="menuitem" @click="switcherAll" style="display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;cursor:pointer;font-size:.8rem">
        <span class="mdi mdi-view-list-outline" style="color:var(--om-text-muted);font-size:1rem"></span>
        <span style="flex:1">All repositories…</span>
      </div>
    </div>
  </div>
</template>
