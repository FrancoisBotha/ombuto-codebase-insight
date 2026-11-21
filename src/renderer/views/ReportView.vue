<script setup>
// Share Report (epic 22 FR-151..FR-154, SHARE-007). The prototype layout on
// real data: the left column holds the section checklist, "Include
// contributor names" and the AI narrative row; the right side is the live
// preview; the header has the Export buttons.
//
//   - The section choice and the names option are the open repo's settings
//     (report:settings, electron-store keyed by repoId): loaded on open and
//     saved on every change. Sections with no data for this repo are disabled
//     with the model's reason; the AI narrative only when it is unavailable
//     (no provider), since "not generated yet" is fixed by Generate.
//   - The preview is renderReportHtml's output for the model main builds for
//     the current options: the same HTML the HTML and PDF exports write, in an
//     iframe with srcdoc and an empty sandbox (no scripts, no same origin).
//   - Export HTML / PDF / Markdown call report:export with the current options
//     (main builds, asks where to save and writes) and toast the saved path or
//     the error; a cancelled save dialog shows nothing.
//   - The AI narrative row: not generated (Generate), generating (Cancel),
//     ready (Regenerate, provider and model), unavailable (the reason).
// README badges are SHARE-008.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { useAppStore } from '../stores/appStore.js';
import {
  fetchReportModel, getReportSettings, saveReportSettings, exportReport,
  fetchReportNarrative, generateReportNarrative, cancelReportNarrative, onReportNarrativeEvent,
} from '../data/insightData.js';
import { renderReportHtml } from '../../shared/report/reportHtml.js';
import { REPORT_SECTION_KEYS, REPORT_SECTION_LABELS, normaliseReportSections } from '../../shared/report/reportSections.js';
import OmButton from '../components/ds/OmButton.vue';

const EMPTY_TEXT = 'Analyse a repository first.';
const EXPORTS = Object.freeze([
  { format: 'html', label: 'HTML', icon: 'language-html5' },
  { format: 'pdf', label: 'PDF', icon: 'file-pdf-box' },
  { format: 'md', label: 'Markdown', icon: 'language-markdown-outline' },
]);
const STEP_LABELS = Object.freeze({
  reading_report: 'Reading the report…',
  checking: 'Checking the provider…',
  loading: 'Loading the model…',
  generating: 'Writing…',
  validating: 'Checking the text…',
  storing: 'Saving…',
});

const insight = useInsightStore();
const repoStore = useRepoStore();
const appStore = useAppStore();

/** The open repo's { sections, includeNames }, or null until loaded. */
const settings = ref(null);
/** The report model for the current options, or null until built. */
const model = ref(null);
/** report:narrative:get's answer for the current options. */
const narrative = ref(null);
/** The running narrative generation: { requestId, step } or null. */
const run = ref(null);
/** The format being exported, or null. */
const exporting = ref(null);

let seq = 0;
let unsubscribe = null;

const hasRepo = computed(() => !!repoStore.repo);
const ready = computed(() => hasRepo.value && settings.value !== null && model.value?.available === true);
const emptyReason = computed(() => {
  const r = model.value?.reason;
  return hasRepo.value && typeof r === 'string' && r !== '' && r !== EMPTY_TEXT ? r : null;
});

const choice = () => ({ sections: [...(settings.value?.sections ?? [])], includeNames: settings.value?.includeNames === true });

const narrativeState = computed(() => {
  if (run.value) return 'generating';
  const n = narrative.value;
  if (!n) return 'not-generated';
  if (n.ok !== true) return 'unavailable';
  return ['ready', 'generating', 'not-generated', 'unavailable'].includes(n.state) ? n.state : 'unavailable';
});
const narrativeReason = computed(() => {
  const n = narrative.value;
  if (!n) return null;
  return n.ok === true ? n.reason ?? null : n.message ?? null;
});
const narrativeInfo = computed(() => (narrative.value?.ok === true ? narrative.value.narrative ?? null : null));

const rows = computed(() => {
  const availability = model.value?.availability ?? [];
  const selected = settings.value?.sections ?? [];
  return REPORT_SECTION_KEYS.map((key) => {
    const a = availability.find((x) => x.key === key);
    let available = a?.available === true;
    let reason = available ? null : a?.reason ?? null;
    if (key === 'narrative') {
      available = narrativeState.value !== 'unavailable';
      reason = available ? null : narrativeReason.value;
    }
    return { key, label: REPORT_SECTION_LABELS[key], available, reason, checked: available && selected.includes(key) };
  });
});

/** The preview: the export's HTML for the current model, footer with the real app version. */
const html = computed(() => (ready.value ? renderReportHtml(model.value, { appVersion: appStore.version || null, generatedAt: new Date() }) : ''));

async function refresh() {
  const my = ++seq;
  if (!repoStore.repo || !settings.value) return;
  const options = choice();
  const [m, n] = await Promise.all([fetchReportModel(options), fetchReportNarrative(options)]);
  if (my !== seq) return;
  model.value = m;
  narrative.value = n;
  if (!run.value && n?.ok === true && n.state === 'generating' && typeof n.requestId === 'string') run.value = { requestId: n.requestId, step: null };
}

async function load() {
  const my = ++seq;
  run.value = null;
  if (!repoStore.repo) {
    settings.value = null;
    model.value = null;
    narrative.value = null;
    return;
  }
  const s = await getReportSettings();
  if (my !== seq) return;
  settings.value = { sections: normaliseReportSections(s?.sections), includeNames: s?.includeNames === true };
  await refresh();
}

async function save(patch) {
  settings.value = { ...settings.value, ...patch };
  const refreshing = refresh();
  const saved = await saveReportSettings(patch);
  if (saved?.ok !== true) insight.toast(saved?.message ?? 'Could not save the report settings.');
  await refreshing;
}

function toggleSection(key, on) {
  const row = rows.value.find((r) => r.key === key);
  if (!settings.value || !row?.available) return;
  const current = settings.value.sections;
  const next = normaliseReportSections(on ? [...current, key] : current.filter((k) => k !== key));
  return save({ sections: next });
}

function toggleNames(on) {
  if (!settings.value) return;
  return save({ includeNames: on === true });
}

async function runExport(format) {
  if (!ready.value || exporting.value) return;
  exporting.value = format;
  try {
    const result = await exportReport({ format, ...choice() });
    if (result?.ok === true) insight.toast(`Saved ${result.path}`);
    else if (!result?.canceled) insight.toast(`Export failed: ${result?.error ?? result?.message ?? 'unknown error'}`);
  } finally {
    exporting.value = null;
  }
}

async function generate(regenerate = false) {
  if (run.value || !settings.value) return;
  const request = choice();
  if (regenerate) request.regenerate = true;
  const result = await generateReportNarrative(request);
  if (result?.ok !== true) {
    insight.toast(result?.message ?? 'The AI narrative could not be started.');
    await refresh();
    return;
  }
  if (typeof result.requestId === 'string') run.value = { requestId: result.requestId, step: null };
  else await refresh();
}

async function cancel() {
  if (run.value) await cancelReportNarrative(run.value.requestId);
}

function onEvent(event) {
  if (!event || !run.value || event.requestId !== run.value.requestId) return;
  if (event.type === 'node') {
    run.value = { ...run.value, step: event.step ?? null };
  } else if (event.type === 'done' || event.type === 'cancelled' || event.type === 'error') {
    run.value = null;
    if (event.type === 'error') insight.toast(`AI narrative failed: ${event.error?.message ?? 'unknown error'}`);
    refresh();
  }
}

const stepLabel = computed(() => STEP_LABELS[run.value?.step] ?? 'Writing…');

onMounted(() => {
  unsubscribe = onReportNarrativeEvent(onEvent);
  load();
});
onUnmounted(() => {
  seq += 1;
  unsubscribe?.();
});
watch(() => [repoStore.repo?.repoId, repoStore.repo?.headSha, repoStore.run?.status], () => load());
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:12px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0">
    <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Share Report</div>
      <div style="font-size:.7rem;color:var(--om-text-muted)">Metrics and file paths only — no source code is included</div>
    </div>
    <template v-if="ready">
      <OmButton v-for="x in EXPORTS" :key="x.format" data-test="rp-export" :data-format="x.format" variant="secondary" :icon="x.icon" :disabled="exporting !== null" @click="runExport(x.format)">{{ x.label }}</OmButton>
    </template>
  </div>
  <div v-if="!ready" data-test="rp-empty" style="flex:1;min-height:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;color:var(--om-text-muted);font-size:.85rem">
    <template v-if="hasRepo && model === null">Building the report…</template>
    <template v-else>
      <span class="mdi mdi-file-chart-outline" style="font-size:2rem"></span>
      <span style="color:var(--om-text)">{{ EMPTY_TEXT }}</span>
      <span v-if="emptyReason" style="font-size:.75rem">{{ emptyReason }}</span>
    </template>
  </div>
  <div v-else style="flex:1;min-height:0;display:flex">
    <div style="width:340px;flex-shrink:0;border-right:1px solid var(--om-border);background:var(--om-surface);overflow:auto;padding:16px;display:flex;flex-direction:column;gap:18px">
      <div style="display:flex;flex-direction:column;gap:6px">
        <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Include Sections</span>
        <label v-for="s in rows" :key="s.key" data-test="rp-section" :data-key="s.key" :title="s.reason || null" :style="{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '.8rem', padding: '3px 0', cursor: s.available ? 'pointer' : 'default', color: s.available ? 'var(--om-text)' : 'var(--om-text-muted)' }">
          <input type="checkbox" :checked="s.checked" :disabled="!s.available" style="margin:2px 0 0;accent-color:var(--om-mint)" @change="toggleSection(s.key, $event.target.checked)" />
          <span style="display:flex;flex-direction:column;gap:1px;min-width:0">
            <span>{{ s.label }}</span>
            <span v-if="s.reason" style="font-size:.66rem;line-height:1.4;color:var(--om-text-muted)">{{ s.reason }}</span>
          </span>
        </label>
      </div>
      <div data-test="rp-narrative" :data-state="narrativeState" style="display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:6px;background:var(--om-card);border:1px solid var(--om-border)">
        <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">✦ AI narrative</span>
        <template v-if="narrativeState === 'not-generated'">
          <span style="font-size:.74rem;color:var(--om-text-muted)">Not generated yet. Written from the report data only, never code.</span>
          <OmButton data-test="rp-narrative-generate" variant="secondary" icon="creation" style="align-self:flex-start" @click="generate(false)">Generate</OmButton>
        </template>
        <template v-else-if="narrativeState === 'generating'">
          <span style="font-size:.74rem;color:var(--om-text)"><span class="mdi mdi-loading mdi-spin"></span> {{ stepLabel }}</span>
          <OmButton data-test="rp-narrative-cancel" variant="secondary" icon="close" style="align-self:flex-start" @click="cancel">Cancel</OmButton>
        </template>
        <template v-else-if="narrativeState === 'ready'">
          <span style="font-size:.74rem;color:var(--om-text)">Ready<template v-if="narrativeInfo?.provider"> · <span data-test="rp-narrative-provider">{{ narrativeInfo.provider }}</span></template><template v-if="narrativeInfo?.model"> · <span data-test="rp-narrative-model" style="font-family:var(--font-mono)">{{ narrativeInfo.model }}</span></template></span>
          <OmButton data-test="rp-narrative-regenerate" variant="secondary" icon="refresh" style="align-self:flex-start" @click="generate(true)">Regenerate</OmButton>
        </template>
        <span v-else style="font-size:.74rem;color:var(--om-text-muted)">Unavailable: {{ narrativeReason || 'no AI provider is set up.' }}</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Contributor Names</span>
        <label style="display:flex;align-items:center;gap:8px;font-size:.8rem;cursor:pointer;color:var(--om-text)">
          <input data-test="rp-names" type="checkbox" :checked="settings?.includeNames === true" style="margin:0;accent-color:var(--om-mint)" @change="toggleNames($event.target.checked)" />
          Include contributor names
        </label>
        <span style="font-size:.66rem;color:var(--om-text-muted);line-height:1.5">Hidden by default: authors read "Contributor A", "Contributor B", … with the same mapping across the report.</span>
      </div>
    </div>
    <div style="flex:1;min-width:0;min-height:0;background:var(--om-inset);padding:20px;display:flex;justify-content:center">
      <iframe data-test="rp-preview" title="Report preview" sandbox="" :srcdoc="html" style="width:100%;max-width:820px;height:100%;border:none;border-radius:4px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.4)"></iframe>
    </div>
  </div>
</template>
