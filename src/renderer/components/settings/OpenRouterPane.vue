<script setup>
// Settings → LLM Provider → OpenRouter (epic 11 FR-068, FR-070; GUARD-006).
// The API key (set / not set, Replace, Remove), the model chosen in the model
// picker dialog (fed by OpenRouter's real model list, fetched in main with the
// stored key), routing preferences and the allowed providers. Every change is
// saved in main straight away. Making OpenRouter the active provider is the
// "Use This Provider" button in the Settings header. Real data: no Prototype
// banner.
import { computed, ref } from 'vue';
import { fetchProviderSettings, saveProviderSettings, fetchApiKeyStatus, fetchOpenRouterModels } from '../../data/insightData.js';
import {
  OPENROUTER_SORTS, filterOpenRouterModels, formatModelPrice, formatContextLength, isFreeModel, vendorOf,
} from '../../lib/remoteAiModel.js';
import ApiKeyField from './ApiKeyField.vue';
import ListEditor from './ListEditor.vue';
import OmButton from '../ds/OmButton.vue';
import OmBadge from '../ds/OmBadge.vue';

const emit = defineEmits(['saved']);

const hasKey = ref(false);
const model = ref('');
const routing = ref({ sort: '', allowFallbacks: true, dataCollection: 'deny' });
const allowedProviders = ref([]);
const saving = ref(false);
const error = ref('');

function apply(settings) {
  const or = settings?.openRouter;
  if (or) {
    model.value = typeof or.model === 'string' ? or.model : '';
    routing.value = { sort: '', allowFallbacks: true, dataCollection: 'deny', ...(or.routing || {}) };
    allowedProviders.value = Array.isArray(or.allowedProviders) ? [...or.allowedProviders] : [];
  }
  if (settings?.keys) hasKey.value = settings.keys.openrouter === true;
}

fetchProviderSettings().then(async (settings) => {
  apply(settings);
  if (!settings?.keys) {
    const keys = await fetchApiKeyStatus();
    if (keys) hasKey.value = keys.openrouter === true;
  }
});

const onKeys = (keys) => { hasKey.value = keys?.openrouter === true; };

async function save(patch) {
  if (saving.value) return false;
  saving.value = true;
  error.value = '';
  try {
    const res = await saveProviderSettings({ openRouter: patch });
    if (!res?.ok) {
      error.value = res?.message || 'Could not save the OpenRouter settings.';
      return false;
    }
    apply(res.settings);
    emit('saved', res.settings);
    return true;
  } finally {
    saving.value = false;
  }
}

const onSort = (e) => save({ routing: { sort: e.target.value } });
const toggleFallbacks = () => save({ routing: { allowFallbacks: !routing.value.allowFallbacks } });
const noTraining = computed(() => routing.value.dataCollection !== 'allow');
const toggleDataCollection = () => save({ routing: { dataCollection: noTraining.value ? 'allow' : 'deny' } });
const onAllowed = (list) => save({ allowedProviders: list });

// --- Model picker dialog ---------------------------------------------------------
const dlgOpen = ref(false);
const loading = ref(false);
const models = ref([]);
const modelsError = ref('');
const query = ref('');
const filter = ref('all');
const sort = ref('name');

async function openDialog() {
  if (!hasKey.value) return;
  dlgOpen.value = true;
  query.value = '';
  filter.value = 'all';
  modelsError.value = '';
  loading.value = true;
  try {
    const res = await fetchOpenRouterModels();
    if (!res?.ok) {
      models.value = [];
      modelsError.value = res?.message || 'Could not load the OpenRouter model list.';
      return;
    }
    models.value = Array.isArray(res.models) ? res.models : [];
  } finally {
    loading.value = false;
  }
}
const closeDialog = () => { dlgOpen.value = false; };

const rows = computed(() => filterOpenRouterModels(models.value, { query: query.value, filter: filter.value, sort: sort.value }).map((m) => {
  const on = m.id === model.value;
  const ctx = formatContextLength(m.contextLength);
  return {
    id: m.id, name: m.name || m.id, initial: (vendorOf(m.id)[0] || '?').toUpperCase(), on, free: isFreeModel(m),
    meta: [m.id, ctx && ctx + ' ctx', formatModelPrice(m)].filter(Boolean).join(' · '),
  };
}));
const tabs = computed(() => [
  ['all', 'All', models.value.length],
  ['free', 'Free', models.value.filter(isFreeModel).length],
].map(([k, l, n]) => ({ k, l, n, on: filter.value === k })));

async function choose(id) {
  if (await save({ model: id })) dlgOpen.value = false;
}

const toggleStyle = (on) => ({ width: '34px', height: '18px', borderRadius: '999px', background: on ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', position: 'relative', cursor: 'pointer', flexShrink: 0 });
const knobStyle = (on) => ({ position: 'absolute', top: '2px', left: on ? '16px' : '2px', width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
const label = 'font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)';
</script>

<template>
  <div data-openrouter-pane style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
    <div style="padding:14px;border-bottom:1px solid var(--om-border)">
      <ApiKeyField provider="openrouter" label="OpenRouter API Key" placeholder="sk-or-v1-…" :has-key="hasKey" @change="onKeys" />
    </div>
    <div style="padding:14px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:10px">
      <div style="display:flex;align-items:flex-start;gap:12px">
        <div style="flex:1;display:flex;flex-direction:column;gap:3px"><span style="font-size:.86rem;font-weight:600;color:var(--om-text-strong)">Model</span><span style="font-size:.74rem;color:var(--om-text-muted);line-height:1.45">The OpenRouter model Ask uses (a vendor/model slug). The list is loaded from OpenRouter with your key.</span></div>
        <OmButton data-openrouter-choose-model variant="primary" icon="magnify" :disabled="!hasKey" @click="openDialog">Choose Model…</OmButton>
      </div>
      <div data-openrouter-model style="display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:6px;background:var(--om-card-raised);border:1px solid var(--om-border)">
        <span class="mdi mdi-star" :style="{ color: model ? 'var(--om-mint)' : 'var(--om-text-muted)', fontSize: '.85rem' }"></span>
        <span v-if="model" style="font-family:var(--font-mono);font-size:.78rem;color:var(--om-text-strong);flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ model }}</span>
        <span v-else style="font-size:.76rem;color:var(--om-text-muted);flex:1">No model chosen yet.</span>
      </div>
    </div>
    <div style="padding:14px;border-bottom:1px solid var(--om-border);display:flex;flex-direction:column;gap:10px">
      <div style="display:flex;flex-direction:column;gap:3px"><span style="font-size:.86rem;font-weight:600;color:var(--om-text-strong)">Routing</span><span style="font-size:.74rem;color:var(--om-text-muted);line-height:1.45">How OpenRouter picks the upstream provider for the model.</span></div>
      <div style="display:flex;align-items:center;gap:10px">
        <span style="flex:1;font-size:.8rem;color:var(--om-text)">Prefer</span>
        <select data-openrouter-sort class="om-select om-select--md" :value="routing.sort" :disabled="saving" @change="onSort">
          <option v-for="[v, l] in OPENROUTER_SORTS" :key="v" :value="v">{{ l }}</option>
        </select>
      </div>
      <div style="display:flex;align-items:center;gap:10px">
        <span style="flex:1;font-size:.8rem;color:var(--om-text)">Allow fallbacks <span style="color:var(--om-text-muted);font-size:.72rem">— use another provider when the first is down</span></span>
        <div data-openrouter-fallbacks role="switch" :aria-checked="String(routing.allowFallbacks)" aria-label="Allow fallbacks" @click="toggleFallbacks" :style="toggleStyle(routing.allowFallbacks)"><div :style="knobStyle(routing.allowFallbacks)"></div></div>
      </div>
      <div style="display:flex;align-items:center;gap:10px">
        <span style="flex:1;font-size:.8rem;color:var(--om-text)">Only providers that don’t store or train on prompts</span>
        <div data-openrouter-data-collection role="switch" :aria-checked="String(noTraining)" aria-label="Only providers that don't store or train on prompts" @click="toggleDataCollection" :style="toggleStyle(noTraining)"><div :style="knobStyle(noTraining)"></div></div>
      </div>
    </div>
    <div style="padding:14px;display:flex;flex-direction:column;gap:8px">
      <div style="display:flex;flex-direction:column;gap:3px"><span style="font-size:.86rem;font-weight:600;color:var(--om-text-strong)">Allowed Providers</span><span style="font-size:.74rem;color:var(--om-text-muted);line-height:1.45">Restrict routing to these OpenRouter provider slugs (for example anthropic, openai). Leave empty to allow any.</span></div>
      <ListEditor name="allowed-providers" :items="allowedProviders" placeholder="Provider slug, e.g. anthropic" empty-text="Any provider." mono :disabled="saving" @change="onAllowed" />
      <span v-if="error" data-openrouter-error role="alert" style="font-size:.72rem;color:var(--om-danger)">{{ error }}</span>
    </div>
  </div>

  <Teleport defer to="#om-root">
    <div v-if="dlgOpen" data-openrouter-model-dialog @click="closeDialog" style="position:absolute;inset:0;z-index:1150;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;padding:24px">
      <div @click.stop role="dialog" aria-label="Choose an OpenRouter model" style="width:720px;max-width:100%;max-height:calc(100% - 40px);background:var(--om-dialog);border:1px solid var(--om-border);border-radius:12px;box-shadow:0 4px 20px rgba(0,0,0,.5);display:flex;flex-direction:column;overflow:hidden">
        <div style="display:flex;align-items:center;padding:14px 18px;border-bottom:1px solid var(--om-border)">
          <span style="flex:1;font-size:.72rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-label)">OpenRouter Model</span>
          <button class="om-ghost-icon" @click="closeDialog" title="Close  esc" style="color:var(--om-text-muted)"><span class="mdi mdi-close"></span></button>
        </div>
        <div style="padding:12px 18px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;border-bottom:1px solid var(--om-border)">
          <div style="position:relative;flex:1;min-width:200px"><span class="mdi mdi-magnify" style="position:absolute;left:9px;top:50%;transform:translateY(-50%);color:var(--om-text-muted)"></span><input data-model-search class="om-input" v-model="query" placeholder="Search by name or vendor…" style="padding-left:28px;padding-top:5px;padding-bottom:5px;font-size:.78rem"></div>
          <button v-for="t in tabs" :key="t.k" :data-model-filter="t.k" @click="filter = t.k" :style="{ display: 'flex', alignItems: 'center', gap: '6px', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '999px', cursor: 'pointer', background: t.on ? 'var(--om-mint-tint-strong)' : 'transparent', color: t.on ? 'var(--om-mint)' : 'var(--om-text-muted)', border: '1px solid ' + (t.on ? 'rgba(109,212,160,.35)' : 'var(--om-border)') }">{{ t.l }}<span style="font-family:var(--font-mono);font-size:.64rem;opacity:.75">{{ t.n }}</span></button>
          <span :style="label + ';margin-left:4px'">Sort</span>
          <select data-model-sort class="om-select om-select--md" v-model="sort"><option value="name">Name</option><option value="price">Price</option><option value="context">Context</option></select>
        </div>
        <div style="flex:1;min-height:0;overflow:auto;padding:10px 18px;display:flex;flex-direction:column;gap:6px">
          <div v-if="loading" style="padding:24px;text-align:center;font-size:.78rem;color:var(--om-text-muted)">Loading models from OpenRouter…</div>
          <div v-else-if="modelsError" data-model-error role="alert" style="padding:10px 12px;border-radius:6px;background:var(--om-tone-red-bg);color:var(--om-tone-red-fg);font-size:.76rem">{{ modelsError }}</div>
          <template v-else>
            <div v-for="r in rows" :key="r.id" :data-model-row="r.id" :aria-selected="String(r.on)" @click="choose(r.id)" :style="{ display: 'flex', alignItems: 'center', gap: '12px', padding: '10px 12px', borderRadius: '6px', border: '1px solid ' + (r.on ? 'var(--om-mint)' : 'var(--om-border)'), background: r.on ? 'var(--om-mint-tint)' : 'var(--om-card)', cursor: 'pointer', transition: 'border-color .15s' }">
              <span :style="{ width: '30px', height: '30px', flexShrink: 0, borderRadius: '4px', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '.8rem', fontWeight: 600, background: r.on ? 'var(--om-mint)' : 'var(--om-gray-600)', color: r.on ? '#11151a' : 'var(--om-text-strong)' }">{{ r.initial }}</span>
              <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:2px">
                <div style="display:flex;align-items:center;gap:8px"><span style="font-size:.84rem;font-weight:500;color:var(--om-text-strong)">{{ r.name }}</span><OmBadge v-if="r.free" kind="flag" tone="green">FREE</OmBadge></div>
                <span style="font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ r.meta }}</span>
              </div>
              <span :class="'mdi ' + (r.on ? 'mdi-radiobox-marked' : 'mdi-radiobox-blank')" :style="{ fontSize: '1.15rem', color: r.on ? 'var(--om-mint)' : 'var(--om-text-muted)' }"></span>
            </div>
            <div v-if="!rows.length" style="padding:24px;text-align:center;font-size:.78rem;color:var(--om-text-muted)">No models match.</div>
          </template>
        </div>
        <div style="display:flex;align-items:center;padding:12px 18px;border-top:1px solid var(--om-border)">
          <span style="flex:1;font-size:.74rem;color:var(--om-text-muted)">Prices per 1M tokens in / out · click a model to use it</span>
          <OmButton variant="secondary" @click="closeDialog">Close</OmButton>
        </div>
      </div>
    </div>
  </Teleport>
</template>
