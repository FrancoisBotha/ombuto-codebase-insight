<script setup>
// "+ Generate diagram" (CDIAG-011, epic 17 FR-118): pick a computed diagram
// type and a scope it allows (module, folder or file, or the whole repo, a
// lockfile or recent commits where that is what the type takes) and open the
// result. Types that are not available yet are listed, disabled, with the
// reason. The choices and the request come from
// src/renderer/lib/generateDiagramModel.js; DiagramsView opens the result
// through store.openDiagram. Escape or Cancel closes it.
//
// AI-assisted types (AIDIAG-006, epic 18 FR-122, FR-124, FR-126): a second
// group offers a sequence diagram (a route or function), a domain map (the
// repo or a folder) and a diagram from a question, each disabled with the
// reason when it can't be generated (diagrams:list aiGroups,
// src/renderer/lib/aiDiagramModel.js). Choosing one emits 'generate-ai' with
// { kind, scopeRef, question } for diagrams:generateAi.
//
// Call types (CALLG-008, epic 19 FR-134; src/renderer/lib/callDiagramViewModel.js):
// a call graph (pick a function: its file and name) and a request flow (pick
// one of the detected routes), disabled with the reason when unavailable.
// Choosing one emits 'generate' with { type, scope } like a computed type.
//
// State, tests and API (STAPI-009, epic 20 FR-143; src/renderer/lib/stateTestApiModel.js):
// a state machine (machine scope: pick one of the detected machines), a test
// map (module, folder or the whole repository), the route surface (the whole
// repository) and a module API (module), each disabled with the reason when
// there is no data for it. Choosing one emits 'generate' with { type, scope }.
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { generateTypeOptions, scopeOptions, generateRequest, pathSuggestions, pathHint } from '../../lib/generateDiagramModel.js';
import { aiGenerateOptions, aiGenerateRequest } from '../../lib/aiDiagramModel.js';
import {
  callGenerateOptions, callGenerateRequest, routeChoices, functionPathSuggestions, functionNameSuggestions,
} from '../../lib/callDiagramViewModel.js';
import {
  stateTestApiGenerateOptions, stateTestApiScopeOptions, stateTestApiPathSuggestions, stateTestApiGenerateRequest,
  machineChoices, isStateTestApiType,
} from '../../lib/stateTestApiModel.js';
import OmButton from '../ds/OmButton.vue';

const props = defineProps({
  /** diagrams:list, for availability and path suggestions. */
  list: { type: Object, default: null },
  /** { type, scope } to start from (e.g. "Narrow scope" on the open diagram). */
  initial: { type: Object, default: null },
  /** The file open on Files, offered for a file scope. */
  currentFile: { type: String, default: null },
});
const emit = defineEmits(['close', 'generate', 'generate-ai']);

const types = computed(() => generateTypeOptions(props.list));
const aiTypes = computed(() => aiGenerateOptions(props.list));
const callTypes = computed(() => callGenerateOptions(props.list));
const stapiTypes = computed(() => stateTestApiGenerateOptions(props.list));
const firstType = () => {
  const t = props.initial?.type;
  if (t && (types.value.some((o) => o.type === t) || callTypes.value.some((o) => o.type === t) || isStateTestApiType(t))) return t;
  return (types.value.find((o) => o.available) ?? types.value[0])?.type ?? 'erd';
};

const type = ref(firstType());
const scopes = computed(() => (isStateTestApiType(type.value) ? stateTestApiScopeOptions(type.value) : scopeOptions(type.value)));
const initialKind = () => {
  const k = props.initial?.type === type.value ? props.initial?.scope?.kind : null;
  return scopes.value.some((s) => s.kind === k) ? k : scopes.value[0]?.kind ?? 'repo';
};
const scopeKind = ref(initialKind());
const path = ref(props.initial?.type === type.value && typeof props.initial?.scope?.path === 'string' ? props.initial.scope.path : '');
const error = ref(null);
const aiTarget = ref('');
const aiQuestion = ref('');

const aiType = computed(() => aiTypes.value.find((o) => o.value === type.value) ?? null);
watch([aiTarget, aiQuestion], () => { error.value = null; });

// Call graph: a function (file and name); request flow: a route.
const callType = computed(() => callTypes.value.find((o) => o.type === type.value) ?? null);
const initialScope = (t) => (props.initial?.type === t ? props.initial?.scope ?? null : null);
const fnPath = ref(typeof initialScope('call_graph')?.path === 'string' ? initialScope('call_graph').path : props.currentFile ?? '');
const fnName = ref(typeof initialScope('call_graph')?.name === 'string' ? initialScope('call_graph').name : '');
const routes = computed(() => routeChoices(props.list));
const initialRoute = () => {
  const sc = initialScope('request_flow');
  if (!sc) return '';
  const r = routes.value.find((x) => x.scope.path === sc.path && x.scope.method === sc.method && x.scope.route === sc.route);
  return r ? r.value : '';
};
const routeValue = ref(initialRoute());
const fnPaths = computed(() => functionPathSuggestions(props.list, props.currentFile));
const fnNames = computed(() => functionNameSuggestions(props.list, fnPath.value));
watch([fnPath, fnName, routeValue], () => { error.value = null; });

// State machine, test map, route surface, module API (STAPI-009).
const stapiType = computed(() => stapiTypes.value.find((o) => o.type === type.value) ?? null);
const machines = computed(() => machineChoices(props.list));
const initialMachine = () => {
  const sc = initialScope('state_machine');
  if (!sc) return '';
  const m = machines.value.find((x) => x.scope.path === sc.path && x.scope.name === sc.name && (sc.line == null || x.scope.line === sc.line));
  return m ? m.value : '';
};
const machineValue = ref(initialMachine());
watch(machineValue, () => { error.value = null; });

watch(type, () => {
  if (!scopes.value.some((s) => s.kind === scopeKind.value)) scopeKind.value = scopes.value[0]?.kind ?? 'repo';
  error.value = null;
});
watch([scopeKind, path], () => { error.value = null; });

const scope = computed(() => scopes.value.find((s) => s.kind === scopeKind.value) ?? null);
const needsPath = computed(() => scope.value?.needsPath === true);
const suggestions = computed(() => (stapiType.value
  ? stateTestApiPathSuggestions(props.list, type.value, scopeKind.value)
  : pathSuggestions(props.list, type.value, scopeKind.value, { currentFile: props.currentFile })));
const selectedType = computed(() => types.value.find((o) => o.type === type.value) ?? null);
const optionText = (o) => (o.available ? o.label : `${o.label} — ${o.reason}`);

function submitAi(o) {
  if (!o.available) {
    error.value = o.reason;
    return;
  }
  const r = aiGenerateRequest({ kind: o.kind, target: aiTarget.value, question: aiQuestion.value });
  if (!r.ok) {
    error.value = r.error;
    return;
  }
  emit('generate-ai', { kind: r.kind, scopeRef: r.scopeRef, question: r.question });
}

function submitCall(o) {
  if (!o.available) {
    error.value = o.reason;
    return;
  }
  const route = routes.value.find((r) => r.value === routeValue.value) ?? null;
  const r = callGenerateRequest({ type: o.type, path: fnPath.value, name: fnName.value, route });
  if (!r.ok) {
    error.value = r.error;
    return;
  }
  emit('generate', { type: r.type, scope: r.scope });
}

function submitStateTestApi(o) {
  if (!o.available) {
    error.value = o.reason;
    return;
  }
  const machine = machines.value.find((m) => m.value === machineValue.value) ?? null;
  const r = stateTestApiGenerateRequest({ type: o.type, scopeKind: scopeKind.value, path: path.value, machine });
  if (!r.ok) {
    error.value = r.error;
    return;
  }
  emit('generate', { type: r.type, scope: r.scope });
}

function submit() {
  if (stapiType.value) {
    submitStateTestApi(stapiType.value);
    return;
  }
  if (aiType.value) {
    submitAi(aiType.value);
    return;
  }
  if (callType.value) {
    submitCall(callType.value);
    return;
  }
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
        <span :class="'mdi ' + (aiType ? 'mdi-creation' : 'mdi-function-variant')" :style="{ color: aiType ? 'var(--ai)' : 'var(--om-text-muted)' }"></span>
        <span id="dg-gen-title" style="font-size:.92rem;font-weight:600;color:var(--om-text-strong)">Generate diagram</span>
      </div>
      <form style="display:flex;flex-direction:column;gap:14px;padding:16px 18px" @submit.prevent>
        <label style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">Type
          <select v-model="type" data-test="dg-gen-type" class="om-select om-select--md">
            <optgroup label="Computed">
              <option v-for="o in types" :key="o.type" :value="o.type" :disabled="!o.available">{{ optionText(o) }}</option>
            </optgroup>
            <optgroup label="Calls and routes">
              <option v-for="o in callTypes" :key="o.type" data-test="dg-gen-call-option" :value="o.type" :disabled="!o.available">{{ optionText(o) }}</option>
            </optgroup>
            <optgroup label="State, tests and API">
              <option v-for="o in stapiTypes" :key="o.type" data-test="dg-gen-stapi-option" :value="o.type" :disabled="!o.available">{{ optionText(o) }}</option>
            </optgroup>
            <optgroup label="AI-assisted">
              <option v-for="o in aiTypes" :key="o.value" data-test="dg-gen-ai-option" :value="o.value" :disabled="!o.available">{{ optionText(o) }}</option>
            </optgroup>
          </select>
        </label>
        <template v-if="aiType">
          <label v-if="aiType.needs === 'question'" style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">Question
            <textarea v-model="aiQuestion" data-test="dg-gen-question" class="om-input" rows="3" :placeholder="aiType.hint" style="font-family:inherit;font-size:.78rem;resize:vertical"></textarea>
          </label>
          <label v-else style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">{{ aiType.needs === 'target' ? 'Route or function' : 'Folder (optional)' }}
            <input v-model="aiTarget" data-test="dg-gen-ai-target" class="om-input" spellcheck="false" autocomplete="off" :placeholder="aiType.hint" style="font-family:var(--font-mono);font-size:.76rem" @keydown.enter.prevent="submit">
          </label>
        </template>
        <template v-else-if="callType">
          <template v-if="callType.pick === 'function'">
            <label style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">File
              <input
                v-model="fnPath" data-test="dg-gen-fn-path" class="om-input" list="dg-gen-fn-paths" spellcheck="false" autocomplete="off" @keydown.enter.prevent="submit"
                placeholder="src/orders/service.ts" style="font-family:var(--font-mono);font-size:.76rem"
              >
              <datalist id="dg-gen-fn-paths"><option v-for="p in fnPaths" :key="p" :value="p"></option></datalist>
            </label>
            <label style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">Function
              <input
                v-model="fnName" data-test="dg-gen-fn-name" class="om-input" list="dg-gen-fn-names" spellcheck="false" autocomplete="off" @keydown.enter.prevent="submit"
                placeholder="OrderService.create or createOrder" style="font-family:var(--font-mono);font-size:.76rem"
              >
              <datalist id="dg-gen-fn-names"><option v-for="n in fnNames" :key="n" :value="n"></option></datalist>
            </label>
          </template>
          <label v-else style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">Route
            <select v-model="routeValue" data-test="dg-gen-route" class="om-select om-select--md" style="font-family:var(--font-mono);font-size:.74rem">
              <option value="" disabled>Pick a route…</option>
              <option v-for="r in routes" :key="r.value" :value="r.value" :title="r.file">{{ r.label }}</option>
            </select>
          </label>
        </template>
        <div v-else style="display:flex;flex-direction:column;gap:5px">
          <span style="font-size:.72rem;color:var(--om-text-label)">Scope</span>
          <div role="radiogroup" aria-label="Scope" style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border);align-self:flex-start">
            <button
              v-for="s in scopes" :key="s.kind" type="button" role="radio" :aria-checked="s.kind === scopeKind ? 'true' : 'false'"
              data-test="dg-gen-scope" :data-kind="s.kind" @click="scopeKind = s.kind"
              :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '4px', cursor: 'pointer', background: s.kind === scopeKind ? 'var(--om-card-raised)' : 'transparent', color: s.kind === scopeKind ? 'var(--om-mint)' : 'var(--om-text-muted)' }"
            >{{ s.label }}</button>
          </div>
        </div>
        <label v-if="stapiType && scopeKind === 'machine'" style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">State machine
          <select v-model="machineValue" data-test="dg-gen-machine" class="om-select om-select--md" style="font-family:var(--font-mono);font-size:.74rem">
            <option value="" disabled>Pick a state machine…</option>
            <option v-for="m in machines" :key="m.value" :value="m.value" :title="m.scope.path">{{ m.label }}<template v-if="m.inferred"> (inferred)</template></option>
          </select>
        </label>
        <label v-if="needsPath && !aiType && !callType" style="display:flex;flex-direction:column;gap:5px;font-size:.72rem;color:var(--om-text-label)">{{ scope.label }} path
          <input
            v-model="path" data-test="dg-gen-path" class="om-input" list="dg-gen-paths" spellcheck="false" autocomplete="off" @keydown.enter.prevent="submit"
            :placeholder="pathHint(scopeKind)" style="font-family:var(--font-mono);font-size:.76rem"
          >
          <datalist id="dg-gen-paths"><option v-for="p in suggestions" :key="p" :value="p"></option></datalist>
        </label>
        <div v-if="error" data-test="dg-gen-error" role="alert" style="font-size:.72rem;color:var(--om-danger);display:flex;gap:5px"><span class="mdi mdi-alert-circle-outline"></span>{{ error }}</div>
        <div v-if="aiType" data-test="dg-gen-ai-note" style="font-size:.68rem;color:var(--ai);display:flex;gap:5px"><span class="mdi mdi-creation"></span><span>AI-assisted: the code supplies every element; the AI model only groups, orders and labels them. Check against source before sharing.</span></div>
        <div v-else-if="callType" data-test="dg-gen-call-note" style="font-size:.68rem;color:var(--om-text-muted)">Computed from the analysed commit. Calls are resolved from names, imports and declared types, never run, so some stay unresolved.</div>
        <div v-else style="font-size:.68rem;color:var(--om-text-muted)">Computed from the analysed commit. Large scopes show the largest elements; narrow the scope to see the rest.</div>
        <div style="display:flex;justify-content:flex-end;gap:8px">
          <OmButton type="button" variant="secondary" data-test="dg-gen-cancel" @click="emit('close')">Cancel</OmButton>
          <OmButton type="button" variant="primary" :icon="aiType ? 'creation' : 'function-variant'" data-test="dg-gen-submit" @click="submit">Generate</OmButton>
        </div>
      </form>
    </div>
  </div>
</template>
