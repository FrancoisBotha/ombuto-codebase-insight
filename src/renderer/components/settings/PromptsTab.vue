<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { listPrompts, getPrompt, savePrompt, resetPrompt } from '../../data/insightData.js';
import { useInsightStore } from '../../stores/insightStore.js';
import PromptEditor from './PromptEditor.vue';

const store = useInsightStore();
const prompts = ref([]), selected = ref(null), drafts = ref({});
const error = ref(''), busy = ref(false), showDefault = ref(false);
const groups = computed(() => [...new Set(prompts.value.map(p => p.flow))].map(flow => ({ flow, prompts: prompts.value.filter(p => p.flow === flow) })));
const editable = computed(() => selected.value?.viewOnly ? [] : selected.value?.parts.filter(p => p.kind === 'editable') ?? []);
const changed = computed(() => editable.value.filter(p => drafts.value[p.key] !== p.text));
const dirty = computed(() => changed.value.length > 0);
function apply(prompt) {
  selected.value = prompt;
  drafts.value = Object.fromEntries((prompt?.parts ?? []).filter(p => p.kind === 'editable').map(p => [p.key, p.text]));
  showDefault.value = false;
}
function mayLeave() {
  if (busy.value) return false;
  if (!dirty.value) return true;
  if (!window.confirm('Discard unsaved prompt edits?')) return false;
  apply(selected.value);
  return true;
}
const removeGuard = store.addNavigationGuard(mayLeave);
function beforeUnload(event) {
  if (dirty.value || busy.value) { event.preventDefault(); event.returnValue = ''; }
}
let disposed = false;
onBeforeUnmount(() => { disposed = true; removeGuard(); window.removeEventListener('beforeunload', beforeUnload); });
onMounted(async () => {
  window.addEventListener('beforeunload', beforeUnload);
  busy.value = true;
  try {
    prompts.value = await listPrompts();
    if (prompts.value.length) apply(await getPrompt(prompts.value[0].id));
  } catch (e) { error.value = e.message; }
  finally { busy.value = false; }
});
async function select(id) {
  if (id === selected.value?.id || !mayLeave()) return;
  busy.value = true; error.value = '';
  try {
    const prompt = await getPrompt(id);
    if (!prompt) throw new Error('This prompt is unavailable.');
    if (!disposed) apply(prompt);
  } catch (e) { error.value = e.message; }
  finally { busy.value = false; }
}
function discard() { apply(selected.value); error.value = ''; }
async function persist(reset = false) {
  if (busy.value || (!reset && !dirty.value)) return;
  busy.value = true; error.value = '';
  try {
    const result = reset ? await resetPrompt(selected.value.id) : await savePrompt({ id: selected.value.id, parts: Object.fromEntries(changed.value.map(p => [p.key, drafts.value[p.key]])) });
    if (!result?.ok) throw new Error(result?.message || 'Could not save the prompt.');
    apply(result.prompt);
    prompts.value = prompts.value.map(p => p.id === result.prompt.id ? result.prompt : p);
  } catch (e) { error.value = e.message; }
  finally { busy.value = false; }
}
// Token markers in fixed text retain their position in the full prompt.
function segments(part) {
  return (part.text ?? '').split(/(\{\w+\}|«[^»]+»)/g).filter(Boolean).map(text => {
    const label = part.tokens?.[text.slice(1, -1)] ?? (text.startsWith('«') ? text.slice(1, -1) : null);
    return { text: label ? `«${label}»` : text, label };
  });
}
</script>

<template>
  <section class="prompts-tab" aria-label="Prompts" :aria-busy="busy">
    <p>Saved edits are app-wide and apply to the next request. Stored outputs are not regenerated.</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="busy" role="status">Loading or saving prompts…</p>
    <div class="prompt-layout">
      <nav aria-label="Prompt list">
        <section v-for="group in groups" :key="group.flow" :data-flow="group.flow">
          <h3>{{ group.flow }}</h3>
          <button v-for="prompt in group.prompts" :key="prompt.id" :data-prompt-id="prompt.id" :aria-current="selected?.id === prompt.id ? 'true' : undefined" :disabled="busy" @click="select(prompt.id)">
            <strong>{{ prompt.title }}</strong>
            <small>{{ prompt.usedBy.join(', ') }}</small>
            <span v-if="prompt.customised" class="customised">Customised</span>
          </button>
        </section>
      </nav>
      <article v-if="selected">
        <h2>{{ selected.title }}</h2>
        <p>{{ selected.description }}</p>
        <p v-if="selected.viewOnly"><strong>View only</strong> — {{ selected.flow === 'guard' ? 'the LLM guard is a security control and cannot be edited.' : 'this prompt has no editable parts.' }}</p>
        <div v-if="selected.defaultChanged" class="default-warning">
          <p>The default changed since you edited this</p>
          <button @click="showDefault = !showDefault">View new default</button>
          <div v-if="showDefault" data-new-default><template v-for="part in editable" :key="part.key"><h4>{{ part.key }}</h4><pre>{{ part.default }}</pre></template></div>
        </div>
        <div v-for="part in selected.parts" :key="selected.id + ':' + part.key" :data-part="part.key" class="prompt-part" :class="{ locked: part.kind === 'locked' }">
          <small>{{ part.role || 'user' }} · {{ part.key }}</small>
          <p v-if="part.note">{{ part.note }}</p>
          <template v-if="part.kind === 'editable' && !selected.viewOnly">
            <PromptEditor v-model="drafts[part.key]" :label="selected.title + ': ' + part.key" :disabled="busy" />
            <span v-for="(label, name) in part.tokens" :key="name" class="prompt-placeholder" :title="`{${name}} is filled with ${label} at request time. Keep the token in your instructions.`">«{{ label }}»</span>
          </template>
          <span v-else-if="part.kind === 'placeholder'" class="prompt-placeholder" :title="part.description">«{{ part.label }}»</span>
          <template v-else>
            <span class="mdi mdi-lock-outline" :title="part.reason" aria-label="Locked"></span>
            <pre><template v-for="(segment, i) in segments(part)" :key="i"><span v-if="segment.label" class="prompt-placeholder" :title="'Filled at request time: ' + segment.label">{{ segment.text }}</span><template v-else>{{ segment.text }}</template></template></pre>
          </template>
        </div>
        <div v-if="editable.length" class="prompt-actions">
          <button :disabled="!dirty || busy" @click="persist()">Save</button>
          <button :disabled="!dirty || busy" @click="discard">Discard changes</button>
          <button :disabled="busy || (!selected.customised && !dirty)" @click="persist(true)">Reset to default</button>
        </div>
      </article>
    </div>
  </section>
</template>

<style scoped>
.prompts-tab { color: var(--om-text); font-size: .85rem; }
.prompt-layout { display: grid; grid-template-columns: minmax(150px, 220px) minmax(0, 1fr); gap: 24px; }
h3 { text-transform: capitalize; color: var(--om-text-muted); }
button { font: inherit; color: var(--om-text); background: var(--om-card); border: 1px solid var(--om-border); border-radius: 5px; padding: 8px 12px; cursor: pointer; }
button:disabled { opacity: .5; cursor: default; }
nav button { display: flex; flex-direction: column; align-items: flex-start; gap: 5px; width: 100%; text-align: left; margin-bottom: 6px; }
nav button[aria-current] { border-color: var(--om-mint); }
small { display: block; color: var(--om-text-muted); margin-bottom: 6px; }
.customised { background: var(--om-blue-action); color: white; border-radius: 12px; padding: 2px 7px; font-size: .7rem; }
.prompt-part { margin: 14px 0; padding: 10px; border: 1px solid var(--om-border); border-radius: 5px; }
.locked { background: var(--om-surface); color: var(--om-text-muted); }
pre { white-space: pre-wrap; overflow-wrap: anywhere; font: .8rem var(--font-mono); }
.prompt-placeholder { display: inline-block; background: var(--om-tone-blue-bg); color: var(--om-tone-blue-fg); border-radius: 10px; padding: 3px 8px; }
.prompt-actions { display: flex; flex-wrap: wrap; gap: 8px; }
[role=alert], .default-warning { color: var(--om-tone-yellow-fg); background: var(--om-tone-yellow-bg); padding: 10px; }
@media (max-width: 650px) { .prompt-layout { grid-template-columns: 1fr; } }
</style>
