<script setup>
// External Service Calls screen (EGRS-005, epic 35 FR-197, §3 and §6): what the
// code talks to outside itself, from the EGRS-004 egress:* queries through the
// data seam. Phone-home flags arrive computed with the repo's expected-services
// allowlist applied.
//
// - Stat strip: destinations, call sites, phone-home flags, telemetry SDKs,
//   dynamic destinations and the last audit. Under it, one muted line says the
//   inventory is a lower bound, with a "Why?" link to this screen's help.
// - Tabs: Destinations, Packages, Declared and Audit (EGRS-008: the latest
//   phone-home audit, its run and confirmation dialog, EgressAuditTab.vue).
// - AI-resolved (EGRS-008): a destination a verified audit claim resolves shows
//   the host with an "AI-resolved" mark and its citation. Unverified claims
//   never reach this table; they are listed apart in the Audit tab.
// - Destinations: filters (capability, when it runs, flagged); flagged rows
//   first, then the rest, then a collapsed Expected section. Columns:
//   destination and service label, capability chips, sites, when-it-runs
//   badges, confidence and flags. Clicking a row opens the detail panel: call
//   sites with snippets and Open in Files, the evidence, the entry points that
//   reach it, identity reads, flag reasons, Mark as expected and Explain
//   (EGRS-007): an AI explanation of the destination (kind egress) in four
//   sections, with loading and error states; a cached one is shown as soon
//   as the destination opens.
// - Expected services (EGRS-006, epic 35 §3): Mark as expected adds the host,
//   or the env var name for a "from X" destination, to the repo's allowlist
//   (expectedServicesStore, shared with the Repository Settings card). Expected
//   rows and an expected destination's panel offer Unmark, which removes the
//   entries that match it. Main applies the allowlist at query time, so every
//   saved change just re-runs the egress:* queries: no re-analysis.
// Location state (navHistory.js): egSel (the open destination), egTab (the
// tab) and egF (the filters).
import { computed, onMounted, ref, shallowRef, watch } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { useRepoStore } from '../stores/repoStore.js';
import { useHelpStore } from '../stores/helpStore.js';
import { useExpectedServicesStore } from '../stores/expectedServicesStore.js';
import OmBadge from '../components/ds/OmBadge.vue';
import EgressAuditTab from '../components/egress/EgressAuditTab.vue';
import {
  fetchEgressStats, fetchEgressDestinations, fetchEgressDestination, fetchEgressPackages, fetchEgressDeclared, fetchFileContent,
  fetchExplanation, generateExplanation, regenerateExplanation,
} from '../data/insightData.js';
import { createHotspotExplainer } from '../lib/explainModel.js';
import { EGRESS_EXPLANATION_KIND, egressExplainBlock } from '../lib/egressExplainModel.js';
import {
  EGRESS_COLUMNS, EGRESS_TABS, EGRESS_FILTERS, LOWER_BOUND_NOTE, LOWER_BOUND_HELP,
  destinationRow, groupDestinations, filterDestinations, filterOptions, statStrip, siteRow, identityText,
  packageRows, declaredGroups, normaliseTab, capabilityLabel, expectedEntryFor, matchingEntries,
} from '../lib/egressModel.js';

const store = useInsightStore();
const repo = useRepoStore();
const help = useHelpStore();
const expected = useExpectedServicesStore();
const S = store.state;

// --- data ----------------------------------------------------------------------

const stats = ref(null); // egress:stats, or null (no bridge / failed)
const list = ref([]); // every destination at the commit, expected ones included
const packages = ref([]);
const declared = ref([]);
const loaded = ref(false);
let seq = 0;

async function load() {
  const s = ++seq;
  const [st, ds, pk, dc] = await Promise.all([fetchEgressStats(), fetchEgressDestinations(), fetchEgressPackages(), fetchEgressDeclared()]);
  if (s !== seq) return;
  stats.value = st;
  list.value = Array.isArray(ds) ? ds : [];
  packages.value = Array.isArray(pk) ? pk : [];
  declared.value = Array.isArray(dc) ? dc : [];
  loaded.value = true;
}

onMounted(() => { load(); expected.load(); });
// Re-read when another repository opens or a run finishes.
watch(() => [repo.repo?.repoId, repo.run?.status], () => { load(); expected.load(); });

const unavailable = computed(() => loaded.value && !stats.value);
const strip = computed(() => statStrip(stats.value));
const tab = computed(() => normaliseTab(S.egTab));
const setTab = (k) => store.setState({ egTab: k });
// "Why?" opens the help at its lower-bound question (EGRS-009).
const openHelp = () => help.openSection(LOWER_BOUND_HELP.section, LOWER_BOUND_HELP.question);
const analyse = () => (repo.repo ? repo.refresh() : store.go('welcome'));

// --- destinations: filters, sections ------------------------------------------------

const F = computed(() => S.egF || {});
const setFilter = (k, v) => store.setState({ egF: { ...F.value, [k]: v } });
const allRows = computed(() => list.value.map(destinationRow));
const options = computed(() => {
  const o = filterOptions(allRows.value);
  return EGRESS_FILTERS.map((f) => ({ ...f, value: F.value[f.k] || '', options: o[f.k] }));
});
const shown = computed(() => filterDestinations(allRows.value, F.value));
const expOpen = ref(false);
const sections = computed(() => {
  const g = groupDestinations(shown.value);
  return [
    { k: 'flagged', rows: g.flagged },
    { k: 'rest', rows: g.rest },
    { k: 'expected', rows: g.expected, collapsible: true },
  ].filter((s) => s.rows.length);
});
const pick = (r) => store.setState({ egSel: r.key });

// --- detail panel --------------------------------------------------------------

const detail = ref(null);
const contents = ref({}); // path → file text
let dseq = 0;

async function loadDetail(key) {
  const s = ++dseq;
  if (typeof key !== 'string' || !key) { detail.value = null; contents.value = {}; return; }
  const d = await fetchEgressDestination(key);
  if (s !== dseq) return;
  detail.value = d;
  contents.value = {};
  if (!d) return;
  const paths = [...new Set((d.sites ?? []).map((x) => x.path))].slice(0, 12);
  const files = await Promise.all(paths.map((p) => fetchFileContent(p).catch(() => null)));
  if (s !== dseq) return;
  contents.value = Object.fromEntries(paths.map((p, i) => [p, typeof files[i]?.content === 'string' ? files[i].content : null]));
}
watch(() => S.egSel, (key) => loadDetail(key), { immediate: true });

const D = computed(() => {
  const d = detail.value;
  if (!d) return null;
  const r = destinationRow(d);
  const sites = (d.sites ?? []).map((x) => siteRow(x, contents.value[x.path] ?? null));
  const seen = new Set();
  const evidence = sites.map((x) => x.evidence).filter((e) => {
    const k = e.text + '|' + (e.code ?? '');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return {
    ...r,
    sites,
    evidence,
    entryPoints: d.entryPoints ?? [],
    identity: (d.identityReads ?? []).map(identityText),
  };
});
const closeDetail = () => store.setState({ egSel: null });

// --- expected services: mark, un-mark (EGRS-006) ----------------------------------

const markError = ref(null);
// A saved change here or in Repository Settings: flags are recomputed by the next query.
watch(() => expected.version, () => { load(); loadDetail(S.egSel); });
watch(() => S.egSel, () => { markError.value = null; });
const markEntry = computed(() => (detail.value ? expectedEntryFor(detail.value) : null));
const markTitle = computed(() => {
  const e = markEntry.value;
  if (!e) return 'A dynamic destination cannot be marked as expected';
  return `Add ${e.kind === 'env' ? 'the environment variable ' : ''}${e.value} to this repository's expected services`;
});
async function markExpected() {
  const entry = markEntry.value;
  if (!entry || expected.saving) return;
  markError.value = await expected.add(entry);
}
/** Removes every allowlist entry that makes `d` (a raw destination) expected. */
async function unmark(d) {
  if (!d || expected.saving) return;
  const found = matchingEntries(d, expected.entries);
  const own = expectedEntryFor(d);
  const targets = found.length ? found : own ? [own] : [];
  let message = null;
  for (const e of targets) message = (await expected.remove({ kind: e.kind, value: e.value })) || message;
  markError.value = message;
}
const unmarkRow = (r) => unmark(list.value.find((d) => d.destinationKey === r.key));

// --- Explain (EGRS-007) ------------------------------------------------------------

const explainState = shallowRef({ status: 'idle', explanation: null, error: null });
const explainer = createHotspotExplainer({
  fetchCached: (key) => fetchExplanation(EGRESS_EXPLANATION_KIND, key),
  generate: (key) => generateExplanation(EGRESS_EXPLANATION_KIND, key),
  regenerate: (key) => regenerateExplanation(EGRESS_EXPLANATION_KIND, key),
  onChange: (st) => { explainState.value = st; },
});
watch(() => S.egSel, (key) => explainer.select(typeof key === 'string' && key ? key : null), { immediate: true });
const X = computed(() => egressExplainBlock(explainState.value));
const explain = () => explainer.explain();
const reExplain = () => explainer.regenerate();
const openInFiles = (x) => store.openFileAt(x.path, x.line, x.line);
const openCite = (cite) => {
  const m = /^(.+):(\d+)$/.exec(String(cite ?? ''));
  if (m) store.openFileAt(m[1], Number(m[2]), Number(m[2]));
};
// A finished audit: re-read the stat strip and the destinations (verified claims resolve them).
const auditChanged = () => { load(); loadDetail(S.egSel); };

// --- Packages, Declared ----------------------------------------------------------

const pkgRows = computed(() => packageRows(packages.value));
const declGroups = computed(() => declaredGroups(declared.value));

const GRID = 'minmax(220px,2fr) minmax(140px,1.2fr) 60px minmax(150px,1fr) 90px minmax(160px,1.2fr)';
const PKG_GRID = 'minmax(200px,2fr) 90px 100px minmax(120px,1fr) minmax(140px,1fr) 60px 140px';
const label = { fontSize: '.6rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '.5px', color: 'var(--om-text-muted)' };
const chip = { fontSize: '.62rem', padding: '0 6px', borderRadius: '999px', border: '1px solid var(--om-border)', color: 'var(--om-text-value)', whiteSpace: 'nowrap' };
const reasonChip = { ...chip, border: '1px solid var(--om-warning)', color: 'var(--om-warning)' };
const SECTION_LABEL = { flagged: 'Possible phoning home', rest: 'Other destinations', expected: 'Expected' };
</script>

<template>
  <div data-test="eg-head" style="display:flex;align-items:center;gap:12px;padding:12px 20px 6px;flex-shrink:0">
    <div style="display:flex;flex-direction:column;gap:2px;margin-right:auto;min-width:0">
      <div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">External Service Calls</div>
      <div style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">What the code talks to outside itself · static · local only</div>
    </div>
    <div v-if="loaded && stats" data-test="eg-strip" style="display:flex;gap:16px;align-items:flex-end">
      <div v-for="c in strip" :key="c.k" data-test="eg-stat" :data-k="c.k" :title="c.tip || null" style="display:flex;flex-direction:column;align-items:flex-end">
        <span data-test="eg-stat-v" :style="{ fontFamily: 'var(--font-mono)', fontSize: '1rem', color: c.warn ? 'var(--om-warning)' : c.v === '0' || c.v === 'never' ? 'var(--om-text-muted)' : 'var(--om-text-strong)' }">{{ c.v }}</span>
        <span :style="label">{{ c.l }}</span>
        <span v-if="c.result" data-test="eg-stat-result" :style="{ fontSize: '.6rem', color: c.warn ? 'var(--om-warning)' : 'var(--om-text-muted)' }">{{ c.result }}</span>
      </div>
    </div>
  </div>
  <div data-test="eg-lower-bound" style="padding:0 20px 8px;font-size:.7rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex-shrink:0;border-bottom:1px solid var(--om-border)">
    <span class="mdi mdi-information-outline"></span> {{ LOWER_BOUND_NOTE }}
    <a data-test="eg-why" href="#" @click.prevent="openHelp" style="color:var(--om-teal);text-decoration:none;margin-left:4px">Why?</a>
  </div>

  <div v-if="!loaded" data-test="eg-loading" style="flex:1;padding:16px 20px;display:flex;align-items:center;gap:8px;font-size:.75rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--om-teal)"></span>Loading external service calls…</div>

  <div v-else-if="unavailable" data-test="eg-unavailable" style="flex:1;display:flex;align-items:center;justify-content:center;padding:40px">
    <div style="max-width:460px;display:flex;flex-direction:column;align-items:center;gap:14px;text-align:center">
      <div style="width:52px;height:52px;border-radius:999px;background:var(--om-inset);display:flex;align-items:center;justify-content:center"><span class="mdi mdi-earth-arrow-right" style="font-size:1.6rem;color:var(--om-text-muted)"></span></div>
      <div style="font-size:.82rem;color:var(--om-text-muted);line-height:1.55">Open and analyse a repository to see the external services its code calls.</div>
      <button @click="analyse" style="border:1px solid var(--om-border);background:var(--om-card);color:var(--om-text-strong);font-family:inherit;font-size:.8rem;padding:6px 14px;border-radius:6px;cursor:pointer">{{ repo.repo ? 'Re-analyse' : 'Open Repository' }}</button>
    </div>
  </div>

  <template v-else>
    <div data-test="eg-tabs" role="tablist" style="display:flex;gap:4px;padding:6px 20px 0;border-bottom:1px solid var(--om-border);flex-shrink:0">
      <button v-for="t in EGRESS_TABS" :key="t.k" data-test="eg-tab" :data-tab="t.k" role="tab" :aria-selected="String(tab === t.k)" @click="setTab(t.k)"
        :style="{ fontFamily: 'inherit', fontSize: '.76rem', padding: '6px 12px', border: 'none', background: 'transparent', cursor: 'pointer', color: tab === t.k ? 'var(--om-text-strong)' : 'var(--om-text-muted)', borderBottom: '2px solid ' + (tab === t.k ? 'var(--om-mint)' : 'transparent') }">{{ t.l }}</button>
    </div>

    <!-- Destinations -->
    <template v-if="tab === 'destinations'">
      <div data-test="eg-filters" style="display:flex;align-items:center;gap:8px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-wrap:wrap;flex-shrink:0">
        <select v-for="f in options" :key="f.k" data-test="eg-filter" :data-filter="f.k" class="om-input" :value="f.value" :title="'Filter by ' + f.l.toLowerCase()" @change="setFilter(f.k, $event.target.value)" style="width:auto;padding:4px 8px;font-size:.74rem">
          <option value="">{{ f.all }}</option>
          <option v-for="o in f.options" :key="o.value" :value="o.value">{{ o.label }}</option>
        </select>
        <span data-test="eg-shown" style="margin-left:auto;font-size:.68rem;color:var(--om-text-muted)">{{ shown.length }} shown · flagged first · click a row for details</span>
      </div>

      <div style="flex:1;min-height:0;display:flex">
        <div style="flex:1;min-width:0;overflow:auto">
          <div data-test="eg-table" style="min-width:900px">
            <div :style="{ position: 'sticky', top: 0, zIndex: 2, display: 'grid', gridTemplateColumns: GRID, gap: '12px', padding: '8px 20px', background: 'var(--om-surface)', borderBottom: '1px solid var(--om-border)' }">
              <span v-for="c in EGRESS_COLUMNS" :key="c.k" data-test="eg-col" :data-col="c.k" :style="label">{{ c.l }}</span>
            </div>
            <div v-for="sec in sections" :key="sec.k" data-test="eg-section" :data-section="sec.k">
              <div v-if="sec.collapsible" data-test="eg-expected-toggle" role="button" tabindex="0" :aria-expanded="String(expOpen)" @click="expOpen = !expOpen" @keydown.enter="expOpen = !expOpen"
                style="display:flex;align-items:center;gap:6px;padding:8px 20px;border-bottom:1px solid var(--om-border);cursor:pointer;font-size:.72rem;color:var(--om-text-muted)">
                <span :class="'mdi ' + (expOpen ? 'mdi-chevron-down' : 'mdi-chevron-right')"></span>Expected ({{ sec.rows.length }})
              </div>
              <div v-else :style="{ ...label, padding: '8px 20px 4px' }">{{ SECTION_LABEL[sec.k] }} ({{ sec.rows.length }})</div>
              <template v-if="!sec.collapsible || expOpen">
                <div v-for="r in sec.rows" :key="r.key" data-test="eg-row" :data-key="r.key" :data-muted="String(r.muted)" role="button" tabindex="0" :aria-selected="String(S.egSel === r.key)" @click="pick(r)" @keydown.enter="pick(r)" v-hover="'background:var(--om-surface)'"
                  :style="{ display: 'grid', gridTemplateColumns: GRID, gap: '12px', padding: '8px 20px', borderBottom: '1px solid var(--om-border)', alignItems: 'center', fontSize: '.76rem', cursor: 'pointer', color: r.muted ? 'var(--om-text-muted)' : 'var(--om-text-value)', background: S.egSel === r.key ? 'var(--om-surface)' : 'transparent' }">
                  <div style="display:flex;flex-direction:column;min-width:0">
                    <span style="display:flex;align-items:center;gap:6px;min-width:0">
                      <span v-if="r.name.kind === 'dynamic'" data-test="eg-name" style="font-style:italic">dynamic</span>
                      <span v-else-if="r.name.kind === 'env'" data-test="eg-name">from <code style="font-family:var(--font-mono);font-size:.72rem">{{ r.name.text }}</code></span>
                      <span v-else data-test="eg-name" :title="r.name.text" :style="{ fontFamily: 'var(--font-mono)', fontSize: '.74rem', color: r.muted ? 'var(--om-text-muted)' : 'var(--om-text-strong)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }">{{ r.name.text }}</span>
                      <OmBadge v-if="r.local" data-test="eg-local" kind="flag" tone="neutral">local</OmBadge>
                    </span>
                    <span v-if="r.resolved" data-test="eg-ai-resolved" :title="'Resolved by a verified phone-home audit claim at ' + r.resolved.cite" style="display:flex;align-items:center;gap:4px;font-size:.66rem;color:var(--om-text-value)"><span style="font-family:var(--font-mono)">→ {{ r.resolved.host }}</span><span class="mdi mdi-check-decagram" style="color:var(--om-mint)"></span>{{ r.resolved.label }}</span>
                    <span v-if="r.service" data-test="eg-service" style="font-size:.66rem;color:var(--om-text-muted)">{{ r.service }}</span>
                    <span v-if="r.note" data-test="eg-note" style="font-size:.62rem;color:var(--om-text-muted)">{{ r.note }}</span>
                  </div>
                  <span style="display:flex;gap:4px;flex-wrap:wrap">
                    <span v-for="c in r.capabilities" :key="c" data-test="eg-cap" :style="chip">{{ capabilityLabel(c) }}</span>
                  </span>
                  <span data-test="eg-sites" style="font-family:var(--font-mono);font-size:.72rem">{{ r.sites }}</span>
                  <span style="display:flex;gap:4px;flex-wrap:wrap">
                    <OmBadge v-for="w in r.when" :key="w.k" data-test="eg-when" :data-k="w.k" kind="flag" :tone="w.tone">{{ w.label }}</OmBadge>
                  </span>
                  <span data-test="eg-conf" style="font-size:.72rem">{{ r.confidence }}</span>
                  <span style="display:flex;align-items:center;gap:4px;flex-wrap:wrap">
                    <span v-if="r.flagged" data-test="eg-flag-icon" class="mdi mdi-alert-outline" style="color:var(--om-warning);font-size:.9rem" title="Possible phoning home"></span>
                    <span v-for="x in r.reasons" :key="x" data-test="eg-reason" :style="reasonChip">{{ x }}</span>
                    <button v-if="r.expected" data-test="eg-unmark" type="button" class="om-ghost-icon" :disabled="expected.saving" title="Unmark as expected: flag this destination again if it phones home" @click.stop="unmarkRow(r)" @keydown.enter.stop style="font-size:.66rem;color:var(--om-text-muted);padding:0 4px"><span class="mdi mdi-close-circle-outline"></span> Unmark</button>
                  </span>
                </div>
              </template>
            </div>
            <div v-if="!shown.length" data-test="eg-nomatch" style="padding:40px;text-align:center;font-size:.8rem;color:var(--om-text-muted)">{{ allRows.length ? 'No destinations match these filters.' : 'No external service calls were found. This is a lower bound, not proof that the code makes none.' }}</div>
          </div>
        </div>

        <aside v-if="D" data-test="eg-detail" style="width:440px;flex-shrink:0;border-left:1px solid var(--om-border);overflow:auto;padding:16px 18px;display:flex;flex-direction:column;gap:14px;background:var(--om-card)">
          <div style="display:flex;align-items:flex-start;gap:8px">
            <div style="display:flex;flex-direction:column;gap:2px;min-width:0;margin-right:auto">
              <div style="font-size:.95rem;font-weight:600;color:var(--om-text-strong);display:flex;align-items:center;gap:6px;min-width:0">
                <span v-if="D.flagged" class="mdi mdi-alert-outline" style="color:var(--om-warning)"></span>
                <span v-if="D.name.kind === 'dynamic'" style="font-style:italic">dynamic</span>
                <span v-else-if="D.name.kind === 'env'">from <code style="font-family:var(--font-mono)">{{ D.name.text }}</code></span>
                <span v-else style="font-family:var(--font-mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ D.name.text }}</span>
                <OmBadge v-if="D.local" kind="flag" tone="neutral">local</OmBadge>
              </div>
              <div style="font-size:.68rem;color:var(--om-text-muted)">{{ [D.service, D.capabilities.map(capabilityLabel).join(', '), D.confidence].filter(Boolean).join(' · ') }}</div>
            </div>
            <button title="Close" @click="closeDetail" style="border:none;background:transparent;color:var(--om-text-muted);cursor:pointer;font-size:1rem"><span class="mdi mdi-close"></span></button>
          </div>

          <div v-if="D.reasons.length" data-part="flags" style="display:flex;flex-direction:column;gap:6px">
            <div :style="label">Why it is flagged</div>
            <div style="display:flex;gap:4px;flex-wrap:wrap">
              <span v-for="x in D.reasons" :key="x" data-test="eg-detail-reason" :style="reasonChip">{{ x }}</span>
            </div>
          </div>

          <div data-part="actions" style="display:flex;gap:8px">
            <button v-if="D.expected" data-test="eg-unmark" class="om-btn om-btn--secondary" :disabled="expected.saving" title="Remove this destination from the expected services; its flags come back" @click="unmark(detail)" style="font-size:.72rem;padding:4px 10px"><span class="mdi mdi-close-circle-outline"></span>Unmark as expected</button>
            <button v-else data-test="eg-mark-expected" class="om-btn om-btn--secondary" :disabled="!markEntry || expected.saving"
              :title="markTitle"
              @click="markExpected" :style="{ fontSize: '.72rem', padding: '4px 10px', opacity: markEntry ? 1 : 0.6, cursor: markEntry ? 'pointer' : 'default' }"><span class="mdi mdi-check-circle-outline"></span>Mark as expected</button>
            <button data-test="eg-explain" class="om-btn om-btn--secondary" :disabled="X.loading" :aria-busy="String(X.loading)" title="AI explains which service this is, why the code calls it, what it sends and what triggers it" @click="X.done ? reExplain() : explain()" style="font-size:.72rem;padding:4px 10px"><span :class="'mdi ' + (X.loading ? 'mdi-loading mdi-spin' : 'mdi-creation-outline')"></span>{{ X.done ? 'Regenerate' : 'Explain' }}</button>
          </div>

          <div v-if="!X.idle" data-part="explain" data-test="eg-explain-block" style="display:flex;flex-direction:column;gap:8px;border:1px solid var(--om-border);border-radius:6px;padding:10px 12px;background:var(--om-inset)">
            <div :style="label"><span class="mdi mdi-creation-outline"></span> AI explanation</div>
            <div v-if="X.loading" data-test="eg-explain-loading" role="status" style="display:flex;align-items:center;gap:8px;font-size:.74rem;color:var(--om-text-muted)"><span class="mdi mdi-loading mdi-spin" style="color:var(--om-teal)"></span>Explaining this destination…</div>
            <div v-if="X.error" data-test="eg-explain-error" role="alert" style="font-size:.74rem;color:var(--om-warning)"><span class="mdi mdi-alert-circle-outline"></span> {{ X.error }}</div>
            <template v-if="X.done">
              <div v-for="sec in X.sections" :key="sec.key" data-test="eg-explain-section" :data-k="sec.key" style="display:flex;flex-direction:column;gap:2px">
                <div style="font-size:.72rem;font-weight:600;color:var(--om-text-strong)">{{ sec.heading }}</div>
                <div :style="{ fontSize: '.74rem', lineHeight: 1.5, whiteSpace: 'pre-wrap', color: sec.text ? 'var(--om-text-value)' : 'var(--om-text-muted)' }">{{ sec.text ?? 'Not given in the answer.' }}</div>
              </div>
              <div v-if="X.fallback" data-test="eg-explain-fallback" style="font-size:.74rem;line-height:1.5;white-space:pre-wrap;color:var(--om-text-value)">{{ X.fallback }}</div>
              <div data-test="eg-explain-meta" style="font-family:var(--font-mono);font-size:.62rem;color:var(--om-text-muted)">{{ X.meta.line }}</div>
            </template>
          </div>

          <div v-if="markError" data-test="eg-mark-error" style="font-size:.68rem;color:var(--om-danger)">{{ markError }}</div>

          <div data-part="evidence" style="display:flex;flex-direction:column;gap:6px">
            <div :style="label">Evidence</div>
            <div v-if="D.resolved" data-test="eg-detail-ai-resolved" style="font-size:.76rem;color:var(--om-text-strong);display:flex;align-items:center;gap:6px;flex-wrap:wrap">
              <span class="mdi mdi-check-decagram" style="color:var(--om-mint)"></span>{{ D.resolved.label }}: <code style="font-family:var(--font-mono)">{{ D.resolved.host }}</code>
              <span style="font-size:.68rem;color:var(--om-text-muted)">(verified: the literal is at</span>
              <a href="#" @click.prevent="openCite(D.resolved.cite)" style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-teal);text-decoration:none">{{ D.resolved.cite }}</a><span style="font-size:.68rem;color:var(--om-text-muted)">)</span>
            </div>
            <ul style="margin:0;padding-left:18px;display:flex;flex-direction:column;gap:4px">
              <li v-for="(e, i) in D.evidence" :key="i" data-test="eg-evidence" style="font-size:.76rem;color:var(--om-text-strong)">{{ e.text }}<template v-if="e.code"> <code style="font-family:var(--font-mono)">{{ e.code }}</code></template></li>
            </ul>
            <div v-if="D.note" style="font-size:.72rem;color:var(--om-text-muted)">{{ D.note }}</div>
          </div>

          <div data-part="entry-points" style="display:flex;flex-direction:column;gap:6px">
            <div :style="label">Reached from</div>
            <div v-if="!D.entryPoints.length" style="font-size:.72rem;color:var(--om-text-muted)">No entry point was found that reaches these calls.</div>
            <span v-for="p in D.entryPoints" :key="p.entryId" data-test="eg-entry" style="font-family:var(--font-mono);font-size:.68rem;color:var(--om-text-value)">{{ p.label }} · {{ p.kind }} · {{ p.path }}{{ p.line ? ':' + p.line : '' }}</span>
          </div>

          <div v-if="D.identity.length" data-part="identity" style="display:flex;flex-direction:column;gap:6px">
            <div :style="label">Identity reads</div>
            <span v-for="x in D.identity" :key="x" data-test="eg-identity" style="font-family:var(--font-mono);font-size:.72rem;color:var(--om-text-value)">{{ x }}</span>
          </div>

          <div data-part="sites" style="display:flex;flex-direction:column;gap:8px">
            <div :style="label">Call sites ({{ D.sites.length }})</div>
            <div v-for="x in D.sites" :key="x.key" data-test="eg-site" style="display:flex;flex-direction:column;gap:4px">
              <div style="display:flex;align-items:center;gap:6px;min-width:0">
                <span style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-teal);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="x.loc">{{ x.loc }}</span>
                <span v-if="x.api" style="font-family:var(--font-mono);font-size:.66rem;color:var(--om-text-muted)">{{ x.api }}</span>
                <OmBadge kind="flag" :tone="x.when.tone">{{ x.when.label }}</OmBadge>
                <button data-test="eg-site-open" class="om-btn om-btn--secondary" :title="'Open ' + x.loc + ' in Files'" @click="openInFiles(x)" style="margin-left:auto;font-size:.66rem;padding:2px 8px"><span class="mdi mdi-file-code-outline"></span>Open in Files</button>
              </div>
              <div v-if="x.code.length" style="border:1px solid var(--om-border);border-radius:6px;background:var(--om-inset);overflow:auto;font-family:var(--font-mono);font-size:.68rem;line-height:1.55">
                <div v-for="l in x.code" :key="l.n" data-test="eg-code-line" :data-n="l.n" :data-hit="String(l.hit)" :style="{ display: 'flex', gap: '10px', padding: '0 8px', whiteSpace: 'pre', background: l.hit ? 'var(--om-mint-tint-strong)' : 'transparent', borderLeft: '2px solid ' + (l.hit ? 'var(--om-mint)' : 'transparent') }"><span style="width:34px;flex-shrink:0;text-align:right;color:var(--om-text-placeholder)">{{ l.n }}</span><span style="color:var(--om-text-value)">{{ l.text }}</span></div>
              </div>
            </div>
            <div v-if="!D.sites.length" style="font-size:.72rem;color:var(--om-text-muted)">No call site was found.</div>
          </div>
        </aside>
      </div>
    </template>

    <!-- Packages -->
    <div v-else-if="tab === 'packages'" data-test="eg-packages" style="flex:1;min-height:0;overflow:auto">
      <div style="min-width:860px">
        <div :style="{ position: 'sticky', top: 0, display: 'grid', gridTemplateColumns: PKG_GRID, gap: '12px', padding: '8px 20px', background: 'var(--om-surface)', borderBottom: '1px solid var(--om-border)' }">
          <span :style="label">Package</span><span :style="label">Version</span><span :style="label">Dependency</span><span :style="label">Service</span><span :style="label">Capabilities</span><span :style="label">Sites</span><span :style="label">State</span>
        </div>
        <div v-for="p in pkgRows" :key="p.key" data-test="eg-pkg-row" :data-pkg="p.name" :style="{ display: 'grid', gridTemplateColumns: PKG_GRID, gap: '12px', padding: '8px 20px', borderBottom: '1px solid var(--om-border)', alignItems: 'center', fontSize: '.76rem', color: 'var(--om-text-value)' }">
          <span style="font-family:var(--font-mono);font-size:.74rem;color:var(--om-text-strong);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="p.ecosystem + ' · ' + p.name">{{ p.name }}</span>
          <span style="font-family:var(--font-mono);font-size:.7rem">{{ p.version }}</span>
          <span style="font-size:.72rem">{{ p.direct }}</span>
          <span style="font-size:.72rem">{{ p.service || '—' }}<span v-if="p.initPhonesHome" title="Sends data as soon as it is initialised" style="color:var(--om-warning)"> · sends on init</span></span>
          <span style="display:flex;gap:4px;flex-wrap:wrap"><span v-for="c in p.capabilities" :key="c" :style="chip">{{ capabilityLabel(c) }}</span></span>
          <span style="font-family:var(--font-mono);font-size:.72rem">{{ p.sites }}</span>
          <span><OmBadge data-test="eg-pkg-state" kind="flag" :tone="p.tone">{{ p.stateLabel }}</OmBadge></span>
        </div>
        <div v-if="!pkgRows.length" style="padding:40px;text-align:center;font-size:.8rem;color:var(--om-text-muted)">No network-capable packages were found in the lockfiles.</div>
      </div>
    </div>

    <!-- Declared -->
    <div v-else-if="tab === 'declared'" data-test="eg-declared" style="flex:1;min-height:0;overflow:auto;padding:12px 20px;display:flex;flex-direction:column;gap:16px">
      <div style="font-size:.72rem;color:var(--om-text-muted)">Services the repository declares. They are shown for understanding and are never flagged.</div>
      <div v-for="g in declGroups" :key="g.k" data-test="eg-declared-group" :data-source="g.k" style="display:flex;flex-direction:column;gap:4px">
        <div :style="label">{{ g.l }} ({{ g.rows.length }})</div>
        <div v-for="d in g.rows" :key="d.key" style="display:flex;align-items:center;gap:10px;padding:6px 0;border-bottom:1px solid var(--om-border);font-size:.76rem">
          <span style="font-family:var(--font-mono);color:var(--om-text-strong)">{{ d.name }}</span>
          <span v-if="d.detail" style="font-size:.7rem;color:var(--om-text-muted)">{{ d.detail }}</span>
          <span v-if="d.loc" style="margin-left:auto;font-family:var(--font-mono);font-size:.68rem;color:var(--om-teal);cursor:pointer" :title="'Open ' + d.loc + ' in Files'" @click="openInFiles(d)">{{ d.loc }}</span>
        </div>
      </div>
      <div v-if="!declGroups.length" style="padding:28px;text-align:center;font-size:.8rem;color:var(--om-text-muted)">No declared services, CSP entries or endpoint-like environment variables were found.</div>
    </div>

    <!-- Audit (EGRS-008) -->
    <EgressAuditTab v-else @changed="auditChanged" />
  </template>
</template>
