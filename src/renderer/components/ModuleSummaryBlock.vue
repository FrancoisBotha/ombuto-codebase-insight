<script setup>
// The module summary AI block (epic 12 FR-080, FR-081, NFR-021), used by the
// Architecture inspector and the Files Summary tab. Reads the stored summary
// for the module at the open commit (no AI request), shows it as sanitised
// Markdown with provider, model, commit and date, and offers Regenerate; with
// no summary it offers Generate. Both go through the guarded AI service in
// main (a remote provider's guard confirmation appears as the usual dialog).
// The view-model is lib/moduleSummaryModel.js. A summary carried forward
// from an earlier commit (AI enrichment off for this repo, epic 32 PIPE-006)
// gets an origin note naming that commit.
import { computed, ref, watch } from 'vue';
import { fetchModuleSummary, regenerateModuleSummary } from '../data/insightData.js';
import { moduleSummaryBlock } from '../lib/moduleSummaryModel.js';
import AskMarkdown from './AskMarkdown.vue';
import OmButton from './ds/OmButton.vue';
import OriginNote from './OriginNote.vue';

const props = defineProps({ modulePath: { type: String, default: null } });

const answer = ref(null);
const loading = ref(false);
const busy = ref(false);
const error = ref(null);
let seq = 0;

watch(
  () => props.modulePath,
  async (p) => {
    const s = ++seq;
    answer.value = null;
    error.value = null;
    busy.value = false;
    if (!p) { loading.value = false; return; }
    loading.value = true;
    const res = await fetchModuleSummary(p);
    if (s !== seq) return;
    answer.value = res;
    loading.value = false;
  },
  { immediate: true },
);

async function run() {
  const p = props.modulePath;
  if (!p || busy.value) return;
  const s = seq;
  busy.value = true;
  error.value = null;
  try {
    const res = await regenerateModuleSummary(p);
    if (s !== seq) return;
    if (res?.ok === true && res.summary) answer.value = res;
    else error.value = { code: res?.code ?? 'failed', message: res?.message || 'Could not generate the summary.' };
  } finally {
    if (s === seq) busy.value = false;
  }
}

const b = computed(() => moduleSummaryBlock(answer.value, { modulePath: props.modulePath, loading: loading.value, busy: busy.value, error: error.value }));
</script>

<template>
  <div data-module-summary :data-state="b.state" style="border:1px dashed var(--ai-line);background:var(--ai-bg);border-radius:6px;padding:12px;display:flex;flex-direction:column;gap:8px">
    <div style="display:flex;align-items:center;gap:8px">
      <span style="flex:1;display:flex;align-items:center;gap:4px;font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;color:var(--ai)"><span class="mdi mdi-creation"></span>{{ b.label }}</span>
      <OmButton v-if="b.action" data-ai-action :data-kind="b.action.kind" variant="ghost" :icon="b.action.icon" :disabled="b.busy" @click="run">{{ b.action.label }}</OmButton>
    </div>
    <OriginNote v-if="b.state === 'summary'" kind="summaries" />
    <AskMarkdown v-if="b.state === 'summary'" data-ai-text :text="b.text" />
    <span v-else style="font-size:.74rem;line-height:1.55;color:var(--om-text-muted)">{{ b.text }}</span>
    <span v-if="b.meta" data-ai-meta style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted);word-break:break-all">{{ b.meta }}</span>
    <span v-if="b.error" data-ai-error style="font-size:.7rem;color:var(--om-danger);line-height:1.45">{{ b.error }}</span>
  </div>
</template>
