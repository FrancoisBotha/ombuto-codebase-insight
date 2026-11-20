<script setup>
// The help panel's "Ask about this screen" tab (epic 21 HELP-009, FR-146).
// - A chat input; answers stream into AskMarkdown and can be cancelled.
// - History is per repo and screen for the session (stores/helpChatStore.js).
// - Each answer shows its source chips ("this screen's help", "glossary:
//   <metric>", "screen data") and an AI eyebrow with method · provider · model,
//   the same text as the title-bar badge; a remote answer links to its
//   Settings → What was sent entry.
// - A question about the code (main's fixed rule) is handed off: "Ask the
//   Codebase instead" opens Ask with the question prefilled.
// - With no AI provider the tab says so and links to Settings → LLM Provider;
//   the About tab never needs one.
// - Starter questions are the help file's "Common questions".
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../../stores/insightStore.js';
import { useRepoStore } from '../../stores/repoStore.js';
import { useHelpStore } from '../../stores/helpStore.js';
import { usePrivacyStore } from '../../stores/privacyStore.js';
import { useHelpChatStore } from '../../stores/helpChatStore.js';
import {
  activePrivacyMode, helpDescriptor, noProviderConfigured, providerEyebrow, sourceChips, starterQuestions,
} from '../../lib/helpChatModel.js';
import AskMarkdown from '../AskMarkdown.vue';

const props = defineProps({ title: { type: String, default: '' } });

const store = useInsightStore();
const S = store.state;
const repoStore = useRepoStore();
const help = useHelpStore();
const privacy = usePrivacyStore();
const chat = useHelpChatStore();
const list = ref(null);

onMounted(() => privacy.start());
onBeforeUnmount(() => privacy.stop());
// A provider change may fix a "no provider" reply: show the input again.
watch(() => privacy.mode, () => (chat.noProvider = false));

const screen = computed(() => store.scr);
const repoKey = computed(() => repoStore.repo?.repoId ?? null);
const key = computed(() => chat.keyOf(repoKey.value, screen.value));
const turns = computed(() => chat.thread(repoKey.value, screen.value));
const mode = computed(() => activePrivacyMode(S, privacy.mode));
const noProvider = computed(() => noProviderConfigured(privacy.mode) || chat.noProvider);
const starters = computed(() => starterQuestions(screen.value));
const running = (t) => chat.running?.turn === t;

const draft = computed({
  get: () => chat.drafts[key.value] ?? '',
  set: (v) => (chat.drafts[key.value] = v),
});

function ask(question) {
  return chat.ask({
    repoKey: repoKey.value,
    screen: screen.value,
    question,
    descriptor: helpDescriptor(screen.value, S),
    eyebrow: providerEyebrow(mode.value),
  });
}
const send = () => ask(draft.value);
const onKey = (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    send();
  }
};

// Keep the newest turn in view while it streams.
watch(
  () => [turns.value.length, chat.running?.turn?.text],
  async () => {
    await nextTick();
    const el = list.value;
    if (el) el.scrollTop = el.scrollHeight;
  },
);

const chips = (t) => sourceChips(t.sources, t.sourceLabels);
function pickChip(c) {
  if (c.metric) help.openAt(c.metric);
  else if (c.source === 'help') help.setTab('about');
}
let askSeq = 0;
const handoff = (t) => store.go('ask', { askPrefill: { question: t.handoff.question, key: `help-${++askSeq}` } });
const openSent = (id) => store.go('settings', { guardLogSel: id });
const toSettings = () => store.go('settings');

const chipStyle =
  'display:flex;align-items:center;gap:4px;border:1px solid var(--ai-line);background:transparent;font-family:inherit;' +
  'font-size:.64rem;padding:1px 8px;border-radius:999px;color:var(--om-text-label);cursor:pointer';
const linkStyle =
  'display:flex;align-items:center;gap:4px;border:none;background:transparent;padding:0;font-family:inherit;font-size:.64rem;' +
  'color:var(--om-tone-blue-fg);cursor:pointer;text-decoration:underline';
const actionStyle =
  'display:flex;align-items:center;gap:6px;align-self:flex-start;border:1px solid var(--om-border);background:var(--om-bg);' +
  'font-family:inherit;font-size:.74rem;padding:5px 10px;border-radius:6px;color:var(--om-text-strong);cursor:pointer';
</script>

<template>
  <div data-help-ask style="display:flex;flex-direction:column;height:100%;min-height:0;font-size:.78rem;line-height:1.55;color:var(--om-text)">
    <div v-if="noProvider" data-help-chat-no-provider style="padding:14px 16px;display:flex;flex-direction:column;gap:10px">
      <span style="font-weight:600;color:var(--om-text-strong)">No AI provider is set up</span>
      <span style="color:var(--om-text-muted)">Asking about {{ props.title || 'this screen' }} needs an AI provider. Choose one in Settings → LLM Provider: a local model keeps everything on this machine. The About tab works without one.</span>
      <button type="button" data-help-chat-settings :style="actionStyle" @click="toSettings"><span class="mdi mdi-cog-outline"></span>Open Settings → LLM Provider</button>
    </div>
    <template v-else>
      <div ref="list" data-help-chat-list style="flex:1;min-height:0;overflow:auto;padding:14px 16px;display:flex;flex-direction:column;gap:12px">
        <div v-if="!turns.length" data-help-chat-empty style="display:flex;flex-direction:column;gap:8px">
          <span style="color:var(--om-text-muted)">Ask about what {{ props.title || 'this screen' }} shows. Answers come from this screen's help, the metric glossary and the screen's data.</span>
          <div v-if="starters.length" style="display:flex;flex-direction:column;gap:6px">
            <span style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Try asking</span>
            <button
              v-for="q in starters"
              :key="q"
              type="button"
              data-help-chat-starter
              :disabled="chat.busy"
              @click="ask(q)"
              style="text-align:left;border:1px solid var(--om-border);background:var(--om-bg);font-family:inherit;font-size:.74rem;padding:6px 9px;border-radius:6px;color:var(--om-text);cursor:pointer"
            >{{ q }}</button>
          </div>
        </div>
        <div v-for="t in turns" :key="t.id" data-help-chat-turn :data-status="t.status" style="display:flex;flex-direction:column;gap:8px">
          <div data-help-chat-question style="align-self:flex-end;max-width:92%;padding:6px 10px;border-radius:8px;background:var(--om-bg);border:1px solid var(--om-border);color:var(--om-text-strong);overflow-wrap:anywhere">{{ t.question }}</div>
          <div v-if="t.status === 'handoff'" data-help-chat-handoff style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid var(--om-border);border-radius:8px;background:var(--om-bg)">
            <span>{{ t.handoff.message }}</span>
            <button type="button" data-help-chat-handoff-ask :style="actionStyle" @click="handoff(t)"><span class="mdi mdi-chat-question-outline"></span>Ask the Codebase instead</button>
          </div>
          <div v-else-if="t.status === 'error'" data-help-chat-error style="display:flex;gap:6px;padding:8px 10px;border-radius:8px;border:1px solid var(--om-danger);color:var(--om-text)"><span class="mdi mdi-alert-circle-outline" style="color:var(--om-danger)"></span>{{ t.error }}</div>
          <div v-else-if="t.status !== 'starting'" data-help-chat-answer data-ai :data-status="t.status" style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px dashed var(--ai-line);background:var(--ai-bg);border-radius:8px;min-width:0">
            <span data-help-chat-eyebrow style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--ai)">
              <span style="display:flex;align-items:center;gap:4px"><span class="mdi mdi-creation"></span>AI answer</span>
              <span v-if="t.eyebrow" style="font-weight:500;text-transform:none;letter-spacing:0;color:var(--om-text-muted)">· {{ t.eyebrow }}</span>
            </span>
            <div v-if="running(t) && !t.text" style="display:flex;flex-direction:column;gap:4px">
              <div v-for="s in t.steps" :key="s.key" data-help-chat-step :data-step="s.step" style="display:flex;align-items:center;gap:8px;font-size:.72rem;color:var(--om-text-value)"><span :class="'mdi ' + (s.done ? 'mdi-check' : 'mdi-loading mdi-spin')" style="color:var(--ai)"></span>{{ s.label }}</div>
              <div v-if="!t.steps.length" style="display:flex;align-items:center;gap:8px;font-size:.72rem;color:var(--om-text-value)"><span class="mdi mdi-loading mdi-spin" style="color:var(--ai)"></span>Starting…</div>
            </div>
            <AskMarkdown v-if="t.text" :text="t.text" />
            <span v-if="t.status === 'cancelled'" data-help-chat-stopped style="font-size:.66rem;color:var(--om-text-muted)"><span class="mdi mdi-stop-circle-outline"></span> Stopped.</span>
            <span v-if="t.status === 'done' && t.unverified" data-help-chat-unverified style="font-size:.66rem;color:var(--om-tone-yellow-fg)"><span class="mdi mdi-alert-outline"></span> This answer cites no source: check it against the About tab.</span>
            <div v-if="t.status === 'done' && (t.sources.length || t.guardLogId)" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <button
                v-for="c in chips(t)"
                :key="c.key"
                type="button"
                data-help-chat-source
                :data-source="c.source"
                :title="c.metric ? 'Open this metric in the About tab' : c.source === 'help' ? 'Open the About tab' : 'What the screen is showing now'"
                :style="chipStyle"
                @click="pickChip(c)"
              >{{ c.label }}</button>
              <button v-if="t.guardLogId" type="button" data-help-chat-sent title="Open this request in Settings → What was sent" :style="linkStyle" @click="openSent(t.guardLogId)"><span class="mdi mdi-shield-search"></span>What was sent</button>
            </div>
          </div>
        </div>
      </div>
      <form data-help-chat-form @submit.prevent="send" style="flex-shrink:0;display:flex;gap:6px;align-items:flex-end;padding:10px 12px;border-top:1px solid var(--om-border)">
        <textarea
          data-help-chat-input
          v-model="draft"
          rows="2"
          aria-label="Ask about this screen"
          :placeholder="'Ask about ' + (props.title || 'this screen') + '…'"
          @keydown="onKey"
          style="flex:1;min-width:0;resize:none;font-family:inherit;font-size:.76rem;padding:6px 8px;border-radius:6px;border:1px solid var(--om-border);background:var(--om-bg);color:var(--om-text)"
        ></textarea>
        <button v-if="chat.running" type="button" data-help-chat-cancel title="Stop this answer" @click="chat.cancel()" style="border:1px solid var(--om-border);background:transparent;font-family:inherit;font-size:.74rem;padding:6px 10px;border-radius:6px;color:var(--om-text-strong);cursor:pointer"><span class="mdi mdi-stop"></span> Cancel</button>
        <button v-else type="submit" data-help-chat-send :disabled="chat.busy || !draft.trim()" style="border:none;background:var(--om-blue-action);font-family:inherit;font-size:.74rem;padding:6px 10px;border-radius:6px;color:#fff;cursor:pointer">Ask</button>
      </form>
    </template>
  </div>
</template>
