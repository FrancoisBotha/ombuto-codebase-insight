<script setup>
// The origin note (epic 32 §3, §6, FR-189, PIPE-006): one muted line under a
// screen header, with mdi-history at .72rem, saying the results shown are
// older than the open commit because a stage was switched off for this repo
// ("Dependencies from 3f2a91c · 2 days ago", "History up to 3f2a91c",
// "Index covers 94% of files"). It sits beside the data and never replaces
// or dims it. It renders nothing when the open commit's run recorded every
// switch as ran (or is an old run with '{}'), so such repos look as before.
// The text comes from lib/originNoteModel.js over the pipeline:origin answer,
// re-read when the open commit or its run changes.
import { computed, ref, watch } from 'vue';
import { getRunOrigin } from '../data/insightData.js';
import { originNote } from '../lib/originNoteModel.js';
import { useRepoStore } from '../stores/repoStore.js';

const props = defineProps({
  /** One of ORIGIN_KINDS: dependencies | secrets | summaries | history | ownership | index. */
  kind: { type: String, required: true },
});

// The note follows the open commit and its run; without a store (a component
// mounted on its own) it reads once.
let repoStore = null;
try {
  repoStore = useRepoStore();
} catch {
  repoStore = null;
}

const origin = ref(null);
let seq = 0;

async function load() {
  const s = ++seq;
  const value = await getRunOrigin();
  if (s === seq) origin.value = value;
}

watch(
  () => [repoStore?.repo?.headSha ?? null, repoStore?.run?.runId ?? null, repoStore?.run?.status ?? null],
  (next, prev) => {
    // A run in flight has not finished its switches yet; read again when it ends.
    if (prev && next[2] === 'running') return;
    load();
  },
  { immediate: true },
);

const note = computed(() => originNote(props.kind, origin.value));
</script>

<template>
  <div v-if="note" data-origin-note :data-kind="kind" :title="note.tip" style="display:flex;align-items:center;gap:4px;font-size:.7rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0"><span class="mdi mdi-history" style="font-size:.72rem"></span><span data-origin-note-text>{{ note.text }}</span></div>
</template>
