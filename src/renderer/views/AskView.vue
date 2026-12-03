<script setup>
// Ask the Codebase on real data (epic 10 FR-063..FR-066, NFR-016). Layout
// from the prototype (lines 1160–1252): chat at 1.15fr plus the code preview.
// The conversation lives in stores/askStore.js, so an answer keeps streaming
// while another screen is open; stored answers reload on reopen (FR-064).
// Answers are AI blocks rendered as sanitised Markdown (components/AskAnswerBlock.vue).
// Epic 16 (SEMRET-008, FR-103, FR-104): the retrieval mode control beside the
// model pill (Semantic and Hybrid disabled with the reason when unavailable),
// each answer's mode chip, "Ask again with…" re-runs shown side by side with
// the answer they re-run, and the "Found by meaning" marker on semantic-leg
// snippets and citations.
// Epic 36 (TOOLS-008, FR-202, FR-203, §6): the "Investigate with tools" switch
// beside the provider badge (off by default, remembered per repo, disabled
// with the provider's reason), and each investigate answer's Steps list.
// Epic 44 (NPX-006): with the embedded provider active and the local AI
// runtime (node-llama-cpp) missing, the "Install local AI runtime" panel
// sits above the first-run panel; a successful install refreshes the
// provider, so the model download step follows.
import { computed, ref, watch, nextTick, onMounted, onBeforeUnmount } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { useAskStore } from '../stores/askStore.js';
import { usePrivacyStore } from '../stores/privacyStore.js';
import { useHelpStore } from '../stores/helpStore.js';
import OmButton from '../components/ds/OmButton.vue';
import CodeView from '../components/CodeView.vue';
import AskAnswerBlock from '../components/AskAnswerBlock.vue';
import OriginNote from '../components/OriginNote.vue';
import LocalRuntimeInstall from '../components/settings/LocalRuntimeInstall.vue';
import {
  ASK_STARTERS, stepLabel, citationChip, groundingFooter, followUps, downloadLabel, defaultModel, findModel,
  shortModelName, SMALL_MODEL_ID, guardBlockCopy, modeOptions, modeLabel, answerSource, snippetRow, externalProvider,
} from '../lib/askModel.js';
import { answerGuardLogId } from '../lib/guardLogModel.js';
import {
  stepView, stepCitationChip, showLocalModelNotice, lacksValidatedLineCitation,
  LOCAL_MODEL_NOTICE, INVESTIGATE_HELP_SECTION,
} from '../lib/investigateModel.js';

const store = useInsightStore();
const S = store.state;
const repoStore = useRepoStore();
const ask = useAskStore();
const privacy = usePrivacyStore();
const help = useHelpStore();
const chat = ref(null);

// FR-066: a question pre-filled and scoped to a file by Files, Hotspots or ⌘J.
watch(
  () => S.askPrefill,
  (p) => {
    if (!p) return;
    ask.prefill(p);
    store.setState({ askPrefill: null });
  },
  { immediate: true },
);

onMounted(() => {
  ask.open();
  privacy.start();
});
onBeforeUnmount(() => privacy.stop());

const repoName = computed(() => repoStore.repo?.name || 'this repository');
const subline = computed(() => {
  const sha = (repoStore.repo?.headSha || '').slice(0, 7);
  return 'Answers cite files and lines from ' + repoName.value + (sha ? '@' + sha : '');
});

const isOllama = computed(() => ask.settings?.activeProvider === 'ollama');
// NPX-006: only the built-in model needs the local AI runtime.
const isEmbedded = computed(() => ask.settings?.activeProvider === 'embedded');
// The active provider sends requests off this machine (OpenRouter, Direct API,
// a Local CLI or a remote Ollama): the pill says so instead of naming the
// embedded model.
const isExternal = computed(() => externalProvider(ask.settings));
const pillIcon = computed(() => (isExternal.value ? 'mdi-cloud-outline' : 'mdi-laptop'));
const pillTip = computed(() => (isExternal.value
  ? 'Questions and the cited snippets are sent to this provider through the outbound guard. Change it in Settings → LLM Provider.'
  : 'Answers come from a model on this machine. Change it in Settings → LLM Provider.'));
const onRuntimeInstalled = () => Promise.all([ask.refreshProvider(), ask.refreshRetrievalModes()]);
const endpoint = computed(() => (ask.settings?.ollama?.endpoint || 'http://127.0.0.1:11434').replace(/^https?:\/\//, ''));
const defaultDl = computed(() => downloadLabel(defaultModel(ask.models)));
const small = computed(() => findModel(ask.models, SMALL_MODEL_ID));
const smallName = computed(() => shortModelName(small.value?.name) || 'Qwen2.5-Coder 1.5B');
const smallAction = computed(() => (small.value?.state === 'ready' ? 'Use ' + smallName.value : downloadLabel(small.value)));
const dl = computed(() => ask.download);
const dlFor = (modelId) => (dl.value && dl.value.modelId === modelId ? dl.value : null);

const chipStyle = (c, on) => ({
  display: 'flex', alignItems: 'center', gap: '4px', border: 'none', fontFamily: 'var(--font-mono)', fontSize: '.66rem',
  padding: '2px 8px', borderRadius: '999px',
  background: !c.valid ? 'var(--om-inset)' : on ? 'var(--om-mint-tint-strong)' : 'var(--om-tone-blue-bg)',
  color: !c.valid ? 'var(--om-text-muted)' : on ? 'var(--om-mint)' : 'var(--om-tone-blue-fg)',
  textDecoration: c.valid ? 'none' : 'line-through',
  cursor: c.valid ? 'pointer' : 'not-allowed',
});

const msgs = computed(() =>
  ask.messages.map((m) => {
    if (m.kind !== 'ai') return m;
    const chips = m.status === 'done' ? m.citations.map((c) => {
      const chip = citationChip(c);
      return { ...chip, style: chipStyle(chip, ask.isPreviewed(c)), pick: () => ask.pickCite(c) };
    }) : [];
    const steps = m.steps.map((s, i) => ({ key: i, step: s.step, label: s.label || stepLabel(s.step, s), state: s.done ? 'done' : 'active' }));
    return {
      ...m,
      chips,
      steps,
      source: answerSource(m, ask.models),
      modeLabel: modeLabel(m.retrievalMode),
      snippetRows: m.status === 'done' ? (m.snippets ?? []).map(snippetRow) : [],
      again: m.status === 'done' ? ask.againModes(m) : [],
      streaming: m.status === 'streaming',
      stopped: m.status === 'cancelled',
      foot: m.status === 'done' ? groundingFooter(m) : '',
      // FR-074: remote answers link to their guard log entry; local answers have none.
      sentLogId: answerGuardLogId(m),
      // Epic 36 (TOOLS-008): an investigate answer's Steps list and [step:N] chips.
      investigate: m.mode === 'investigate',
      toolSteps: m.status === 'done' ? (m.toolSteps ?? []).map(stepView) : [],
      stepChips: m.status === 'done' ? (m.stepCitations ?? []).map(stepCitationChip) : [],
      // TOOLS-010: no validated line citation — the user should check the Steps.
      noLineCitations: lacksValidatedLineCitation(m),
    };
  }),
);
// "Ask again with…" (FR-104): a re-run sits beside the answer it re-runs, so the two compare side by side.
const rows = computed(() => {
  const list = msgs.value;
  const ids = new Set(list.map((m) => m.id));
  const out = [];
  for (const m of list) {
    if (m.kind === 'ai' && m.againOf && ids.has(m.againOf)) continue;
    const partners = m.kind === 'ai' ? list.filter((p) => p.kind === 'ai' && p.againOf === m.id) : [];
    out.push(partners.length ? { kind: 'compare', id: m.id, answers: [m, ...partners] } : m);
  }
  return out;
});

const modes = computed(() => modeOptions(ask.retrievalModes, ask.mode));
const pickMode = (o) => { if (!o.disabled) ask.setMode(o.mode); };
const askAgainWith = (m, mode) => {
  const source = ask.messages.find((x) => x.id === m.id);
  if (source) ask.askAgainWith(source, mode);
};
// Investigate with tools (TOOLS-008): the switch, and a step opening its related screen.
const inv = computed(() => ask.investigate);
const toggleInvestigate = () => ask.setInvestigate(!inv.value.on);
// TOOLS-010: local embedded / loopback Ollama, from the provider badge's mode
// (or the provider id when the badge has not arrived). Not the model name.
const localNotice = computed(() => showLocalModelNotice({
  investigateOn: inv.value.on,
  privacyMode: privacy.mode,
  settings: ask.settings,
}));
const openInvestigateHelp = () => help.openSection(INVESTIGATE_HELP_SECTION);
const openStep = (screen) => { if (screen) store.go(screen.id, screen.extra ?? {}); };
const previewSnippet = (s) => ask.pickCite({ path: s.path, startLine: s.startLine, endLine: s.endLine, isValid: true });

const empty = computed(() => ask.messages.length === 0);
const showFirstRun = computed(() => ask.noModel && !ask.messages.some((m) => m.kind === 'error' && m.errorKind === 'no_model'));
const starters = ASK_STARTERS.map((q) => ({ q, ask: () => ask.ask(q) }));
const followups = computed(() =>
  !ask.busy && ask.lastAnswer ? followUps(ask.lastAnswer).map((q) => ({ q, ask: () => ask.ask(q) })) : [],
);

const pv = computed(() => {
  const p = ask.preview;
  const range = p.startLine === p.endLine ? 'line ' + p.startLine : 'lines ' + p.startLine + '–' + p.endLine;
  return { ...p, range, has: Boolean(p.path) };
});

const onInput = (e) => { ask.input = e.target.value; };
const onKey = (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask.send(); }
};
const send = () => ask.send();
const stop = () => ask.stop();
const clearScope = () => { ask.scope = null; };
const openSent = (id) => store.go('settings', { guardLogSel: id });
const settingsTab = computed(() => {
  const id = ask.settings?.activeProvider ?? '';
  if (id === 'openrouter') return 'openrouter';
  if (id === 'direct') return 'cloud';
  if (id.startsWith('cli:')) return 'cli';
  return isOllama.value ? 'ollama' : 'embedded';
});
const toSettings = () => store.go('settings', { ptab: settingsTab.value });

// Prototype componentDidUpdate: keep the chat scrolled to the bottom as it grows.
watch(
  () => [ask.messages.length, ask.running?.answer?.text, ask.running?.answer?.steps?.length],
  () => nextTick(() => { const el = chat.value; if (el) setTimeout(() => { el.scrollTop = el.scrollHeight; }, 20); }),
);
</script>

<template>
  <div style="flex:1;min-height:0;display:flex">
    <div style="flex:1.15;min-width:0;display:flex;flex-direction:column;min-height:0">
      <div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;padding:12px 20px;border-bottom:1px solid var(--om-border)">
        <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto;min-width:0;flex:1 1 220px">
          <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong);white-space:nowrap">Ask the Codebase</div>
          <div style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ subline }}</div>
          <OriginNote kind="index" />
        </div>
        <div data-test="ask-provider-group" style="display:flex;align-items:center;gap:8px;flex-shrink:0">
          <div data-test="ask-mode-control" role="group" aria-label="Retrieval mode" style="display:flex;align-items:center;border:1px solid var(--om-border);border-radius:999px;overflow:hidden;flex-shrink:0">
            <button v-for="o in modes" :key="o.mode" data-test="ask-mode-seg" :data-mode="o.mode" :aria-pressed="String(o.on)" :disabled="o.disabled" :title="o.tip" @click="pickMode(o)" :style="{ border: 'none', fontFamily: 'var(--font-mono)', fontSize: '.66rem', padding: '2px 9px', background: o.on ? 'var(--om-mint-tint-strong)' : 'transparent', color: o.disabled ? 'var(--om-text-placeholder)' : o.on ? 'var(--om-mint)' : 'var(--om-text-label)', cursor: o.disabled ? 'not-allowed' : 'pointer' }">{{ o.label }}</button>
          </div>
          <button data-test="ask-investigate" type="button" role="switch" :aria-checked="String(inv.on)" :disabled="inv.disabled" :title="inv.tip" @click="toggleInvestigate" :style="{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0, border: '1px solid var(--om-border)', borderRadius: '999px', background: inv.on ? 'var(--ai-bg)' : 'transparent', fontFamily: 'inherit', fontSize: '.68rem', padding: '2px 9px 2px 4px', color: inv.disabled ? 'var(--om-text-placeholder)' : inv.on ? 'var(--ai)' : 'var(--om-text-label)', cursor: inv.disabled ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap' }"><span aria-hidden="true" :style="{ width: '22px', height: '12px', borderRadius: '999px', position: 'relative', background: inv.on ? 'var(--ai)' : 'var(--om-border)', transition: 'background .15s' }"><span :style="{ position: 'absolute', top: '2px', left: inv.on ? '12px' : '2px', width: '8px', height: '8px', borderRadius: '50%', background: 'var(--om-card)', transition: 'left .15s' }"></span></span><span class="mdi mdi-tools"></span>Investigate with tools</button>
          <span data-test="ask-model-pill" :data-external="String(isExternal)" :title="pillTip" style="display:flex;align-items:center;gap:5px;font-family:var(--font-mono);font-size:.68rem;padding:2px 8px;border-radius:999px;background:var(--om-mint-tint);color:var(--om-mint);white-space:nowrap"><span :class="'mdi ' + pillIcon"></span>{{ ask.pill }}</span>
        </div>
      </div>
      <div ref="chat" style="flex:1;min-height:0;overflow:auto;padding:20px;display:flex;flex-direction:column;gap:18px">
        <LocalRuntimeInstall v-if="isEmbedded" data-test="ask-runtime" style="max-width:560px;align-self:center;width:100%;box-sizing:border-box" @installed="onRuntimeInstalled" />
        <div v-if="showFirstRun" data-test="ask-first-run" style="display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:1px dashed var(--ai-line);background:var(--ai-bg);border-radius:6px;max-width:560px;align-self:center;width:100%">
          <div style="display:flex;gap:8px;align-items:flex-start">
            <span class="mdi mdi-download-outline" style="color:var(--ai);font-size:1rem"></span>
            <div style="display:flex;flex-direction:column;gap:3px">
              <span style="font-size:.84rem;font-weight:600;color:var(--om-text-strong)">No model downloaded yet.</span>
              <span style="font-size:.74rem;color:var(--om-text-value);line-height:1.5">Ask runs a local model inside the app, so your code never leaves this machine. Download it once; only the model download uses the network.</span>
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <OmButton data-test="ask-download" variant="primary" icon="download-outline" :disabled="Boolean(dlFor(defaultModel(ask.models)?.id))" @click="ask.downloadDefault()">{{ defaultDl }}</OmButton>
            <OmButton data-test="ask-settings" variant="ghost" icon="cog-outline" @click="toSettings">LLM Settings</OmButton>
            <span v-if="dlFor(defaultModel(ask.models)?.id)" data-test="ask-download-progress" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ dlFor(defaultModel(ask.models)?.id).error || 'Downloading… ' + dlFor(defaultModel(ask.models)?.id).percent + '%' }}</span>
          </div>
        </div>
        <div v-if="empty" style="margin:auto 0;display:flex;flex-direction:column;gap:16px;max-width:620px;align-self:center;width:100%">
          <div style="display:flex;flex-direction:column;gap:6px">
            <span class="mdi mdi-chat-question-outline" style="font-size:1.6rem;color:var(--om-text-muted)"></span>
            <span style="font-size:1.1rem;font-weight:600;color:var(--om-text-strong)">Ask anything about {{ repoName }}.</span>
            <span style="font-size:.8rem;color:var(--om-text-muted);line-height:1.5">Answers are grounded in the indexed code. Every claim links to the lines it came from.</span>
          </div>
          <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px">
            <button v-for="s in starters" :key="s.q" data-test="ask-starter" @click="s.ask" v-hover="'border-color:var(--om-border-hover)'" style="text-align:left;font-family:inherit;font-size:.8rem;color:var(--om-text);background:var(--om-card);border:1px solid var(--om-border);border-radius:6px;padding:10px 12px;cursor:pointer;display:flex;gap:8px;align-items:center"><span class="mdi mdi-arrow-top-right" style="color:var(--om-text-muted)"></span>{{ s.q }}</button>
          </div>
        </div>
        <template v-for="m in rows" :key="m.id">
          <div v-if="m.kind === 'user'" data-test="ask-user-wrap" style="align-self:flex-end;max-width:75%;display:flex;flex-direction:column;align-items:flex-end;gap:4px">
            <div data-test="ask-user" style="padding:9px 13px;border-radius:12px 12px 3px 12px;background:var(--om-card-raised);border:1px solid var(--om-border);font-size:.84rem;color:var(--om-text-strong);white-space:pre-wrap">{{ m.text }}</div>
            <span v-if="m.scope" style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted)"><span class="mdi mdi-file-code-outline"></span> {{ m.scope.path }}</span>
          </div>
          <div v-else-if="m.kind === 'compare'" data-test="ask-compare" :style="{ display: 'grid', gridTemplateColumns: 'repeat(' + m.answers.length + ', minmax(0, 1fr))', gap: '12px', alignItems: 'start' }">
            <AskAnswerBlock v-for="a in m.answers" :key="a.id" :m="a" compare @sent="openSent" @again="(mode) => askAgainWith(a, mode)" @snippet="previewSnippet" @open-step="openStep" />
          </div>
          <AskAnswerBlock v-else-if="m.kind === 'ai'" :m="m" @sent="openSent" @again="(mode) => askAgainWith(m, mode)" @snippet="previewSnippet" @open-step="openStep" />
          <div v-else-if="m.kind === 'error'" data-test="ask-error" :data-kind="m.errorKind" :data-code="m.code" style="display:flex;flex-direction:column;gap:10px;padding:12px 14px;border:1px solid var(--om-tone-red-border);background:var(--om-tone-red-bg);border-radius:6px;max-width:520px">
            <div style="display:flex;gap:8px;align-items:flex-start">
              <span :class="'mdi ' + (m.errorKind === 'ollama' ? 'mdi-lan-disconnect' : m.errorKind === 'blocked' ? 'mdi-shield-off-outline' : m.errorKind === 'no_model' ? 'mdi-download-outline' : m.errorKind === 'generic' ? 'mdi-alert-circle-outline' : 'mdi-memory')" style="color:var(--om-tone-red-fg);font-size:1rem"></span>
              <div style="display:flex;flex-direction:column;gap:3px">
                <template v-if="m.errorKind === 'ollama'">
                  <span style="font-size:.84rem;font-weight:600;color:var(--om-tone-red-fg)">Ollama isn’t responding.</span>
                  <span style="font-size:.74rem;color:var(--om-text-value);line-height:1.5">No reply from <span style="font-family:var(--font-mono)">{{ endpoint }}</span>. Start it with <span style="font-family:var(--font-mono)">ollama serve</span>, or switch provider. Your question was not sent anywhere else.</span>
                </template>
                <template v-else-if="m.errorKind === 'blocked'">
                  <span data-test="ask-blocked-title" style="font-size:.84rem;font-weight:600;color:var(--om-tone-red-fg)">{{ guardBlockCopy(m.code).title }}</span>
                  <span data-test="ask-blocked-reason" style="font-size:.74rem;color:var(--om-text-value);line-height:1.5">{{ m.message }}</span>
                  <span style="font-size:.7rem;color:var(--om-text-muted);line-height:1.5">{{ guardBlockCopy(m.code).hint }}</span>
                </template>
                <template v-else-if="m.errorKind === 'no_model'">
                  <span style="font-size:.84rem;font-weight:600;color:var(--om-tone-red-fg)">No model downloaded yet.</span>
                  <span style="font-size:.74rem;color:var(--om-text-value);line-height:1.5">Ask runs a local model inside the app. Download it once; your question was not sent anywhere.</span>
                </template>
                <template v-else-if="m.errorKind === 'load_failed' || m.errorKind === 'oom'">
                  <span style="font-size:.84rem;font-weight:600;color:var(--om-tone-red-fg)">{{ m.errorKind === 'oom' ? 'The model ran out of memory.' : 'The model failed to load.' }}</span>
                  <span style="font-size:.74rem;color:var(--om-text-value);line-height:1.5">{{ m.message }} Try the smaller {{ smallName }} model: it needs about half the memory.</span>
                </template>
                <template v-else>
                  <span style="font-size:.84rem;font-weight:600;color:var(--om-tone-red-fg)">The answer couldn’t be written.</span>
                  <span style="font-size:.74rem;color:var(--om-text-value);line-height:1.5">{{ m.message }}</span>
                </template>
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <template v-if="m.errorKind === 'no_model'">
                <OmButton data-test="ask-download" variant="primary" icon="download-outline" :disabled="Boolean(dlFor(defaultModel(ask.models)?.id))" @click="ask.downloadDefault()">{{ defaultDl }}</OmButton>
                <span v-if="dlFor(defaultModel(ask.models)?.id)" data-test="ask-download-progress" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ dlFor(defaultModel(ask.models)?.id).error || 'Downloading… ' + dlFor(defaultModel(ask.models)?.id).percent + '%' }}</span>
              </template>
              <template v-else-if="m.errorKind === 'load_failed' || m.errorKind === 'oom'">
                <OmButton data-test="ask-use-smaller" variant="primary" icon="swap-horizontal" :disabled="Boolean(dlFor(SMALL_MODEL_ID))" @click="ask.useSmallerModel()">{{ smallAction }}</OmButton>
                <span v-if="dlFor(SMALL_MODEL_ID)" data-test="ask-download-progress" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ dlFor(SMALL_MODEL_ID).error || 'Downloading… ' + dlFor(SMALL_MODEL_ID).percent + '%' }}</span>
              </template>
              <OmButton v-if="m.errorKind !== 'no_model'" data-test="ask-retry" variant="secondary" icon="refresh" @click="ask.retry(m)">Retry</OmButton>
              <OmButton data-test="ask-settings" variant="ghost" icon="cog-outline" @click="toSettings">LLM Settings</OmButton>
            </div>
          </div>
        </template>
      </div>
      <div style="padding:12px 20px 16px;border-top:1px solid var(--om-border);display:flex;flex-direction:column;gap:8px">
        <div v-if="followups.length" style="display:flex;gap:6px;flex-wrap:wrap">
          <button v-for="s in followups" :key="s.q" data-test="ask-followup" @click="s.ask" v-hover="'border-color:var(--om-border-hover)'" style="font-family:inherit;font-size:.7rem;color:var(--om-text-label);background:transparent;border:1px solid var(--om-border);border-radius:999px;padding:3px 10px;cursor:pointer">{{ s.q }}</button>
        </div>
        <div v-if="ask.scope" data-test="ask-scope" style="display:flex;align-items:center;gap:6px;align-self:flex-start;font-family:var(--font-mono);font-size:.66rem;padding:2px 4px 2px 8px;border-radius:999px;background:var(--om-tone-blue-bg);color:var(--om-tone-blue-fg)">
          <span class="mdi mdi-file-code-outline"></span><span>{{ ask.scope.path }}</span>
          <button data-test="ask-scope-clear" title="Ask about the whole repository" @click="clearScope" style="border:none;background:transparent;color:inherit;cursor:pointer;padding:0 2px;font-size:.8rem;line-height:1"><span class="mdi mdi-close"></span></button>
        </div>
        <div v-if="localNotice" data-test="ask-local-notice" role="note" style="display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border-radius:6px;border:1px solid var(--om-warning);background:var(--om-tone-yellow-bg);font-size:.72rem;line-height:1.45;color:var(--om-text-value)">
          <span class="mdi mdi-information-outline" aria-hidden="true" style="color:var(--om-warning);font-size:.95rem;flex-shrink:0"></span>
          <span style="flex:1;min-width:0">{{ LOCAL_MODEL_NOTICE }} <a data-test="ask-local-notice-more" :data-help-screen="'ask'" :data-help-section="INVESTIGATE_HELP_SECTION" href="#investigate-with-tools" @click.prevent="openInvestigateHelp" style="color:var(--om-teal);white-space:nowrap">Learn more</a></span>
        </div>
        <div style="display:flex;align-items:flex-end;gap:8px;background:var(--om-surface);border:1px solid var(--om-border);border-radius:6px;padding:8px 8px 8px 12px">
          <textarea data-test="ask-input" :value="ask.input" @input="onInput" @keydown="onKey" rows="2" placeholder="Ask about the code…" style="flex:1;resize:none;border:none;outline:none;background:transparent;color:var(--om-text);font-family:inherit;font-size:.84rem;line-height:1.5"></textarea>
          <OmButton v-if="ask.busy" data-test="ask-stop" variant="secondary" icon="stop" @click="stop">Stop</OmButton>
          <OmButton v-else data-test="ask-send" variant="primary" icon="send" @click="send">Ask</OmButton>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:.64rem;color:var(--om-text-placeholder)"><span>⏎ send · ⇧⏎ new line</span><span>Only cited snippets are read by the model</span></div>
      </div>
    </div>
    <div style="flex:1;min-width:0;border-left:1px solid var(--om-border);display:flex;flex-direction:column;min-height:0;background:var(--om-inset)">
      <template v-if="pv.has">
        <div style="display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--om-border);background:var(--om-surface)">
          <span class="mdi mdi-file-code-outline" style="color:var(--om-text-muted)"></span>
          <span data-test="ask-preview-path" style="font-family:var(--font-mono);font-size:.76rem;color:var(--om-text-strong);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ pv.path }}</span>
          <span data-test="ask-preview-range" style="font-family:var(--font-mono);font-size:.66rem;padding:1px 7px;border-radius:999px;background:var(--om-mint-tint-strong);color:var(--om-mint)">{{ pv.range }}</span>
        </div>
        <div style="flex:1;min-height:0">
          <div v-if="pv.loading" style="padding:16px;font-size:.74rem;color:var(--om-text-muted)">Loading the cited lines…</div>
          <div v-else-if="pv.missing" style="padding:16px;font-size:.74rem;color:var(--om-text-muted)">This file isn’t in the analysed commit any more.</div>
          <CodeView v-else variant="ask" :code="pv.code" :start="1" :hl-a="pv.startLine" :hl-b="pv.endLine" :hl-key="pv.key" :language="pv.language || 'text'" />
        </div>
      </template>
      <div v-else data-test="ask-preview-empty" style="margin:auto;display:flex;flex-direction:column;align-items:center;gap:6px;padding:24px;text-align:center;font-size:.76rem;color:var(--om-text-muted)">
        <span class="mdi mdi-code-tags" style="font-size:1.4rem"></span>
        Click a citation to see the cited lines here.
      </div>
    </div>
  </div>
</template>
