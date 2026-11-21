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
//   - README badges (FR-155, SHARE-008): report:badges for the open snapshot
//     in the chosen style (Flat, Square, Large; remembered per repo in this
//     machine's renderer storage, keyed by repoId). Per badge: Copy SVG and
//     Copy Markdown (report:copy) with "Copied" feedback, and a checkbox that
//     picks it for "Save badges..." (report:saveBadges: main asks for the
//     folder and writes only there). After a save the badges are fetched again
//     so the Markdown snippets point at the saved files. Nothing is written
//     into the repo automatically.
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { useAppStore } from '../stores/appStore.js';
import {
  fetchReportModel, getReportSettings, saveReportSettings, exportReport,
  fetchReportNarrative, generateReportNarrative, cancelReportNarrative, onReportNarrativeEvent,
  fetchReportBadges, copyReportBadge, saveReportBadges,
} from '../data/insightData.js';
import { renderReportHtml } from '../../shared/report/reportHtml.js';
import { REPORT_SECTION_KEYS, REPORT_SECTION_LABELS, normaliseReportSections } from '../../shared/report/reportSections.js';
import { BADGE_IDS, BADGE_NOTE, BADGE_STYLES, DEFAULT_BADGE_STYLE } from '../../shared/report/badges.js';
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
const BADGE_STYLE_LABELS = Object.freeze({ flat: 'Flat', square: 'Square', large: 'Large' });
const COPY_FORMATS = Object.freeze([
  { format: 'svg', label: 'Copy SVG' },
  { format: 'markdown', label: 'Copy Markdown' },
]);
const COPIED_MS = 1800;
const NOTHING_WRITTEN = 'Nothing is written into the repository automatically: badges are saved only to the folder you choose.';
const BADGE_STYLE_KEY = 'insight.reportBadgeStyle';

/** The repo's remembered badge style (default Flat). */
function storedBadgeStyle(repoId) {
  try {
    const all = JSON.parse(globalThis.localStorage?.getItem(BADGE_STYLE_KEY) ?? '{}');
    const s = all && typeof all === 'object' ? all[repoId] : null;
    return BADGE_STYLES.includes(s) ? s : DEFAULT_BADGE_STYLE;
  } catch {
    return DEFAULT_BADGE_STYLE;
  }
}

function rememberBadgeStyle(repoId, style) {
  try {
    const raw = JSON.parse(globalThis.localStorage?.getItem(BADGE_STYLE_KEY) ?? '{}');
    const all = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    globalThis.localStorage?.setItem(BADGE_STYLE_KEY, JSON.stringify({ ...all, [repoId]: style }));
  } catch {
    // Storage unavailable: the style still applies for this session.
  }
}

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
/** The badge style for the open repo. */
const badgeStyle = ref(DEFAULT_BADGE_STYLE);
/** report:badges' answer for the open snapshot and style, or null until loaded. */
const badgeResult = ref(null);
/** Badge ids picked for "Save badges...". */
const badgePicks = ref([...BADGE_IDS]);
/** `<id>:<format>` of the last copied badge while its feedback shows, or null. */
const copied = ref(null);
const savingBadges = ref(false);

let seq = 0;
let badgeSeq = 0;
let copiedTimer = null;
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
    badgeSeq += 1;
    badgeResult.value = null;
    return;
  }
  badgeStyle.value = storedBadgeStyle(repoStore.repo.repoId);
  const badgesLoaded = loadBadges();
  const s = await getReportSettings();
  if (my !== seq) return;
  settings.value = { sections: normaliseReportSections(s?.sections), includeNames: s?.includeNames === true };
  await Promise.all([refresh(), badgesLoaded]);
}

// --- README badges (FR-155) ---------------------------------------------------------------

const badges = computed(() => (badgeResult.value?.available === true ? badgeResult.value.badges ?? [] : []));
const badgesReason = computed(() => (badgeResult.value && badgeResult.value.available !== true ? badgeResult.value.reason || 'The badges are unavailable.' : null));
const badgeNote = computed(() => badgeResult.value?.note || BADGE_NOTE);
const badgeCommit = computed(() => badgeResult.value?.shortSha ?? null);
const pickedBadges = computed(() => BADGE_IDS.filter((id) => badgePicks.value.includes(id) && badges.value.some((b) => b.id === id)));
const canSaveBadges = computed(() => pickedBadges.value.length > 0 && !savingBadges.value);
const badgeSrc = (svg) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg ?? '')}`;

async function loadBadges() {
  const my = ++badgeSeq;
  const result = await fetchReportBadges(badgeStyle.value);
  if (my !== badgeSeq) return;
  badgeResult.value = result;
}

function pickBadgeStyle(style) {
  if (!BADGE_STYLES.includes(style) || !repoStore.repo) return;
  badgeStyle.value = style;
  rememberBadgeStyle(repoStore.repo.repoId, style);
  return loadBadges();
}

function toggleBadgePick(id, on) {
  const rest = badgePicks.value.filter((x) => x !== id);
  badgePicks.value = on ? BADGE_IDS.filter((x) => x === id || rest.includes(x)) : rest;
}

async function copyBadge(id, format) {
  const result = await copyReportBadge({ id, format, style: badgeStyle.value });
  if (result?.ok !== true) {
    insight.toast(result?.message ?? 'Could not copy the badge.');
    return;
  }
  copied.value = `${id}:${format}`;
  clearTimeout(copiedTimer);
  copiedTimer = setTimeout(() => { copied.value = null; }, COPIED_MS);
}

async function saveBadges() {
  if (!canSaveBadges.value) return;
  savingBadges.value = true;
  try {
    const result = await saveReportBadges({ ids: [...pickedBadges.value], style: badgeStyle.value });
    if (result?.ok === true) {
      const n = result.files?.length ?? pickedBadges.value.length;
      insight.toast(`Saved ${n} badge${n === 1 ? '' : 's'} to ${result.folder}`);
      await loadBadges();
    } else if (!result?.canceled) {
      insight.toast(`Could not save the badges: ${result?.error ?? result?.message ?? 'unknown error'}`);
    }
  } finally {
    savingBadges.value = false;
  }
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
  badgeSeq += 1;
  clearTimeout(copiedTimer);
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
      <div data-test="rp-badges" style="display:flex;flex-direction:column;gap:10px">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:.66rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">README Badges</span>
          <div role="group" aria-label="Badge style" style="display:flex;gap:2px;padding:2px;border-radius:6px;background:var(--om-inset);border:1px solid var(--om-border)">
            <button v-for="s in BADGE_STYLES" :key="s" type="button" data-test="rp-badge-style" :data-style="s" :aria-pressed="badgeStyle === s ? 'true' : 'false'" :style="{ border: 'none', fontFamily: 'inherit', fontSize: '.68rem', fontWeight: 500, padding: '3px 8px', borderRadius: '4px', cursor: 'pointer', background: badgeStyle === s ? 'var(--om-card)' : 'transparent', color: badgeStyle === s ? 'var(--om-text-strong)' : 'var(--om-text-muted)' }" @click="pickBadgeStyle(s)">{{ BADGE_STYLE_LABELS[s] }}</button>
          </div>
        </div>
        <span v-if="badgeResult === null" style="font-size:.74rem;color:var(--om-text-muted)">Building the badges…</span>
        <span v-else-if="badgesReason" style="font-size:.74rem;color:var(--om-text-muted)">{{ badgesReason }}</span>
        <div v-for="b in badges" :key="b.id" data-test="rp-badge" :data-id="b.id" :data-value="b.value" :data-style="b.style" style="display:flex;flex-direction:column;gap:6px;padding:10px;border-radius:6px;background:var(--om-card);border:1px solid var(--om-border)">
          <div style="display:flex;align-items:center;gap:8px">
            <input type="checkbox" data-test="rp-badge-pick" :checked="badgePicks.includes(b.id)" :aria-label="`Include ${b.label} in Save badges`" title="Include in Save badges…" style="margin:0;accent-color:var(--om-mint)" @change="toggleBadgePick(b.id, $event.target.checked)" />
            <img data-test="rp-badge-img" :src="badgeSrc(b.svg)" :alt="`${b.label}: ${b.value}`" style="display:block;max-width:100%" />
          </div>
          <code data-test="rp-badge-md" :title="b.markdown" style="min-width:0;font-family:var(--font-mono);font-size:.64rem;color:var(--om-text-muted);background:var(--om-inset);padding:4px 6px;border-radius:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ b.markdown }}</code>
          <div style="display:flex;gap:6px">
            <OmButton v-for="c in COPY_FORMATS" :key="c.format" data-test="rp-badge-copy" :data-format="c.format" variant="secondary" size="sm" :icon="copied === `${b.id}:${c.format}` ? 'check' : 'content-copy'" @click="copyBadge(b.id, c.format)">{{ copied === `${b.id}:${c.format}` ? 'Copied' : c.label }}</OmButton>
          </div>
        </div>
        <OmButton data-test="rp-badges-save" variant="secondary" icon="folder-download-outline" style="align-self:flex-start" :disabled="!canSaveBadges" @click="saveBadges">Save badges…</OmButton>
        <span data-test="rp-badges-note" style="font-size:.66rem;color:var(--om-text-muted);line-height:1.5">{{ badgeNote }}<template v-if="badgeCommit"> Analysed commit: <span style="font-family:var(--font-mono)">{{ badgeCommit }}</span>.</template> {{ NOTHING_WRITTEN }} Rendered locally as SVG, no external badge service.</span>
      </div>
    </div>
    <div style="flex:1;min-width:0;min-height:0;background:var(--om-inset);padding:20px;display:flex;justify-content:center">
      <iframe data-test="rp-preview" title="Report preview" sandbox="" :srcdoc="html" style="width:100%;max-width:820px;height:100%;border:none;border-radius:4px;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.4)"></iframe>
    </div>
  </div>
</template>
