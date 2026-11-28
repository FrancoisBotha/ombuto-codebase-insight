<script setup>
// Title bar (prototype lines 28–56).
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useRepoStore } from '../../stores/repoStore.js';
import { usePrivacyStore } from '../../stores/privacyStore.js';
import { useCodemapStore } from '../../stores/codemapStore.js';
import { useHelpStore } from '../../stores/helpStore.js';
import { shortSha } from '../../lib/indexingModel.js';
import { privacyModeFromState } from '../../lib/privacyModel.js';
import { providerIndicator } from '../../lib/providerIndicatorModel.js';
import { fetchProviderSettings } from '../../data/insightData.js';
import { isMacPlatform, navTooltip, navigate } from '../../lib/navControls.js';
import OmTooltip from '../ds/OmTooltip.vue';
import logoUrl from '../../assets/logo.svg';

const store = useInsightStore();
const repoStore = useRepoStore();
const S = store.state;
const hasRepo = computed(() => store.scr !== 'welcome');
const repoName = computed(() => repoStore.repo?.name || '');
const branch = computed(() => repoStore.repo?.branch || shortSha(repoStore.repo?.headSha) || '');
const titlebarBg = computed(() => S.tbColor || 'var(--om-titlebar)');
// FR-067: the local badge follows the active local provider saved in main.
// HELP-011: the settings also give the indicator's tooltip the Ollama endpoint
// and OpenRouter's routing / data collection. They are re-read when the mode
// changes and when the tooltip is about to open, so the details follow Settings.
const providerSettings = ref(null);
let settingsRead = 0;
function loadProviderSettings() {
  const ticket = ++settingsRead;
  return fetchProviderSettings().then((settings) => {
    if (ticket !== settingsRead || !settings) return;
    providerSettings.value = settings;
    if (settings.activeProvider) store.setState({ localProvider: settings.activeProvider });
  });
}
loadProviderSettings();
// FR-075 (GUARD-007) and FR-149 (HELP-011): the provider indicator shows main's
// privacy mode at all times as method · provider · model with a readiness dot,
// and follows PRIVACY_MODE_EVENT when the provider, model or readiness changes.
// Until main has answered it is derived from the store. An active local CLI
// (epic 13) shows "Local CLI · <name>" and, while bypass is on, a yellow
// "Guard bypassed" chip. While "Local LLM only" is on (epic 43 LOCLLM-002, main's
// privacy mode carries localLlmOnly) it shows a "Local only" chip. Display only:
// it has no click action.
const privacy = usePrivacyStore();
onMounted(() => privacy.start());
onBeforeUnmount(() => privacy.stop());
watch(() => privacy.mode, () => loadProviderSettings());
const activeMode = computed(() => {
  if (!privacy.mode && S.llm === 'cli') {
    const name = { claude: 'Claude Code', codex: 'Codex' }[S.cli || 'claude'];
    return { mode: 'local_cli', label: 'Local CLI · ' + name, remote: true, provider: null, model: name };
  }
  return privacyModeFromState({ llm: S.llm, localProvider: S.localProvider, privacyMode: privacy.mode });
});
// Epic 26 FR-163: while a code map run is going, the badge shows the yellow
// "Guard bypassed · Code Map" chip, whatever the active provider is.
const codemap = useCodemapStore();
onMounted(() => codemap.start());
onBeforeUnmount(() => codemap.stop());
const indicator = computed(() => providerIndicator(activeMode.value, { settings: providerSettings.value, codemapRunning: codemap.reading }));
const openPalette = () => store.setState({ pal: true, q: '', pi: 0 });
// FR-144: the "?" button toggles the help panel and is highlighted while it is open.
const help = useHelpStore();
// The repo name opens Repository Settings for that repo (epic 15 §14).
const openRepoSettings = () => store.openRepoSettings();
const win = (action) => window.insight?.window?.[action]?.();
// Epic 23 FR-156: Back / Forward, disabled (35% opacity) when there is nowhere
// to go; the tooltip names the destination screen and the shortcut.
const mac = isMacPlatform();
const navButtons = computed(() => [
  { dir: 'back', attr: 'data-nav-back', icon: 'arrow-left', enabled: store.canBack, tip: navTooltip('back', store.backScreen, mac) },
  { dir: 'forward', attr: 'data-nav-forward', icon: 'arrow-right', enabled: store.canForward, tip: navTooltip('forward', store.forwardScreen, mac) },
]);
const onNav = (dir) => navigate(store, dir);
</script>

<template>
  <div class="app-drag" :style="{ height: '32px', flexShrink: 0, display: 'flex', alignItems: 'center', background: titlebarBg, color: '#fff', transition: 'background-color .2s', userSelect: 'none', paddingLeft: '10px', gap: '10px' }">
    <div style="display:flex;align-items:center;gap:8px;font-size:12px;font-weight:500;letter-spacing:.5px;white-space:nowrap">
      <img :src="logoUrl" alt="" style="width:16px;height:16px;display:block">
      <span>Codebase Insight</span>
    </div>
    <div data-nav-buttons class="app-no-drag" style="display:flex;align-items:center;gap:2px;margin-left:-4px">
      <button v-for="b in navButtons" :key="b.dir" type="button" v-bind="{ [b.attr]: '' }" :disabled="!b.enabled" :title="b.tip" :aria-label="b.tip" @click="onNav(b.dir)" v-hover="b.enabled ? 'background:rgba(255,255,255,.13)' : ''" :style="{ width: '22px', height: '22px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0, borderRadius: '4px', border: '1px solid transparent', background: 'transparent', cursor: b.enabled ? 'pointer' : 'default', fontFamily: 'inherit', fontSize: '.9rem', lineHeight: 1, color: 'rgba(255,255,255,.75)', opacity: b.enabled ? 1 : 0.35 }"><span :class="'mdi mdi-' + b.icon"></span></button>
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
    <OmTooltip class="app-no-drag" data-provider-indicator-anchor placement="bottom" @mouseenter="loadProviderSettings" @focusin="loadProviderSettings">
      <span data-provider-indicator :data-privacy-mode="indicator.mode" :data-remote="String(indicator.remote)" :data-guard-state="indicator.guard.state" :data-readiness="indicator.readiness" :aria-label="'AI provider: ' + indicator.label + ' (' + indicator.readinessLabel + ')'" style="display:inline-flex;align-items:center;gap:6px;max-width:340px;font-size:.72rem;font-weight:500;color:#fff;white-space:nowrap;padding:1px 6px;border-radius:4px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14);line-height:1.5">
        <span data-readiness-dot aria-hidden="true" :style="{ width: '8px', height: '8px', flexShrink: 0, borderRadius: '50%', background: indicator.dotColor, boxShadow: '0 0 0 1px rgba(0,0,0,.35)' }"></span>
        <span :class="'mdi mdi-' + indicator.icon" aria-hidden="true" :style="{ color: indicator.iconColor, fontSize: '.85rem' }"></span>
        <span data-provider-label style="min-width:0;overflow:hidden;text-overflow:ellipsis"><span data-privacy-badge>{{ indicator.prefix }}</span><template v-if="indicator.modelText"><span aria-hidden="true">{{ ' · ' }}</span><span data-provider-model :data-truncated="String(indicator.truncated)">{{ indicator.modelText }}</span></template></span>
        <span v-if="indicator.localOnly" data-local-only style="padding:0 6px;border-radius:3px;line-height:1.6;font-weight:600;background:var(--om-mint-tint);color:var(--om-mint);border:1px solid var(--om-mint)">{{ indicator.localOnlyLabel }}</span>
        <span v-if="indicator.bypassed" data-guard-bypassed style="padding:0 6px;border-radius:3px;line-height:1.6;font-weight:600;background:var(--om-tone-yellow-bg);color:var(--om-tone-yellow-fg);border:1px solid var(--om-tone-yellow-border)">{{ indicator.guard.label }}</span>
      </span>
      <template #content>
        <span data-provider-indicator-tip style="display:block">
          <strong style="display:block;margin-bottom:.3rem;overflow-wrap:anywhere">{{ indicator.label }}</strong>
          <span v-for="d in indicator.details" :key="d.key" :data-detail="d.key" style="display:block;margin-top:.15rem;overflow-wrap:anywhere"><span style="color:var(--om-text-muted)">{{ d.label }}:</span> {{ d.value }}</span>
        </span>
      </template>
    </OmTooltip>
    <div class="app-no-drag" style="display:flex">
      <div class="om-win-btn" @click="win('minimize')"><span class="mdi mdi-window-minimize"></span></div>
      <div class="om-win-btn" @click="win('toggleMaximize')"><span class="mdi mdi-window-maximize"></span></div>
      <div class="om-win-btn om-win-btn--close" @click="win('close')"><span class="mdi mdi-close"></span></div>
    </div>
  </div>
</template>
