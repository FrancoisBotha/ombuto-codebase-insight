<script setup>
// Security screen (SECF-011, epic 29 FR-176, §6): likely security weaknesses in
// the code at the analysed commit, from the SECF-010 security:* IPC queries
// (src/main/queries/securityQueries.js) through the data seam.
//
// - Stat strip: unsuppressed findings by severity and by confidence, and the
//   suppressed count.
// - Filters: severity, confidence, CWE, language and rule dropdowns, and a
//   "Suppressed (N)" toggle that shows only the suppressed findings, with
//   their reason. Suppressed findings are hidden otherwise (FR-177).
// - Findings table: confidence, severity, rule title, location (path:line),
//   CWE and reach ("4 routes" / "—"), sorted by confidence then severity.
//   Every row has Open in Files (Files at the finding's lines); clicking the
//   row opens the detail panel.
// - Detail panel, in the §6 order: title; badges; "Why we think so" (the
//   evidence ladder); the code lines with the match highlighted (read from
//   the file content, never stored by the analysis); fix; CWE / OWASP as
//   text; Suppress… (the inline comment to add, plus Add repo rule).
// - Empty state: the scan is heuristic, so it never says the code is safe.
// Location state (navHistory.js): secF (the filters) and secSel (the open finding).
import { computed, onMounted, ref, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import OmBadge from '../components/ds/OmBadge.vue';
import OmTooltip from '../components/ds/OmTooltip.vue';
import MetricTip from '../components/ds/MetricTip.vue';
import {
  fetchSecurityStats, fetchSecurityFindings, fetchSecurityFinding, fetchFileContent, addSecuritySuppression,
} from '../data/insightData.js';
import {
  SECURITY_COLUMNS, SECURITY_FILTERS, SECURITY_EMPTY,
  securityRow, sortFindings, filterFindings, filterOptions, statStrip, evidenceLines, codeLines,
  suppressComment, classificationText, reachLabel,
} from '../lib/securityModel.js';

const store = useInsightStore();
const repo = useRepoStore();
const S = store.state;

// --- data ----------------------------------------------------------------------

const stats = ref(null); // security:stats, or null (no bridge / failed)
const list = ref([]); // every finding of the commit, suppressed ones included
const loaded = ref(false);
const F = computed(() => S.secF || {}); // the filters (location state)
let seq = 0;

async function load() {
  const s = ++seq;
  const [st, res] = await Promise.all([fetchSecurityStats(), fetchSecurityFindings({ suppressed: 'all' })]);
  if (s !== seq) return;
  stats.value = st;
  list.value = res?.findings ?? [];
  loaded.value = true;
}

onMounted(load);
// Re-read when another repository opens or a run finishes.
watch(() => [repo.repo?.repoId, repo.run?.status], () => load());

const state = computed(() => ({
  loading: !loaded.value,
  unavailable: loaded.value && !stats.value,
  empty: loaded.value && !!stats.value && !list.value.some((f) => !f.suppressed) && !F.value.suppressed,
}));

// --- filters, table ------------------------------------------------------------

const setFilter = (k, v) => store.setState({ secF: { ...F.value, [k]: v } });
const allRows = computed(() => list.value.map(securityRow));
const rows = computed(() => sortFindings(filterFindings(allRows.value, F.value)));
const suppressedCount = computed(() => stats.value?.suppressed ?? allRows.value.filter((r) => r.suppressed).length);
const options = computed(() => {
  const o = filterOptions(allRows.value.filter((r) => r.suppressed === (F.value.suppressed === true)));
  return SECURITY_FILTERS.map((f) => ({ ...f, value: F.value[f.k] || '', options: o[f.k] }));
});
const toggleSuppressed = () => setFilter('suppressed', !F.value.suppressed);
const strip = computed(() => statStrip(stats.value));

const openInFiles = (r) => store.openFileAt(r.path, r.startLine, r.endLine);
const pick = (r) => store.setState({ secSel: r.id });
const analyse = () => (repo.repo ? repo.refresh() : store.go('welcome'));

// --- detail panel --------------------------------------------------------------

const detail = ref(null);
const content = ref(null); // the finding file's text, or null
const supOpen = ref(false);
const ruleMsg = ref(null); // { ok, text } after Add repo rule
let dseq = 0;

async function loadDetail(id) {
  const s = ++dseq;
  supOpen.value = false;
  ruleMsg.value = null;
  if (!Number.isInteger(id)) { detail.value = null; content.value = null; return; }
  const d = await fetchSecurityFinding(id);
  if (s !== dseq) return;
  detail.value = d;
  content.value = null;
  if (!d) return;
  const file = await fetchFileContent(d.path).catch(() => null);
  if (s === dseq) content.value = typeof file?.content === 'string' ? file.content : null;
}
watch(() => S.secSel, (id) => loadDetail(id), { immediate: true });

const D = computed(() => {
  const d = detail.value;
  if (!d) return null;
  const r = securityRow(d);
  return {
    ...r,
    message: d.message,
    fix: d.fix,
    evidence: evidenceLines(d),
    entryPoints: (d.entryPoints ?? []).slice(0, 6),
    moreEntryPoints: Math.max(0, (d.entryPoints ?? []).length - 6),
    code: codeLines(content.value, r.startLine, r.endLine),
    classification: classificationText(d),
    comment: suppressComment(r.ruleId, r.language),
    reach: reachLabel(d.entryPointsReached),
  };
});

async function addRepoRule() {
  const d = D.value;
  if (!d) return;
  const res = await addSecuritySuppression({ ruleId: d.ruleId, path: d.path });
  ruleMsg.value = res?.ok
    ? { ok: true, text: `Added a repo rule for ${d.ruleId} in ${d.path}. It applies from the next analysis.` }
    : { ok: false, text: res?.message || 'Could not add the repo rule.' };
}
const openRepoSettings = () => store.openRepoSettings();
const closeDetail = () => store.setState({ secSel: null });

/** Glossary ids of the column headers with a MetricTip. */
const COL_METRIC = { conf: 'confidence', cwe: 'cwe' };
const GRID ='110px 100px minmax(200px,2fr) minmax(180px,1.6fr) 110px 80px 120px';
const label = { fontSize: '.6rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.5px', color: 'var(--om-text-muted)' };
</script>

<template>
  <div data-test="sec-head" style="display:flex;align-items:center;gap:12px;padding:12px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0">
    <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto;min-width:0">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Security</div>
      <div data-test="sec-sub" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">Likely weaknesses in the code · ranked by evidence · heuristic</div>
    </div>
    <div v-if="loaded && stats" data-test="sec-strip" style="display:flex;gap:16px;align-items:flex-end">
      <div v-for="c in strip" :key="c.k" data-test="sec-stat" :data-k="c.k" :data-group="c.group" style="display:flex;flex-direction:column;align-items:flex-end">
        <span data-test="sec-stat-v" :style="{ fontFamily: 'var(--font-mono)', fontSize: '1rem', color: c.v > 0 ? 'var(--om-tone-' + c.tone + '-fg)' : 'var(--om-text-muted)' }">{{ c.v }}</span>
        <span :style="label"><MetricTip :metric="c.metric" :value="c.v">{{ c.group === 'confidence' ? c.l + ' conf.' : c.l }}</MetricTip></span>
      </div>
    </div>
  </div>

  <div v-if="state.loading" data-test="sec-loading" style="flex:1;padding:16px 20px;display:flex;align-items:center;gap:8px;font-size:.75rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--om-teal)"></span>Loading security findings…</div>

  <div v-else-if="state.unavailable || state.empty" :data-test="state.empty ? 'sec-empty' : 'sec-unavailable'" style="flex:1;display:flex;align-items:center;justify-content:center;padding:40px">
    <div style="max-width:460px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center">
      <div style="width:52px;height:52px;border-radius:999px;background:var(--om-inset);display:flex;align-items:center;justify-content:center"><span class="mdi mdi-shield-alert-outline" style="font-size:1.6rem;color:var(--om-text-muted)"></span></div>
      <div v-if="state.empty" style="font-size:.9rem;color:var(--om-text-strong);line-height:1.55;text-wrap:pretty">{{ SECURITY_EMPTY }}</div>
      <div v-else style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55">Open and analyse a repository to see likely security issues.</div>
      <button v-if="state.empty && suppressedCount > 0" data-test="sec-suppressed" class="om-btn om-btn--secondary" @click="toggleSuppressed">Suppressed ({{ suppressedCount }})</button>
      <button @click="analyse" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.8rem;padding:6px 14px;border-radius:6px;cursor:pointer">{{ repo.repo ? 'Re-analyse' : 'Open Repository' }}</button>
    </div>
  </div>

  <template v-else>
    <div data-test="sec-filters" style="display:flex;align-items:center;gap:8px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-wrap:wrap;flex-shrink:0">
      <select v-for="f in options" :key="f.k" data-test="sec-filter" :data-filter="f.k" class="om-input" :value="f.value" :title="'Filter by ' + f.l.toLowerCase()" @change="setFilter(f.k, $event.target.value)" style="width:auto;padding:4px 8px;font-size:.74rem">
        <option value="">{{ f.all }}</option>
        <option v-for="o in f.options" :key="o.value" :value="o.value">{{ o.label }}</option>
      </select>
      <button data-test="sec-suppressed" :aria-pressed="String(!!F.suppressed)" @click="toggleSuppressed" :style="{ fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '4px 10px', borderRadius: '999px', cursor: 'pointer', background: F.suppressed ? 'var(--om-mint-tint-strong)' : 'transparent', color: F.suppressed ? 'var(--om-mint)' : 'var(--om-text-muted)', border: '1px solid ' + (F.suppressed ? 'var(--om-mint)' : 'var(--om-border)') }">Suppressed ({{ suppressedCount }})</button>
      <span data-test="sec-shown" style="margin-left:auto;font-size:.68rem;color:var(--om-text-muted)">{{ rows.length }} shown · high confidence first · click a row for details</span>
    </div>

    <div style="flex:1;min-height:0;display:flex">
      <div style="flex:1;min-width:0;overflow:auto">
        <div data-test="sec-table" style="min-width:920px">
          <div :style="{ position: 'sticky', top: 0, zIndex: 2, display: 'grid', gridTemplateColumns: GRID, gap: '12px', padding: '8px 20px', background: 'var(--om-surface)', borderBottom: '1px solid var(--om-border)' }">
            <span v-for="c in SECURITY_COLUMNS" :key="c.k" :style="label">
              <component :is="COL_METRIC[c.k] ? MetricTip : 'span'" v-bind="COL_METRIC[c.k] ? { metric: COL_METRIC[c.k] } : {}"><span data-test="sec-col" :data-col="c.k">{{ c.l }}</span></component>
            </span>
            <span></span>
          </div>
          <div v-for="r in rows" :key="r.key" data-test="sec-row" :data-id="r.id" role="button" tabindex="0" :aria-selected="String(S.secSel === r.id)" @click="pick(r)" @keydown.enter="pick(r)" v-hover="'background:var(--om-surface)'" :style="{ display: 'grid', gridTemplateColumns: GRID, gap: '12px', padding: '8px 20px', borderBottom: '1px solid var(--om-border)', alignItems: 'center', fontSize: '.76rem', cursor: 'pointer', background: S.secSel === r.id ? 'var(--om-surface)' : 'transparent' }">
            <span data-test="sec-conf"><OmTooltip :text="r.conf.tip"><OmBadge kind="flag" :tone="r.conf.tone">{{ r.conf.label }}</OmBadge></OmTooltip></span>
            <span><OmBadge data-test="sec-sev" kind="flag" :tone="r.sev.tone">{{ r.sev.label }}</OmBadge></span>
            <div style="display:flex;flex-direction:column;min-width:0">
              <span data-test="sec-title" style="color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="r.ruleId">{{ r.title }}</span>
              <span v-if="r.suppressed" data-test="sec-reason" style="font-size:.62rem;color:var(--om-text-muted)">{{ r.suppressionText }} ({{ r.suppression }})</span>
            </div>
            <span data-test="sec-loc" style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-teal);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;direction:rtl;text-align:left" :title="r.loc"><bdi>{{ r.loc }}</bdi></span>
            <span data-test="sec-cwe" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="r.cweText">{{ r.cweText }}</span>
            <span data-test="sec-reach" style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-value)">{{ r.reachText }}</span>
            <button data-test="sec-open" class="om-btn om-btn--secondary" :title="'Open ' + r.loc + ' in Files'" @click.stop="openInFiles(r)" style="font-size:.68rem;padding:2px 8px"><span class="mdi mdi-file-code-outline"></span>Open in Files</button>
          </div>
          <div v-if="!rows.length" data-test="sec-nomatch" style="padding:40px;text-align:center;font-size:.8rem;color:var(--om-text-muted)">{{ F.suppressed ? 'No suppressed findings match these filters.' : 'No findings match these filters.' }}</div>
        </div>
      </div>

      <aside v-if="D" data-test="sec-detail" style="width:440px;flex-shrink:0;border-left:1px solid var(--om-border);overflow:auto;padding:16px 18px;display:flex;flex-direction:column;gap:14px;background:var(--om-card)">
        <div data-part="title" style="display:flex;align-items:flex-start;gap:8px">
          <div style="display:flex;flex-direction:column;gap:2px;min-width:0;margin-right:auto">
            <div style="font-size:.95rem;font-weight:600;color:var(--om-text-strong)">{{ D.title }}</div>
            <div style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ D.ruleId }} · {{ D.loc }}</div>
          </div>
          <button title="Close" @click="closeDetail" style="border:none;background:transparent;color:var(--om-text-muted);cursor:pointer;font-size:1rem"><span class="mdi mdi-close"></span></button>
        </div>

        <div data-part="badges" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
          <OmTooltip :text="D.conf.tip"><OmBadge kind="flag" :tone="D.conf.tone">{{ D.conf.label }} confidence</OmBadge></OmTooltip>
          <OmBadge kind="flag" :tone="D.sev.tone">{{ D.sev.label }}</OmBadge>
          <span v-if="D.suppressed" style="font-size:.68rem;color:var(--om-text-muted)">{{ D.suppressionText }}</span>
          <button data-test="sec-detail-open" class="om-btn om-btn--secondary" style="margin-left:auto;font-size:.68rem;padding:2px 8px" :title="'Open ' + D.loc + ' in Files'" @click="openInFiles(D)"><span class="mdi mdi-file-code-outline"></span>Open in Files</button>
        </div>

        <div data-part="evidence" style="display:flex;flex-direction:column;gap:6px">
          <div :style="label"><MetricTip metric="evidence">Why we think so</MetricTip></div>
          <div v-if="D.message" style="font-size:.78rem;color:var(--om-text-value);line-height:1.5">{{ D.message }}</div>
          <ul style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px">
            <li v-for="(e, i) in D.evidence" :key="i" data-test="sec-evidence" style="font-size:.76rem;color:var(--om-text-strong);line-height:1.45">{{ e }}</li>
          </ul>
          <div v-if="D.entryPoints.length" data-test="sec-entry-points" style="display:flex;flex-direction:column;gap:2px;padding-left:18px">
            <span v-for="p in D.entryPoints" :key="p.entryId" style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ p.label }} · {{ p.path }}{{ p.line ? ':' + p.line : '' }}</span>
            <span v-if="D.moreEntryPoints" style="font-size:.66rem;color:var(--om-text-muted)">and {{ D.moreEntryPoints }} more</span>
          </div>
        </div>

        <div data-part="code" style="display:flex;flex-direction:column;gap:6px">
          <div :style="label">Code</div>
          <div v-if="D.code.length" style="border:1px solid var(--om-border);border-radius:6px;background:var(--om-inset);overflow:auto;font-family:var(--font-mono);font-size:.7rem;line-height:1.55">
            <div v-for="l in D.code" :key="l.n" data-test="sec-code-line" :data-n="l.n" :data-hit="String(l.hit)" :style="{ display: 'flex', gap: '10px', padding: '0 8px', whiteSpace: 'pre', background: l.hit ? 'var(--om-mint-tint-strong)' : 'transparent', borderLeft: '2px solid ' + (l.hit ? 'var(--om-mint)' : 'transparent') }"><span style="width:34px;flex-shrink:0;text-align:right;color:var(--om-text-placeholder)">{{ l.n }}</span><span style="color:var(--om-text-value)">{{ l.text }}</span></div>
          </div>
          <div v-else style="font-size:.72rem;color:var(--om-text-muted)">The file content is not available. Open it in Files to see the lines.</div>
        </div>

        <div data-part="fix" style="display:flex;flex-direction:column;gap:6px">
          <div :style="label">Fix</div>
          <div style="font-size:.78rem;color:var(--om-text-value);line-height:1.5">{{ D.fix || 'No fix text for this rule.' }}</div>
        </div>

        <div data-part="class" style="display:flex;flex-direction:column;gap:6px">
          <div :style="label">CWE / OWASP</div>
          <div data-test="sec-class" style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-value)">{{ D.classification || '—' }}</div>
        </div>

        <div data-part="suppress" style="display:flex;flex-direction:column;gap:8px">
          <button data-test="sec-suppress" class="om-btn om-btn--secondary" style="align-self:flex-start" :aria-expanded="String(supOpen)" @click="supOpen = !supOpen"><span class="mdi mdi-eye-off-outline"></span>Suppress…</button>
          <div v-if="supOpen" data-test="sec-suppress-panel" style="display:flex;flex-direction:column;gap:8px">
            <div style="font-size:.72rem;color:var(--om-text-muted);line-height:1.5">Add this comment on the finding's line or the line above it:</div>
            <code data-test="sec-comment" style="font-family:var(--font-mono);font-size:.72rem;padding:6px 8px;border-radius:4px;background:var(--om-inset);border:1px solid var(--om-border);color:var(--om-text-strong)">{{ D.comment }}</code>
            <div style="font-size:.72rem;color:var(--om-text-muted);line-height:1.5">Or suppress this rule in this file for the repository. Rules are listed under Repository Settings → Suppressions.</div>
            <div style="display:flex;gap:8px;align-items:center">
              <button data-test="sec-add-rule" class="om-btn om-btn--secondary" @click="addRepoRule">Add repo rule</button>
              <button class="om-btn om-btn--secondary" @click="openRepoSettings">Repository Settings</button>
            </div>
            <div v-if="ruleMsg" data-test="sec-rule-msg" :style="{ fontSize: '.7rem', color: ruleMsg.ok ? 'var(--om-mint)' : 'var(--om-danger)' }">{{ ruleMsg.text }}</div>
          </div>
        </div>
      </aside>
    </div>
  </template>
</template>
