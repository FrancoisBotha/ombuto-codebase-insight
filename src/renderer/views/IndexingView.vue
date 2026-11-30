<script setup>
// Analysis Pipeline screen (screen id 'indexing'; prototype lines 182–237) on
// real worker events (epic 1 FR-006): overall progress, per-stage status and
// counts, the live event log, a failed stage's error and the features that
// unlock as stages finish. Epic 32 FR-188: a permanent sidebar entry; with no
// run in flight it shows the open commit's last run (status, rows written,
// skip or failure reason and duration) without starting one, and the header
// Re-run is the incremental re-analysis behind ⌘R.
// Extract history shows commit progress; when history is shallow or
// unreadable (epic 3 FR-023) a card explains why and "Continue Without
// History" goes on to the complexity-only results. "Fetch Full History"
// stays disabled: the app never modifies the repository.
// AI enrichment (epic 12 FR-079) is the optional LLM stage: it reads "Off in
// Settings" with the skip reason while "Module summaries (LLM)" is off.
// Embed code (epic 16 §6, SEMRET-007) is the optional embedding stage: chunk
// progress while it runs, and the skip reason ("Semantic search is off" or
// "Embedding model not downloaded") when skipped.
// Stage switches (epic 32 FR-189, §6, PIPE-005): the independent stages carry
// a per-repo on/off switch at the right end of the row (Dependencies & secrets
// has two); the rest show mdi-lock-outline with the registry's reason. Extract
// blame is off and locked with "Needs Extract history" while history is off,
// and a stage whose repo Analysis option is off links "Off in Repository
// Settings" (epic 33, REPSET-005), opening Repository Settings at that row,
// with its switch disabled. A change saves through the PIPE-003 IPC and reads "Applies
// from the next run" until a run starts. A stage skipped as switched off reads
// "Off for this repo" (plus "· results from <sha7>") in its unit label slot.
// Rails note (epic 31 §6, RAILS-009): one line per Rails app detected in the
// open commit, "Rails app detected at <root> · N routes (M skipped as dynamic)
// · K constants unresolved", from the Rails detection record
// (metric_rails_app). Re-read when a run finishes; absent for non-Rails repos.
// Partial parses (epic 53 D2, CCPP-002): "n C/C++ files parsed partially
// (macros)" for the open commit, from the parse summary; re-read like the
// Rails note, absent when there are none.
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { stageFraction, shortSha, formatRelative, formatDuration } from '../lib/indexingModel.js';
import { historyIssue, HISTORY_UNAVAILABLE } from '../lib/historyModel.js';
import { aiStageLabels } from '../lib/moduleSummaryModel.js';
import { embedStageLabels } from '../lib/semanticSearchModel.js';
import { getModuleSummaries, getAnalysisStages, saveAnalysisStages, getStageGlobals, getRailsApps, getParseSummary } from '../data/insightData.js';
import { railsNotes } from '../lib/railsNoteModel.js';
import { partialParseNote } from '../lib/partialParseNoteModel.js';
import { stageControls, offForRepoLabel, normaliseSwitches, OFF_IN_SETTINGS, PENDING_CHANGE_LINE } from '../lib/stageSwitchModel.js';
import OmButton from '../components/ds/OmButton.vue';

const store = useInsightStore();
const repoStore = useRepoStore();

const LOG_LINES = 8;
/** The "Module summaries (LLM)" setting (null until main answers). */
const summariesOn = ref(null);
const now = ref(Date.now());
/** The open repo's stage switches (every switch on until main answers). */
const switches = ref(normaliseSwitches(null));
/** The repo's Analysis options that can switch a stage off; null = unknown (never "Off in Repository Settings"). */
const globals = ref({ secretScan: null, moduleSummaries: null, semanticSearch: null });
const savingSwitch = ref(false);
/** The open commit's detected Rails apps ([] for a non-Rails repo). */
const railsApps = ref([]);
const railsNoteRows = computed(() => railsNotes(railsApps.value));
const loadRailsApps = () => getRailsApps().then((apps) => { railsApps.value = apps; });
/** The open commit's parse summary (null until main answers). */
const parseSummary = ref(null);
const partialNote = computed(() => partialParseNote(parseSummary.value));
const loadParseSummary = () => getParseSummary().then((s) => { parseSummary.value = s; });
let ticker = null;

const STATUS = {
  pending: { icon: 'mdi-circle-outline', fg: 'var(--om-gray-400)', op: 0.55 },
  running: { icon: 'mdi-loading mdi-spin', fg: 'var(--om-teal)', op: 1 },
  done: { icon: 'mdi-check-circle', fg: 'var(--om-mint)', op: 1 },
  skipped: { icon: 'mdi-skip-next-circle-outline', fg: 'var(--om-gray-400)', op: 0.55 },
  failed: { icon: 'mdi-alert-circle', fg: 'var(--om-danger)', op: 1 },
};

const n = (v) => (Number.isFinite(v) ? v.toLocaleString() : null);

function count(s) {
  if (s.status === 'skipped') return 'Skipped';
  if (s.status === 'failed') return 'Failed';
  if (s.status === 'done') return n(s.rowsWritten) ?? n(s.total) ?? '—';
  if (s.status === 'running') {
    if (n(s.done) !== null && n(s.total) !== null) return n(s.done) + ' / ' + n(s.total);
    return n(s.done) ?? '…';
  }
  return n(s.total) !== null ? '0 / ' + n(s.total) : '—';
}

const repo = computed(() => repoStore.repo);
const inFlight = computed(() => repoStore.inFlight);

/** "running · started 2m ago", or "last run finished 3h ago · took 4m 12s" at rest. */
function runLine(run, running, at) {
  if (running) return 'running · started ' + (run.status === 'running' && run.startedAt ? formatRelative(run.startedAt, at) : 'just now');
  if (run.status === null) return 'no run yet';
  const verb = run.status === 'failed' ? 'failed' : run.status === 'done' ? 'finished' : run.status;
  const took = formatDuration(run.durationMs);
  return 'last run ' + verb + (run.finishedAt ? ' ' + formatRelative(run.finishedAt, at) : '') + (took ? ' · took ' + took : '');
}
const rerun = () => repoStore.reanalyse();

/** Saves one switch (PIPE-003 IPC); the change applies from the next run. */
async function toggleSwitch(c) {
  if (c.disabled || savingSwitch.value) return;
  savingSwitch.value = true;
  try {
    const result = await saveAnalysisStages({ [c.id]: !c.on });
    if (!result?.ok) {
      store.toast(result?.message || 'Could not save the stage switch.');
      return;
    }
    switches.value = normaliseSwitches(result.switches ?? { ...switches.value, [c.id]: !c.on });
    repoStore.markStagesPending();
  } finally {
    savingSwitch.value = false;
  }
}
/** "Off in Repository Settings": Repository Settings, scrolled to that option (`sfocus`). */
const openSettingsAt = (target) => store.go('repo-settings', { ...target });
const toggleStyle = (c) => ({ width: '34px', height: '18px', borderRadius: '999px', background: c.on ? 'var(--om-teal-btn)' : 'var(--om-gray-500)', position: 'relative', cursor: c.disabled ? 'not-allowed' : 'pointer', flexShrink: 0, opacity: c.disabled ? 0.45 : 1 });
const knobStyle = (c) => ({ position: 'absolute', top: '2px', left: c.on ? '16px' : '2px', width: '14px', height: '14px', borderRadius: '50%', background: '#fff', transition: 'left .15s' });
const idx = computed(() => {
  const run = repoStore.run;
  const pct = repoStore.progress * 100;
  const issue = historyIssue(run);
  const stages = run.stages.map((s) => {
    const st = STATUS[s.status] || STATUS.pending;
    const noHistory = s.id === 'extract_history' && issue !== null && s.status === 'skipped';
    const ai = aiStageLabels(s, { enabled: summariesOn.value }) ?? embedStageLabels(s);
    const offLabel = offForRepoLabel(s, run.stageSwitches);
    const controls = stageControls(s.id, { switches: switches.value, globals: globals.value });
    return {
      ...s,
      w: (stageFraction(s) * 100).toFixed(1) + '%',
      count: count(s),
      unitLabel: offLabel ?? (ai ? ai.unitLabel : noHistory ? HISTORY_UNAVAILABLE : s.status === 'skipped' ? 'not built yet' : s.unit || ''),
      note: offLabel ? null : ai ? ai.note : (s.status === 'running' || (s.status === 'skipped' && !noHistory)) && s.message ? s.message : null,
      lock: controls.lock,
      switches: controls.switches,
      duration: formatDuration(s.durationMs),
      icon: st.icon,
      iconFg: st.fg,
      barFg: s.status === 'failed' ? 'var(--om-danger)' : s.optional ? 'var(--om-indigo)' : s.status === 'done' ? 'var(--om-mint)' : 'var(--om-teal)',
      op: st.op,
    };
  });
  const ready = repoStore.ready.map((r) => ({
    ...r,
    icon: r.ok ? r.icon : 'mdi-lock-outline',
    fg: r.ok ? 'var(--om-mint)' : 'var(--om-gray-400)',
    op: r.ok ? 1 : 0.6,
    cursor: r.ok ? 'pointer' : 'default',
    go: () => r.ok && store.go(r.id),
  }));
  const log = run.log.slice(-LOG_LINES);
  const sub = [
    repo.value?.path || '',
    (repo.value?.branch || 'detached') + ' @ ' + (shortSha(run.commitSha || repo.value?.headSha) || '—'),
    runLine(run, inFlight.value, now.value),
  ].join(' · ');
  return { pct: Math.round(pct), pctW: pct.toFixed(1) + '%', sub, stages, ready, log, error: run.status === 'failed' ? run.error : null, issue, notice: run.notice ?? null };
});
const canExplore = computed(() => repoStore.exploring);
const goInventory = () => canExplore.value && store.go('inventory');
/** FR-023: carry on without git history; Complexity is the complexity-only result. */
const continueWithoutHistory = () => store.go('complexity');
const ISSUE_TITLE = { shallow: 'This repository is a shallow clone.', git_error: 'Git history couldn’t be read.' };
const FETCH_TIP = 'Codebase Insight never modifies your repository. Fetch the full history yourself, then re-analyse.';

onMounted(() => {
  repoStore.ensureRun();
  getModuleSummaries().then((on) => { summariesOn.value = on; });
  getAnalysisStages().then((v) => { if (v) switches.value = normaliseSwitches(v); });
  getStageGlobals().then((g) => { globals.value = g; });
  loadRailsApps();
  loadParseSummary();
  ticker = setInterval(() => { now.value = Date.now(); }, 1000);
});
onBeforeUnmount(() => clearInterval(ticker));
// A finished run (or another open commit) may detect different Rails apps.
watch(() => [repoStore.run.status, repoStore.run.commitSha, repo.value?.headSha], (now, before) => {
  if (now.some((v, i) => v !== before[i]) && repoStore.run.status !== 'running') {
    loadRailsApps();
    loadParseSummary();
  }
});
</script>

<template>
  <div data-pipeline-header style="display:flex;align-items:center;gap:12px;padding:12px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0">
    <div style="flex:1;display:flex;flex-direction:column;gap:2px">
      <div data-pipeline-title style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Analysis Pipeline</div>
      <div data-pipeline-sub style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ idx.sub }}</div>
      <div v-if="repoStore.stagesPending" data-pending-change style="font-size:.7rem;color:var(--om-text-muted)">{{ PENDING_CHANGE_LINE }}</div>
    </div>
    <OmButton data-rerun variant="secondary" icon="refresh" :disabled="inFlight || repoStore.busy" title="Re-analyse  ⌘R" @click="rerun">Re-run</OmButton>
    <OmButton variant="secondary" icon="pause">Pause</OmButton>
  </div>
  <div style="flex:1;overflow:auto;padding:24px;display:grid;grid-template-columns:minmax(0,1.5fr) minmax(300px,1fr);gap:20px;align-content:start">
    <div style="display:flex;flex-direction:column;gap:16px">
      <div v-if="idx.notice" data-rebuild-notice style="display:flex;gap:10px;align-items:flex-start;padding:10px 14px;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
        <span class="mdi mdi-information-outline" style="font-size:1.05rem;color:var(--om-teal)"></span>
        <span style="font-size:.78rem;color:var(--om-text-value);line-height:1.5">{{ idx.notice }}</span>
      </div>
      <div v-if="railsNoteRows.length" data-rails-note style="display:flex;gap:10px;align-items:flex-start;padding:10px 14px;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
        <span class="mdi mdi-train" style="font-size:1.05rem;color:var(--om-teal)"></span>
        <div style="display:flex;flex-direction:column;gap:2px;min-width:0">
          <span v-for="r in railsNoteRows" :key="r.root" :data-rails-app="r.root" style="font-size:.78rem;color:var(--om-text-value);line-height:1.5;word-break:break-word">{{ r.text }}</span>
        </div>
      </div>
      <div v-if="partialNote" data-partial-parse-note style="display:flex;gap:10px;align-items:flex-start;padding:10px 14px;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
        <span class="mdi mdi-code-braces" style="font-size:1.05rem;color:var(--om-teal)"></span>
        <span style="font-size:.78rem;color:var(--om-text-value);line-height:1.5">{{ partialNote }}</span>
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        <div style="display:flex;justify-content:space-between;align-items:baseline"><span style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Overall</span><span data-overall style="font-family:var(--font-mono);font-size:.8rem;color:var(--om-text-strong)">{{ idx.pct }}%</span></div>
        <div style="height:6px;border-radius:3px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: idx.pctW, background: idx.error ? 'var(--om-danger)' : 'var(--om-mint)', transition: 'width .2s' }"></div></div>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px">
        <div v-if="!idx.stages.length" style="padding:14px 16px;font-size:.78rem;color:var(--om-text-placeholder)">{{ inFlight ? 'Waiting for the pipeline to start…' : 'No run recorded for this commit yet.' }}</div>
        <div v-for="s in idx.stages" :key="s.id" :data-stage="s.id" :data-status="s.status" :style="{ display: 'grid', gridTemplateColumns: '24px minmax(0,1fr) auto', gap: '12px', padding: '14px 16px', borderBottom: '1px solid var(--om-border)', alignItems: 'start', opacity: s.op }">
          <span :class="'mdi ' + s.icon" :style="{ fontSize: '1.1rem', color: s.iconFg, marginTop: '1px' }"></span>
          <div style="display:flex;flex-direction:column;gap:6px;min-width:0">
            <div style="display:flex;align-items:center;gap:8px"><span style="font-size:.88rem;font-weight:600;color:var(--om-text-strong)">{{ s.label }}</span><span v-if="s.optional" data-stage-badge style="font-size:.6rem;font-weight:600;text-transform:uppercase;letter-spacing:.04em;padding:0 6px;border-radius:999px;color:var(--ai);border:1px solid var(--ai-line)">{{ s.badge || 'Optional' }}</span></div>
            <span style="font-size:.72rem;color:var(--om-text-muted)">{{ s.detail }}</span>
            <span v-if="s.note" data-stage-message style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ s.note }}</span>
            <span v-if="s.error" data-stage-error style="font-size:.72rem;color:var(--om-danger);white-space:pre-wrap;word-break:break-word">{{ s.error }}</span>
            <div style="height:3px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: s.w, background: s.barFg }"></div></div>
          </div>
          <div data-stage-right style="display:flex;align-items:flex-start;gap:14px">
            <div data-stage-controls style="display:flex;flex-direction:column;align-items:flex-end;gap:6px;padding-top:1px">
              <span v-if="s.lock" data-stage-lock class="mdi mdi-lock-outline" :title="s.lock" :aria-label="s.lock" style="font-size:.95rem;color:var(--om-gray-400)"></span>
              <div v-for="c in s.switches" :key="c.id" style="display:flex;align-items:center;gap:8px">
                <span v-if="s.switches.length > 1" style="font-size:.68rem;color:var(--om-text-muted)">{{ c.label }}</span>
                <a v-if="c.offInSettings" :data-off-in-settings="c.id" href="#" style="font-size:.68rem;color:var(--om-teal);text-decoration:none;cursor:pointer" @click.prevent="openSettingsAt(c.settingsTarget)">{{ OFF_IN_SETTINGS }}</a>
                <span v-if="c.lockReason" style="display:flex;align-items:center;gap:4px;font-size:.68rem;color:var(--om-text-muted)"><span :data-switch-lock="c.id" class="mdi mdi-lock-outline" :title="c.lockReason" style="color:var(--om-gray-400)"></span>{{ c.lockReason }}</span>
                <div :data-stage-switch="c.id" role="switch" :aria-checked="String(c.on)" :aria-disabled="String(c.disabled)" :aria-label="c.label" :title="c.lockReason || (c.offInSettings ? OFF_IN_SETTINGS : c.label)" :style="toggleStyle(c)" @click="toggleSwitch(c)"><div :style="knobStyle(c)"></div></div>
              </div>
            </div>
            <div style="display:flex;flex-direction:column;align-items:flex-end;gap:2px;min-width:120px">
              <span data-stage-count style="font-family:var(--font-mono);font-size:.82rem;color:var(--om-text-strong)">{{ s.count }}</span>
              <span data-stage-unit style="font-size:.65rem;color:var(--om-text-muted)">{{ s.unitLabel }}</span>
              <span v-if="s.duration" data-stage-duration style="font-family:var(--font-mono);font-size:.65rem;color:var(--om-text-muted)" title="Duration">{{ s.duration }}</span>
            </div>
          </div>
        </div>
      </div>
      <div data-log style="background:var(--om-terminal);border:1px solid var(--om-border);border-radius:6px;padding:10px 12px;font-family:var(--font-mono);font-size:.68rem;line-height:1.7;color:var(--om-text-muted)">
        <div v-if="!inFlight" data-log-rest style="color:var(--om-gray-400)">No run in progress</div>
        <div v-else-if="!idx.log.length" style="color:var(--om-gray-400)">Waiting for events…</div>
        <div v-for="(l, i) in idx.log" :key="i + l.t + l.m" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis"><span style="color:var(--om-gray-400)">{{ l.t }}</span>  {{ l.m }}</div>
      </div>
    </div>
    <div style="display:flex;flex-direction:column;gap:16px">
      <div v-if="idx.issue" data-history-issue :data-kind="idx.issue.kind" style="background:var(--om-card);border:1px solid var(--om-tone-yellow-border);border-radius:8px;overflow:hidden">
        <div style="display:flex;gap:12px;padding:14px 16px;background:var(--om-tone-yellow-bg)">
          <span class="mdi mdi-source-commit" style="font-size:1.2rem;color:var(--om-tone-yellow-fg)"></span>
          <div style="display:flex;flex-direction:column;gap:4px;min-width:0">
            <span style="font-size:.9rem;font-weight:600;color:var(--om-tone-yellow-fg)">{{ ISSUE_TITLE[idx.issue.kind] }}</span>
            <span style="font-size:.76rem;color:var(--om-text-value);line-height:1.5;word-break:break-word">{{ idx.issue.reason }}</span>
          </div>
        </div>
        <div style="padding:12px 16px;display:flex;flex-direction:column;gap:10px">
          <span style="font-size:.72rem;color:var(--om-text-muted);line-height:1.5">Hotspots, churn and the history panels show “{{ HISTORY_UNAVAILABLE }}”. Hotspots ranks by complexity only.</span>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <OmButton variant="secondary" icon="download-outline" disabled :title="FETCH_TIP">Fetch Full History</OmButton>
            <OmButton variant="primary" icon="arrow-right" @click="continueWithoutHistory">Continue Without History</OmButton>
          </div>
        </div>
      </div>
      <div v-if="inFlight" data-explore style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:16px;display:flex;flex-direction:column;gap:12px">
        <div style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">Start exploring now</div>
        <div style="font-size:.78rem;color:var(--om-text-muted);line-height:1.5">Results appear as each stage finishes. Partial views are marked until analysis completes.</div>
        <div style="display:flex;flex-direction:column;gap:6px">
          <div v-for="r in idx.ready" :key="r.id" :data-ready="r.id" @click="r.go" v-hover="'background:var(--om-card-raised)'" :style="{ display: 'flex', alignItems: 'center', gap: '10px', padding: '8px 10px', borderRadius: '6px', background: 'var(--om-inset)', fontSize: '.8rem', cursor: r.cursor, opacity: r.op }">
            <span :class="'mdi ' + r.icon" :style="{ color: r.fg }"></span>
            <span style="flex:1;color:var(--om-text)">{{ r.label }}</span>
            <span style="font-size:.65rem;color:var(--om-text-muted)">{{ r.state }}</span>
          </div>
        </div>
        <OmButton variant="primary" icon="arrow-right" :disabled="!canExplore" @click="goInventory">Explore Partial Results</OmButton>
      </div>
      <div style="display:flex;gap:10px;padding:12px 14px;border-radius:6px;background:var(--om-mint-tint);font-size:.75rem;line-height:1.5;color:var(--om-text-value)">
        <span class="mdi mdi-shield-lock-outline" style="color:var(--om-mint);font-size:1rem"></span>
        <span>Everything here runs on this machine. LLM summaries use <span style="font-family:var(--font-mono)">llama3.1:8b</span> via Ollama on localhost.</span>
      </div>
    </div>
  </div>
</template>
