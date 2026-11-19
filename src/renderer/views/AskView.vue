<script setup>
// Ask the Codebase on real data (epic 10 FR-063..FR-066, NFR-016). Layout
// from the prototype (lines 1160–1252): chat at 1.15fr plus the code preview.
// The conversation lives in stores/askStore.js, so an answer keeps streaming
// while another screen is open; stored answers reload on reopen (FR-064).
// Answers are AI blocks rendered as sanitised Markdown (components/AskMarkdown.vue).
import { computed, ref, watch, nextTick, onMounted } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { useAskStore } from '../stores/askStore.js';
import OmButton from '../components/ds/OmButton.vue';
import CodeView from '../components/CodeView.vue';
import AskMarkdown from '../components/AskMarkdown.vue';
import {
  ASK_STARTERS, stepLabel, citationChip, groundingFooter, followUps, downloadLabel, defaultModel, findModel,
  shortModelName, SMALL_MODEL_ID, guardBlockCopy,
} from '../lib/askModel.js';
import { answerGuardLogId } from '../lib/guardLogModel.js';

const store = useInsightStore();
const S = store.state;
const repoStore = useRepoStore();
const ask = useAskStore();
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

onMounted(() => ask.open());

const repoName = computed(() => repoStore.repo?.name || 'this repository');
const subline = computed(() => {
  const sha = (repoStore.repo?.headSha || '').slice(0, 7);
  return 'Answers cite files and lines from ' + repoName.value + (sha ? '@' + sha : '');
});

const isOllama = computed(() => ask.settings?.activeProvider === 'ollama');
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
    const steps = m.steps.map((s, i) => ({ key: i, label: stepLabel(s.step), state: s.done ? 'done' : 'active' }));
    return {
      ...m,
      chips,
      steps,
      streaming: m.status === 'streaming',
      stopped: m.status === 'cancelled',
      foot: m.status === 'done' ? groundingFooter(m) : '',
      // FR-074: remote answers link to their guard_log entry; local answers have none.
      sentLogId: answerGuardLogId(m),
    };
  }),
);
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
const toSettings = () => store.go('settings', { ptab: isOllama.value ? 'ollama' : 'embedded' });

// Prototype componentDidUpdate: keep the chat scrolled to the bottom as it grows.
watch(
  () => [ask.messages.length, ask.running?.answer?.text, ask.running?.answer?.steps?.length],
  () => nextTick(() => { const el = chat.value; if (el) setTimeout(() => { el.scrollTop = el.scrollHeight; }, 20); }),
);
</script>

<template>
  <div style="flex:1;min-height:0;display:flex">
    <div style="flex:1.15;min-width:0;display:flex;flex-direction:column;min-height:0">
      <div style="display:flex;align-items:center;gap:12px;padding:12px 20px;border-bottom:1px solid var(--om-border)">
        <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto;min-width:0">
          <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Ask the Codebase</div>
          <div style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ subline }}</div>
        </div>
        <span data-test="ask-model-pill" style="display:flex;align-items:center;gap:5px;font-family:var(--font-mono);font-size:.68rem;padding:2px 8px;border-radius:999px;background:var(--om-mint-tint);color:var(--om-mint);white-space:nowrap"><span class="mdi mdi-laptop"></span>{{ ask.pill }}</span>
      </div>
      <div ref="chat" style="flex:1;min-height:0;overflow:auto;padding:20px;display:flex;flex-direction:column;gap:18px">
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
        <template v-for="m in msgs" :key="m.id">
          <div v-if="m.kind === 'user'" data-test="ask-user-wrap" style="align-self:flex-end;max-width:75%;display:flex;flex-direction:column;align-items:flex-end;gap:4px">
            <div data-test="ask-user" style="padding:9px 13px;border-radius:12px 12px 3px 12px;background:var(--om-card-raised);border:1px solid var(--om-border);font-size:.84rem;color:var(--om-text-strong);white-space:pre-wrap">{{ m.text }}</div>
            <span v-if="m.scope" style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted)"><span class="mdi mdi-file-code-outline"></span> {{ m.scope.path }}</span>
          </div>
          <div v-else-if="m.kind === 'ai'" data-test="ask-answer" data-ai :data-status="m.status" style="display:flex;flex-direction:column;gap:10px;max-width:92%;padding:12px 14px;border:1px dashed var(--ai-line);background:var(--ai-bg);border-radius:8px">
            <span style="display:flex;align-items:center;gap:4px;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--ai)"><span class="mdi mdi-creation"></span>AI answer</span>
            <div v-if="m.streaming && m.steps.length" data-test="ask-thinking" style="display:flex;flex-direction:column;gap:6px">
              <div v-for="s in m.steps" :key="s.key" data-test="ask-step" :data-state="s.state" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-value)"><span :class="'mdi ' + (s.state === 'done' ? 'mdi-check' : 'mdi-loading mdi-spin')" style="color:var(--ai)"></span>{{ s.label }}</div>
            </div>
            <div v-else-if="m.streaming" data-test="ask-thinking" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-value)"><span class="mdi mdi-loading mdi-spin" style="color:var(--ai)"></span>Starting…</div>
            <AskMarkdown v-if="m.text" :text="m.text" />
            <span v-if="m.stopped" style="font-size:.68rem;color:var(--om-text-muted)"><span class="mdi mdi-stop-circle-outline"></span> Stopped — this partial answer was not saved.</span>
            <div v-if="m.chips.length" style="display:flex;flex-wrap:wrap;gap:5px">
              <button v-for="c in m.chips" :key="c.key" data-test="ask-cite" :data-valid="String(c.valid)" :title="c.tip" :style="c.style" @click="c.pick"><span :class="'mdi ' + (c.valid ? 'mdi-code-tags' : 'mdi-alert-circle-outline')"></span>{{ c.label }}</button>
            </div>
            <div v-if="m.foot || m.sentLogId" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <span v-if="m.foot" data-test="ask-footer" style="font-size:.62rem;color:var(--om-text-muted)">{{ m.foot }} · verify before acting</span>
              <button v-if="m.sentLogId" data-test="ask-what-was-sent" title="Open this request in Settings → What was sent" @click="openSent(m.sentLogId)" style="display:flex;align-items:center;gap:4px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.62rem;color:var(--om-tone-blue-fg);cursor:pointer;text-decoration:underline"><span class="mdi mdi-shield-search"></span>What was sent</button>
            </div>
          </div>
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
