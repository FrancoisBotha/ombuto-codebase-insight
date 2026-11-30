<script setup>
// Size & Inventory screen (prototype lines 708–792; logic in more(), "out.inv").
// File-level data comes from the inventory:summary IPC query over
// raw_tree_entry/raw_blob (FR-007). The parser-derived cards (comment/blank
// lines, Functions/Classes/Methods/Types, Largest Functions, Language Units)
// come from inventory:symbols over raw_symbol/raw_function/metric_file
// (FR-015). Language units the schema can't count show "—" with a
// "Not measured" tooltip.
// The header subline says "Excluding N path(s) · M files" when the analysed
// run applied exclusions (epic 15 FR-097), linking to Repository Settings (§14).
import { computed, onMounted, ref } from 'vue';
import { useInsightStore } from '../stores/insightStore.js';
import { fetchInventory, fetchInventorySymbols, getExclusions } from '@/data/insightData.js';
import { languageLabel, languageColor } from '../lib/codeLanguage.js';
import MetricTip from '../components/ds/MetricTip.vue';

const NOT_MEASURED = 'Not measured';
const LARGEST_LIMIT = 6;

const store = useInsightStore();
const S = store.state;
const data = ref(null);
const sym = ref(null);
/** getExclusions() answer: `applied` / `excludedFiles` describe the analysed run. */
const excl = ref(null);

onMounted(async () => {
  const [inventory, symbols, exclusions] = await Promise.all([
    fetchInventory({ largestLimit: LARGEST_LIMIT }),
    fetchInventorySymbols({ largestLimit: LARGEST_LIMIT }),
    getExclusions(),
  ]);
  data.value = inventory;
  sym.value = symbols;
  excl.value = exclusions;
});

const n = (v) => (typeof v === 'number' ? v.toLocaleString() : '—');
const pct = (x) => Math.max(0, Math.min(100, x * 100)) + '%';

// Per-language unit labels. Each unit is a function of the tab's merged
// raw_symbol facts ({ kinds, exports, files }), or null when it needs data the
// schema doesn't carry (async flags, components, hooks, indexes, migrations,
// decorators, annotations, Go packages, goroutines, crates, impl/unsafe blocks,
// C++ templates).
const kind = (...ks) => (u) => ks.reduce((t, k) => t + (u.kinds[k] ?? 0), 0);
const UNIT_LANGS = [
  { k: 'typescript', l: 'TypeScript', ids: ['typescript', 'tsx', 'javascript'], u: [
    ['Exports', (u) => u.exports], ['Interfaces', kind('interface')], ['Type aliases', kind('type')], ['Enums', kind('enum')],
    ['Classes', kind('class')], ['Async functions', null], ['React / Vue components', null], ['Hooks / composables', null],
  ] },
  { k: 'sql', l: 'SQL', ids: ['sql'], u: [
    ['Tables', kind('table')], ['Views', kind('view')], ['Indexes', null], ['Migrations', null], ['Stored functions', kind('function')],
  ] },
  { k: 'python', l: 'Python', ids: ['python'], u: [
    ['Modules', (u) => u.files], ['Classes', kind('class')], ['Functions', kind('function')], ['Decorators', null], ['Async functions', null],
  ] },
  { k: 'java', l: 'Java / C#', ids: ['java', 'c_sharp'], u: [
    ['Packages / namespaces', kind('module')], ['Classes', kind('class', 'struct')], ['Interfaces', kind('interface')], ['Annotations', null],
  ] },
  { k: 'go', l: 'Go', ids: ['go'], u: [
    ['Packages', null], ['Structs', kind('struct')], ['Interfaces', kind('interface')], ['Goroutine launches', null],
  ] },
  { k: 'rust', l: 'Rust', ids: ['rust'], u: [
    ['Crates', null], ['Modules', kind('module')], ['Traits', kind('interface')], ['Impl blocks', null], ['Unsafe blocks', null],
  ] },
  // Ruby (epic 30): instance and singleton methods are `method`; a reopened
  // class counts once per file it is declared in.
  { k: 'ruby', l: 'Ruby', ids: ['ruby'], u: [
    ['Modules', kind('module')], ['Classes', kind('class')], ['Methods', kind('method')], ['Attributes', kind('field')], ['Mixins', null],
  ] },
  // C and C++ (epic 53, CCPP-010): function definitions only (prototypes are
  // not symbols); function-like macros are `macro`, never functions. A C++
  // namespace opened in several files counts once per qualified name, and
  // out-of-line `Client::send` definitions are methods (symbolQueries.js).
  { k: 'c', l: 'C', ids: ['c'], u: [
    ['Functions', kind('function')], ['Structs', kind('struct')], ['Unions', kind('union')], ['Enums', kind('enum')],
    ['Typedefs', kind('typedef')], ['Macros', kind('macro')],
  ] },
  { k: 'cpp', l: 'C++', ids: ['cpp'], u: [
    ['Namespaces', kind('namespace')], ['Classes / structs', kind('class', 'struct')], ['Methods', kind('method')], ['Functions', kind('function')],
    ['Type aliases', kind('typedef')], ['Templates', null],
  ] },
];

const header = computed(() => {
  const t = data.value?.totals;
  if (!t) return 'No analysed repository open';
  const extra = [t.binaryFiles ? n(t.binaryFiles) + ' binary' : '', t.generatedFiles ? n(t.generatedFiles) + ' generated' : ''].filter(Boolean);
  return n(t.files) + ' files · ' + n(t.lines) + ' lines' + (extra.length ? ' · ' + extra.join(', ') : '') + ' · language by extension';
});

/** "Excluding 1 path · 412 files", or null when the analysed run applied none. */
const exclusionNote = computed(() => {
  const applied = excl.value?.applied;
  if (!Array.isArray(applied) || applied.length === 0) return null;
  const paths = applied.length + (applied.length === 1 ? ' path' : ' paths');
  const files = excl.value.excludedFiles;
  return 'Excluding ' + paths + (Number.isInteger(files) ? ' · ' + n(files) + (files === 1 ? ' file' : ' files') : '');
});
// The exclusions are per repo: the note opens Repository Settings (epic 15 §14).
const openRepoSettings = () => store.openRepoSettings();

const counts = computed(() => {
  const t = data.value?.totals;
  const l = sym.value?.lines;
  const y = sym.value?.symbols;
  return [
    ['Files', t ? n(t.files) : '—', 'file_count', t?.files], ['Lines', t ? n(t.lines) : '—', 'total_lines', t?.lines],
    ['Comment lines', n(l?.comment), 'comment_lines', l?.comment], ['Blank lines', n(l?.blank), 'blank_lines', l?.blank],
    ['Functions', n(y?.functions), 'symbol_counts', y?.functions], ['Classes', n(y?.classes), 'symbol_counts', y?.classes],
    ['Methods', n(y?.methods), 'symbol_counts', y?.methods], ['Types', n(y?.types), 'symbol_counts', y?.types],
  ].map(([k, v, metric, value]) => ({ k, v, metric, value: typeof value === 'number' ? value : null }));
});

const langs = computed(() => {
  const rows = data.value?.languages || [];
  const split = new Map((sym.value?.linesByLanguage || []).map((r) => [r.language, r]));
  const mx = rows.reduce((m, r) => Math.max(m, r.lines), 0);
  const w = (v) => (mx > 0 ? pct(v / mx) : '0%');
  return rows.map((r, i) => {
    const sp = split.get(r.language);
    const bars = sp ? { cw: w(sp.code), mw: w(sp.comment), bw: w(sp.blank) } : { cw: w(r.lines), mw: '0%', bw: '0%' };
    const cpct = sp && sp.total > 0 ? Math.round((sp.comment / sp.total) * 100) + '%' : '—';
    return { id: r.language ?? 'other', l: languageLabel(r.language), f: n(r.files), c: n(r.lines), col: languageColor(r.language, i), ...bars, cpct };
  });
});

const detected = computed(() => new Set((data.value?.languages || []).map((r) => r.language)));

const inv = computed(() => {
  const det = (x) => x.ids.some((id) => detected.value.has(id));
  const ul = S.unitLang || (UNIT_LANGS.find(det) || UNIT_LANGS[0]).k;
  const U = UNIT_LANGS.find((x) => x.k === ul) || UNIT_LANGS[0];
  const found = det(U);
  // Merge raw_symbol facts across the tab's language ids (TS + TSX + JS, Java + C#).
  const merged = { exports: 0, kinds: {}, files: 0 };
  for (const r of sym.value?.languageUnits || []) {
    if (!U.ids.includes(r.language)) continue;
    merged.exports += r.exports;
    for (const [k, v] of Object.entries(r.kinds)) merged.kinds[k] = (merged.kinds[k] ?? 0) + v;
  }
  for (const r of data.value?.languages || []) if (U.ids.includes(r.language)) merged.files += r.files;
  const have = found && !!sym.value;
  return {
    ltabs: UNIT_LANGS.map((x) => ({
      k: x.k, l: x.l,
      fg: x.k === U.k ? 'var(--om-mint)' : det(x) ? 'var(--om-text-label)' : 'var(--om-text-placeholder)',
      bd: x.k === U.k ? 'var(--om-mint)' : 'transparent',
      dot: det(x) ? 'var(--om-mint)' : 'transparent',
      pick: () => store.setState({ unitLang: x.k }),
    })),
    units: U.u.map(([k, fn]) => {
      if (!fn) return { k, v: '—', tip: NOT_MEASURED, fg: 'var(--om-text-muted)' };
      if (!have) return { k, v: '—', tip: null, fg: 'var(--om-text-muted)' };
      return { k, v: n(fn(merged)), tip: null, fg: 'var(--om-text-strong)' };
    }),
    note: found ? '' : 'Not detected in this repository',
    ulabel: U.l,
  };
});

const dist = computed(() => {
  const d = data.value?.sizeDistribution;
  const hist = d?.histogram || [];
  const mx = hist.reduce((m, b) => Math.max(m, b.files), 0);
  const c = d?.concentration;
  const topPct = c ? Math.round(c.topShare * 100) : 0;
  return {
    median: d ? n(d.median) : '—', p90: d ? n(d.p90) : '—', max: d ? n(d.max) : '—',
    fhist: hist.map((b) => ({ l: b.label, n: b.files, h: mx > 0 ? pct(b.files / mx) : '0%', bg: b.min >= 400 ? 'var(--om-warning)' : 'var(--om-blue)' })),
    topW: pct(c?.topShare || 0), topPct: topPct + '%', topFiles: c ? n(c.topFiles) : '—', half: c ? n(c.filesForHalf) : '—',
    has: !!d && d.files > 0,
  };
});

const bigFiles = computed(() => {
  const rows = data.value?.largestFiles || [];
  const mx = rows[0]?.lines || 0;
  return rows.map((f) => ({ p: f.path, n: n(f.lines), w: mx > 0 ? pct(f.lines / mx) : '0%', open: () => store.go('file', { fsel: f.path }) }));
});

// FR-015 / FR-017: largest functions by line count; a click opens Files
// scrolled to and highlighting the function's lines.
const bigFns = computed(() => {
  const rows = sym.value?.largestFunctions || [];
  const mx = rows[0]?.lines || 0;
  return rows.map((f) => ({
    id: f.symbolId, name: f.qualifiedName || f.name, n: n(f.lines),
    tip: f.path + ':' + f.startLine + '–' + f.endLine,
    w: mx > 0 ? pct(f.lines / mx) : '0%',
    open: () => store.openFileAt(f.path, f.startLine, f.endLine),
  }));
});

const folders = computed(() => {
  const rows = data.value?.folders || [];
  const mx = rows.reduce((m, r) => Math.max(m, r.lines), 0);
  return rows.map((r) => ({ p: r.folder, f: n(r.files), c: n(r.lines), cw: mx > 0 ? pct(r.lines / mx) : '0%' }));
});
</script>

<template>
  <div style="display:flex;align-items:center;gap:12px;padding:10px 20px;border-bottom:1px solid var(--om-border);flex-shrink:0;flex-wrap:wrap"><div style="display:flex;flex-direction:column;gap:2px;margin-right:auto"><div style="font-size:1.05rem;font-weight:600;color:var(--om-text-strong)">Size &amp; Inventory</div><div style="font-family:var(--font-mono);font-size:.7rem;color:var(--om-text-muted)">{{ header }}<template v-if="exclusionNote"> · <span data-test="inv-exclusions">{{ exclusionNote }} · <a data-test="inv-exclusions-link" href="#" @click.prevent="openRepoSettings" title="Edit the exclusions in Repository Settings" style="font-family:var(--font-sans);color:var(--om-blue);text-decoration:none;cursor:pointer">Repository Settings</a></span></template></div></div></div>
  <div style="flex:1;overflow:auto;padding:16px 20px;display:flex;flex-direction:column;gap:14px">
    <div style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px;display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:14px">
      <div v-for="c in counts" :key="c.k" data-test="inv-count" style="display:flex;flex-direction:column;gap:1px;border-left:1px solid var(--om-border);padding-left:12px;min-width:0"><MetricTip :metric="c.metric" :value="c.value" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ c.k }}</MetricTip><span style="font-family:var(--font-mono);font-size:1rem;color:var(--om-text-strong);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ c.v }}</span></div>
    </div>
    <div style="flex-shrink:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:14px">
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:9px;min-width:0">
        <div style="display:flex;justify-content:space-between;align-items:center"><MetricTip data-test="inv-panel-title" metric="total_lines" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Lines by Language</MetricTip>
          <div data-test="inv-legend" style="display:flex;gap:10px;font-size:.62rem;color:var(--om-text-muted)"><span style="display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:var(--om-blue)"></span><MetricTip metric="lines_of_code">Code</MetricTip></span><span style="display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:var(--om-mint-deep)"></span><MetricTip metric="comment_lines">Comments</MetricTip></span><span style="display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:var(--om-gray-500)"></span><MetricTip metric="blank_lines">Blank</MetricTip></span></div></div>
        <div data-test="inv-lang-head" style="display:grid;grid-template-columns:80px minmax(0,1fr) 54px 60px 46px;gap:10px;font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)"><span>Language</span><span></span><MetricTip metric="file_count" style="text-align:right">Files</MetricTip><MetricTip metric="total_lines" style="text-align:right">Lines</MetricTip><MetricTip metric="comment_share" style="text-align:right">Cmt %</MetricTip></div>
        <div v-for="l in langs" :key="l.id" style="display:grid;grid-template-columns:80px minmax(0,1fr) 54px 60px 46px;gap:10px;align-items:center;font-size:.72rem">
          <span style="display:flex;align-items:center;gap:6px;color:var(--om-text-strong);min-width:0"><span :style="{ width: '6px', height: '6px', borderRadius: '2px', background: l.col, flexShrink: 0 }"></span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ l.l }}</span></span>
          <div style="display:flex;height:8px;border-radius:2px;overflow:hidden;background:var(--om-inset)"><span :style="{ width: l.cw, background: 'var(--om-blue)' }"></span><span :style="{ width: l.mw, background: 'var(--om-mint-deep)' }"></span><span :style="{ width: l.bw, background: 'var(--om-gray-500)' }"></span></div>
          <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ l.f }}</span>
          <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-strong)">{{ l.c }}</span>
          <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ l.cpct }}</span>
        </div>
        <div v-if="langs.length === 0" style="padding:12px 0;font-size:.74rem;color:var(--om-text-muted);text-align:center">No files extracted yet.</div>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;display:flex;flex-direction:column;min-width:0">
        <div style="display:flex;align-items:flex-end;gap:2px;padding:6px 10px 0;border-bottom:1px solid var(--om-border)">
          <button v-for="t in inv.ltabs" :key="t.k" @click="t.pick" :style="{ display: 'flex', alignItems: 'center', gap: '5px', border: 'none', background: 'transparent', fontFamily: 'inherit', fontSize: '.72rem', fontWeight: 500, padding: '7px 8px 6px', cursor: 'pointer', color: t.fg, borderBottom: '2px solid ' + t.bd, marginBottom: '-1px', whiteSpace: 'nowrap' }">{{ t.l }}<span :style="{ width: '5px', height: '5px', borderRadius: '50%', background: t.dot }"></span></button>
        </div>
        <div style="padding:12px 16px;display:flex;flex-direction:column;gap:10px">
          <div style="display:flex;justify-content:space-between;align-items:center"><MetricTip data-test="inv-panel-title" metric="symbol_counts" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Language Units · {{ inv.ulabel }}</MetricTip><span v-if="inv.note" style="font-size:.64rem;color:var(--om-text-muted)">{{ inv.note }}</span></div>
          <div data-test="units" style="display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 12px">
            <div v-for="u in inv.units" :key="u.k" style="display:flex;flex-direction:column;gap:1px;min-width:0"><MetricTip metric="symbol_counts" :value="u.tip ? null : u.v" style="font-size:.6rem;color:var(--om-text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">{{ u.k }}</MetricTip><span :title="u.tip || undefined" :style="{ fontFamily: 'var(--font-mono)', fontSize: '.95rem', color: u.fg, cursor: u.tip ? 'help' : 'default' }">{{ u.v }}</span></div>
          </div>
          <span style="font-size:.62rem;color:var(--om-text-muted)">Counted from symbol kinds in the syntax tree; hover a dash for units that aren't measured. Dots mark languages found in this repo.</span>
        </div>
      </div>
    </div>
    <div style="flex-shrink:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(0,1fr);gap:14px">
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:10px;min-width:0">
        <MetricTip data-test="inv-panel-title" metric="file_size_distribution" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">File Size Distribution</MetricTip>
        <div style="display:flex;gap:16px">
          <div data-test="inv-dist-stat" style="display:flex;flex-direction:column"><MetricTip metric="file_size_distribution" :value="dist.median" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Median</MetricTip><span style="font-family:var(--font-mono);font-size:1.05rem;color:var(--om-text-strong)">{{ dist.median }}</span></div>
          <div data-test="inv-dist-stat" style="display:flex;flex-direction:column"><MetricTip metric="file_size_distribution" :value="dist.p90" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">P90</MetricTip><span style="font-family:var(--font-mono);font-size:1.05rem;color:var(--om-text-strong)">{{ dist.p90 }}</span></div>
          <div data-test="inv-dist-stat" style="display:flex;flex-direction:column"><MetricTip metric="file_size_distribution" :value="dist.max" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Max</MetricTip><span style="font-family:var(--font-mono);font-size:1.05rem;color:var(--om-warning)">{{ dist.max }}</span></div>
          <div data-test="inv-dist-stat" style="display:flex;flex-direction:column;margin-left:auto;text-align:right"><MetricTip metric="function_length" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Fn median / P90</MetricTip><span :title="NOT_MEASURED" style="font-family:var(--font-mono);font-size:1.05rem;color:var(--om-text-muted);cursor:help">—</span></div>
        </div>
        <div style="height:80px;display:flex;align-items:flex-end;gap:5px;border-bottom:1px solid var(--om-border)">
          <div v-for="b in dist.fhist" :key="b.l" style="flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:2px"><span style="font-family:var(--font-mono);font-size:.56rem;color:var(--om-text-value)">{{ b.n }}</span><div :style="{ width: '100%', height: b.h, minHeight: '2px', background: b.bg, borderRadius: '2px 2px 0 0' }"></div></div>
        </div>
        <div style="display:flex;gap:5px"><span v-for="b in dist.fhist" :key="b.l" style="flex:1;text-align:center;font-family:var(--font-mono);font-size:.56rem;color:var(--om-text-muted)">{{ b.l }}</span></div>
        <MetricTip data-test="inv-panel-title" metric="size_concentration" :value="dist.has ? dist.topPct : null" style="font-size:.58rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted);margin-top:4px">Where size concentrates</MetricTip>
        <div style="display:flex;height:14px;border-radius:3px;overflow:hidden;gap:1px"><span title="Largest 10% of files" :style="{ width: dist.topW, background: 'var(--om-danger)' }"></span><span title="Remaining 90%" style="flex:1;background:var(--om-gray-500)"></span></div>
        <span v-if="dist.has" style="font-size:.7rem;color:var(--om-text);line-height:1.45">The largest <b style="font-weight:600">10% of files</b> ({{ dist.topFiles }}) hold <span style="font-family:var(--font-mono);color:var(--om-text-strong)">{{ dist.topPct }}</span> of the lines; the {{ dist.half }} largest alone hold half.</span>
        <span v-else style="font-size:.7rem;color:var(--om-text-muted);line-height:1.45">No source files extracted yet.</span>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:7px;min-width:0">
        <MetricTip data-test="inv-panel-title" metric="total_lines" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Largest Files</MetricTip>
        <div v-for="f in bigFiles" :key="f.p" @click="f.open" :title="f.p" style="display:flex;flex-direction:column;gap:3px;cursor:pointer">
          <div style="display:flex;justify-content:space-between;gap:8px;font-family:var(--font-mono);font-size:.7rem"><span style="color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ f.p }}</span><span style="color:var(--om-text-strong)">{{ f.n }}</span></div>
          <div style="height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: f.w, background: 'var(--om-blue)' }"></div></div>
        </div>
        <div v-if="bigFiles.length === 0" style="padding:12px 0;font-size:.74rem;color:var(--om-text-muted);text-align:center">No source files extracted yet.</div>
      </div>
      <div style="background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;padding:12px 16px 14px;display:flex;flex-direction:column;gap:7px;min-width:0">
        <MetricTip data-test="inv-panel-title" metric="function_length" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Largest Functions · Lines</MetricTip>
        <div v-for="f in bigFns" :key="f.id" @click="f.open" :title="f.tip" style="display:flex;flex-direction:column;gap:3px;cursor:pointer">
          <div style="display:flex;justify-content:space-between;gap:8px;font-family:var(--font-mono);font-size:.7rem"><span style="color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">{{ f.name }}</span><span style="color:var(--om-text-strong)">{{ f.n }}</span></div>
          <div style="height:4px;border-radius:2px;background:var(--om-inset);overflow:hidden"><div :style="{ height: '100%', width: f.w, background: 'var(--om-mint-deep)' }"></div></div>
        </div>
        <div v-if="bigFns.length === 0" style="padding:12px 0;font-size:.74rem;color:var(--om-text-muted);text-align:center">No functions found yet.</div>
      </div>
    </div>
    <div style="flex-shrink:0;background:var(--om-card);border:1px solid var(--om-border);border-radius:8px;overflow:hidden">
      <div style="display:flex;justify-content:space-between;align-items:center;padding:12px 16px 8px"><MetricTip data-test="inv-panel-title" metric="total_lines" style="font-size:.7rem;font-weight:600;text-transform:uppercase;letter-spacing:.5px;color:var(--om-text-muted)">Lines by Folder</MetricTip><span style="font-size:.62rem;color:var(--om-text-muted)">total lines per folder</span></div>
      <div v-for="f in folders" :key="f.p" style="display:grid;grid-template-columns:150px minmax(0,1fr) 54px 70px;gap:12px;align-items:center;padding:5px 16px;border-top:1px solid var(--om-white-04);font-size:.72rem">
        <span style="font-family:var(--font-mono);color:var(--om-text-value);overflow:hidden;text-overflow:ellipsis;white-space:nowrap" :title="f.p">{{ f.p }}</span>
        <div style="display:flex;height:8px;border-radius:2px;overflow:hidden;background:var(--om-inset)"><span :style="{ width: f.cw, background: 'var(--om-blue)' }"></span></div>
        <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-muted)">{{ f.f }} files</span>
        <span style="font-family:var(--font-mono);text-align:right;color:var(--om-text-strong)">{{ f.c }}</span>
      </div>
      <div v-if="folders.length === 0" style="padding:12px 16px;border-top:1px solid var(--om-white-04);font-size:.74rem;color:var(--om-text-muted);text-align:center">No source files extracted yet.</div>
    </div>
  </div>
</template>
