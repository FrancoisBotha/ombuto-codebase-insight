<script setup>
// "+ Generate diagram" (CDIAG-011, epic 17 FR-118): pick a computed diagram
// type and a scope it allows (module, folder or file, or the whole repo, a
// lockfile or recent commits where that is what the type takes) and open the
// result. Types that are not available yet are listed, disabled, with the
// reason. The choices and the request come from
// src/renderer/lib/generateDiagramModel.js; DiagramsView opens the result
// through store.openDiagram. Escape or Cancel closes it.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { generateTypeOptions, scopeOptions, generateRequest, pathSuggestions, pathHint } from '../../lib/generateDiagramModel.js';
import OmButton from '../ds/OmButton.vue';

const props = defineProps({
  /** diagrams:list, for availability and path suggestions. */
  list: { type: Object, default: null },
  /** { type, scope } to start from (e.g. "Narrow scope" on the open diagram). */
  initial: { type: Object, default: null },
  /** The file open on Files, offered for a file scope. */
  currentFile: { type: String, default: null },
});
const emit = defineEmits(['close', 'generate']);

const types = computed(() => generateTypeOptions(props.list));
const firstType = () => {
  const t = props.initial?.type;
  if (t && types.value.some((o) => o.type === t)) return t;
  return (types.value.find((o) => o.available) ?? types.value[0])?.type ?? 'erd';
};

const type = ref(firstType());
const scopes = computed(() => scopeOptions(type.value));
const initialKind = () => {
  const k = props.initial?.type === type.value ? props.initial?.scope?.kind : null;
  return scopes.value.some((s) => s.kind === k) ? k : scopes.value[0]?.kind ?? 'repo';
};
const scopeKind = ref(initialKind());
const path = ref(props.initial?.type === type.value && typeof props.initial?.scope?.path === 'string' ? props.initial.scope.path : '');
const error = ref(null);

watch(type, () => {
  if (!scopes.value.some((s) => s.kind === scopeKind.value)) scopeKind.value = scopes.value[0]?.kind ?? 'repo';
  error.value = null;
});
watch([scopeKind, path], () => { error.value = null; });

const scope = computed(() => scopes.value.find((s) => s.kind === scopeKind.value) ?? null);
const needsPath = computed(() => scope.value?.needsPath === true);
const suggestions = computed(() => pathSuggestions(props.list, type.value, scopeKind.value, { currentFile: props.currentFile }));
const selectedType = computed(() => types.value.find((o) => o.type === type.value) ?? null);
const optionText = (o) => (o.available ? o.label : `${o.label} — ${o.reason}`);

function submit() {
  if (selectedType.value && !selectedType.value.available) {
    error.value = selectedType.value.reason;
    return;
  }
  const r = generateRequest({ type: type.value, scopeKind: scopeKind.value, path: path.value });
  if (!r.ok) {
    error.value = r.error;
    return;
  }
  emit('generate', { type: r.type, scope: r.scope });
}

function onKey(e) {
  if (e.key === 'Escape') {
    e.preventDefault?.();
    e.stopPropagation?.();
    emit('close');
  }
}

const box = ref(null);
onMounted(async () => {
  await nextTick();
  box.value?.focus?.();
});
</script>

<template>
  <div style="position:fixed;inset:0;z-index:1200;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:24px" @mousedown.self="emit('close')">
    <div
      ref="box" data-test="dg-gen-dialog" role="dialog" aria-modal="true" aria-labelledby="dg-gen-title" tabindex="-1" @keydown="onKey"
      style="width:460px;max-width:100%;background:var(--om-dialog);border:1px solid var(--om-border);border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.5);display:flex;flex-direction:column;overflow:hidden;outline:none"
    >
      <div style="display:flex;align-items:center;gap:8px;padding:14px 18px;border-bottom:1px solid var(--om-border)">
        <span class="mdi mdi-function-variant" style="color:var(--om-text-muted)"></span>
        <span id="dg-gen-title" style="font-size:.92rem;font-weight:600;color:var(--om-text-strong)">Generate diagram</span>
      </div>
      <form style="display:flex;flex-direction:column;gap:14px;padding:16px 18px" @submit.prevent>
        <label style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">Type
          <select v-model="type" data-test="dg-gen-type" class="om-select om-select--md">
            <option v-for="o in types" :key="o.type" :value="o.type" :disabled="!o.available">{{ optionText(o) }}</option>
          </select>
        </label>
        <div style="display:flex;flex-direction:column;gap:5px">
          <span style="font-size:.72rem;color:var(--om-text-label)">Scope</span>
          <div role="radiogroup" aria-label="Scope" style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border);align-self:flex-start">
            <button
              v-for="s in scopes" :key="s.kind" type="button" role="radio" :aria-checked="s.kind === scopeKind ? 'true' : 'false'"
              data-test="dg-gen-scope" :data-kind="s.kind" @click="scopeKind = s.kind"
              :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '4px', cursor: 'pointer', background: s.kind === scopeKind ? 'var(--om-card-raised)' : 'transparent', color: s.kind === scopeKind ? 'var(--om-mint)' : 'var(--om-text-muted)' }"
            >{{ s.label }}</button>
          </div>
        </div>
        <label v-if="needsPath" style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">{{ scope.label }} path
          <input
            v-model="path" data-test="dg-gen-path" class="om-input" list="dg-gen-paths" spellcheck="false" autocomplete="off" @keydown.enter.prevent="submit"
            :placeholder="pathHint(scopeKind)" style="font-family:var(--font-mono);font-size:.76rem"
          >
          <datalist id="dg-gen-paths"><option v-for="p in suggestions" :key="p" :value="p"></option></datalist>
        </label>
        <div v-if="error" data-test="dg-gen-error" role="alert" style="font-size:.72rem;color:var(--om-danger);display:flex;gap:5px"><span class="mdi mdi-alert-circle-outline"></span>{{ error }}</div>
        <div style="font-size:.68rem;color:var(--om-text-muted)">Computed from the analysed commit. Large scopes show the largest elements; narrow the scope to see the rest.</div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <OmButton type="button" variant="secondary" data-test="dg-gen-cancel" @click="emit('close')">Cancel</OmButton>
          <OmButton type="button" variant="primary" icon="function-variant" data-test="dg-gen-submit" @click="submit">Generate</OmButton>
        </div>
      </form>
    </div>
  </div>
</template>
