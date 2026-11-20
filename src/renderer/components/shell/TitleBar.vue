<script setup>
// Title bar (prototype lines 28–56).
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useRepoStore } from '../../stores/repoStore.js';
import { usePrivacyStore } from '../../stores/privacyStore.js';
import { useHelpStore } from '../../stores/helpStore.js';
import { shortSha } from '../../lib/indexingModel.js';
import { privacyBadge, privacyModeFromState } from '../../lib/privacyModel.js';
import { fetchProviderSettings } from '../../data/insightData.js';
import logoUrl from '../../assets/logo.svg';

const store = useInsightStore();
const repoStore = useRepoStore();
const S = store.state;
const hasRepo = computed(() => store.scr !== 'welcome');
const repoName = computed(() => repoStore.repo?.name || '');
const branch = computed(() => repoStore.repo?.branch || shortSha(repoStore.repo?.headSha) || '');
const titlebarBg = computed(() => S.tbColor || 'var(--om-titlebar)');
// FR-067: the local badge follows the active local provider saved in main.
fetchProviderSettings().then((settings) => {
  if (settings?.activeProvider) store.setState({ localProvider: settings.activeProvider });
});
// FR-075 (GUARD-007): the badge shows main's privacy mode at all times —
// Local · Embedded, Local · Ollama, OpenRouter, Direct API or Remote · Ollama —
// and follows PRIVACY_MODE_EVENT when the provider changes. Until main has
// answered it is derived from the store. An active local CLI (epic 13) shows
// "Local CLI · <name>" and, while bypass is on, a yellow "Guard bypassed" chip.
const privacy = usePrivacyStore();
onMounted(() => privacy.start());
onBeforeUnmount(() => privacy.stop());
const badge = computed(() => privacyBadge(privacyModeFromState({ llm: S.llm, localProvider: S.localProvider, privacyMode: privacy.mode })));
const llmBadge = computed(() =>
  !privacy.mode && S.llm === 'cli' ? 'Local CLI · ' + { claude: 'Claude Code', codex: 'Codex' }[S.cli || 'claude'] : badge.value.label,
);
const openPalette = () => store.setState({ pal: true, q: '', pi: 0 });
// FR-144: the "?" button toggles the help panel and is highlighted while it is open.
const help = useHelpStore();
// The repo name opens Repository Settings for that repo (epic 15 §14).
const openRepoSettings = () => store.openRepoSettings();
const win = (action) => window.insight?.window?.[action]?.();
</script>

<template>
  <div class="app-drag" :style="{ height: '32px', flexShrink: 0, display: 'flex', alignItems: 'center', background: titlebarBg, color: '#fff', transition: 'background-color .2s', userSelect: 'none', paddingLeft: '10px', gap: '10px' }">
    <div style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:500;letter-spacing:.5px;white-space:nowrap">
      <img :src="logoUrl" alt="" style="width:16px;height:16px;display:block">
      <span>Codebase Insight</span>
    </div>
    <template v-if="hasRepo">
      <div style="width:1px;height:14px;background:rgba(255,255,255,.2)"></div>
      <div data-titlebar-repo class="app-no-drag" @click="openRepoSettings" title="Repository settings" v-hover="'background:rgba(255,255,255,.1)'" style="display:flex;align-items:center;gap:8px;font-family:var(--font-mono);font-size:.72rem;white-space:nowrap;cursor:pointer;padding:2px 6px;margin:0 -6px;border-radius:4px">
        <span style="color:rgba(255,255,255,.9)">{{ repoName }}</span>
        <span v-if="branch" style="display:flex;align-items:center;gap:3px;padding:1px 6px;border-radius:3px;background:rgba(255,255,255,.1);color:rgba(255,255,255,.7)"><span class="mdi mdi-source-branch"></span>{{ branch }}</span>
      </div>
    </template>
    <div style="flex:1;display:flex;justify-content:center;min-width:0">
      <div class="app-no-drag" @click="openPalette" v-hover="'background:rgba(255,255,255,.13)'" style="width:400px;max-width:100%;height:22px;display:flex;align-items:center;gap:8px;padding:0 8px;border-radius:4px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.1);cursor:pointer;color:rgba(255,255,255,.5);font-size:.72rem">
        <span class="mdi mdi-magnify" style="font-size:.9rem"></span>
        <span style="flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Search files, symbols, insights, commands…</span>
        <span style="font-family:var(--font-mono);font-size:.62rem;padding:0 5px;border:1px solid rgba(255,255,255,.2);border-radius:3px;line-height:1.5">⌘K</span>
      </div>
    </div>
    <button type="button" data-help-toggle class="app-no-drag" :data-active="String(help.open)" :aria-pressed="String(help.open)" aria-label="Help" title="Help (F1)" @click="help.toggle()" v-hover="help.open ? '' : 'background:rgba(255,255,255,.13)'" :style="{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, borderRadius: '4px', cursor: 'pointer', fontFamily: 'inherit', fontSize: '.9rem', lineHeight: 1, color: help.open ? '#fff' : 'rgba(255,255,255,.75)', background: help.open ? 'rgba(255,255,255,.22)' : 'transparent', border: '1px solid ' + (help.open ? 'rgba(255,255,255,.35)' : 'transparent') }"><span class="mdi mdi-help-circle-outline"></span></button>
    <div :data-privacy-mode="badge.mode" :data-remote="String(badge.remote)" :data-guard-state="badge.state" style="display:flex;align-items:center;gap:6px;font-size:.68rem;color:rgba(255,255,255,.65);white-space:nowrap" :title="badge.title">
      <span :class="'mdi mdi-' + badge.icon" :style="{ color: badge.color, fontSize: '.85rem' }"></span>
      <span data-privacy-badge>{{ llmBadge }}</span>
      <span v-if="badge.bypassed" data-guard-bypassed style="padding:0 6px;border-radius:3px;line-height:1.6;font-weight:600;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);border:1px solid var(--om-tone-yellow-border)">{{ badge.stateLabel }}</span>
    </div>
    <div class="app-no-drag" style="display:flex">
      <div class="om-win-btn" @click="win('minimize')"><span class="mdi mdi-window-minimize"></span></div>
      <div class="om-win-btn" @click="win('toggleMaximize')"><span class="mdi mdi-window-maximize"></span></div>
      <div class="om-win-btn om-win-btn--close" @click="win('close')"><span class="mdi mdi-close"></span></div>
    </div>
  </div>
</template>
