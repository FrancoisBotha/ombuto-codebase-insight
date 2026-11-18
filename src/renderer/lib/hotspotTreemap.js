// Hotspots treemap on real data (epic 3 FR-020). Lays out the files of the
// hotspots:summary query (src/main/queries/historyQueries.js getHotspots):
// area = LOC, colour = the selected metric's value scaled against the largest
// value in the repo, one frame per folder (metric_file.module_path).
//
// The metric ids are the prototype's (S.metric: 'cxc', 'churn', 'cx', 'age',
// 'own', 'bugs') so deep links and the Overview's sample mini treemap keep
// working; `key` is the query's metric (src/shared/history/hotspotMetrics.js).
// Ownership (epic 4 FR-026) ranks by ownershipScore (top owner share / bus
// factor, 0..1, higher = more siloed); its label shows the top owner's share
// and the bus factor.
import { hierarchy, treemap as d3treemap, treemapSquarify } from 'd3-hierarchy';
import { HEAT, AGE, ramp, lum } from './color.js';

const num = (v) => Number(v).toLocaleString();

/** Days → a short age label ('12 d', '7 mo', '2.2 y'); null stays null. */
export function formatCodeAge(days) {
  if (days === null || days === undefined || !Number.isFinite(Number(days))) return null;
  const d = Number(days);
  if (d < 60) return `${Math.round(d)} d`;
  if (d < 730) return `${Math.round(d / 30.44)} mo`;
  return `${(d / 365.25).toFixed(1)} y`;
}

/** Ownership tile / ranked-list label: "93% top · bf 1" (score as % when the file's share is missing). */
function formatOwnership(v, f) {
  const share = f?.topOwnerShare;
  if (share === null || share === undefined || !Number.isFinite(share)) return `${Math.round(v * 100)}%`;
  const bf = f?.busFactor;
  return `${Math.round(share * 100)}% top` + (bf === null || bf === undefined ? '' : ` · bf ${bf}`);
}

/** Metric switcher entries, in the prototype's order. */
export const HOTSPOT_VIEW_METRICS = Object.freeze([
  { id: 'cxc', key: 'churn_x_complexity', label: 'Churn × Complexity', lo: 'low', hi: 'high risk', sqrt: true, fmt: (v) => num(v) },
  { id: 'churn', key: 'churn', label: 'Churn', lo: 'stable', hi: 'frequent', fmt: (v) => `${num(v)} commits` },
  { id: 'cx', key: 'complexity', label: 'Complexity', lo: 'simple', hi: 'complex', fmt: (v) => `cc ${num(v)}` },
  { id: 'age', key: 'code_age', label: 'Code Age', lo: 'new', hi: 'old', age: true, fmt: (v) => formatCodeAge(v) },
  { id: 'own', key: 'ownership', label: 'Ownership', lo: 'shared', hi: 'siloed', fmt: (v, f) => formatOwnership(v, f) },
  { id: 'bugs', key: 'bug_fixes', label: 'Bug Fixes', lo: 'few', hi: 'bug-prone', fmt: (v) => `${num(v)} fixes` },
]);

/** The enabled metric for a state id; unknown or disabled ids → Churn × Complexity. */
export function resolveHotspotMetric(id) {
  const m = HOTSPOT_VIEW_METRICS.find((x) => x.id === id);
  return m && !m.disabled ? m : HOTSPOT_VIEW_METRICS[0];
}

/** A file's value for `metric`, formatted; '—' when unknown (no history). */
export function formatMetricValue(metric, file) {
  const v = file?.metrics?.[metric.key];
  return v === null || v === undefined ? '—' : metric.fmt(v, file);
}

// Tile colour for files with no value (history unavailable).
const NO_VALUE = { dark: '#22262c', light: '#eef1f4' };

/** Default cap on tiles, largest LOC first, to keep the DOM small on big repos. */
export const TREEMAP_MAX_FILES = 600;

/**
 * @param {object} o
 * @param {Array<object>} o.files  hotspots:summary files
 * @param {object} o.metric  a HOTSPOT_VIEW_METRICS entry
 * @param {string|null} o.sel  selected path
 * @param {'dark'|'light'} o.theme
 * @param {number} o.W  layout width (units; output is in %)
 * @param {number} o.H  layout height
 * @param {(path: string) => void} o.onPick
 * @param {number} [o.maxFiles]
 */
export function buildHotspotTreemap({ files, metric, sel, theme, W, H, onPick, maxFiles = TREEMAP_MAX_FILES }) {
  const st = (metric.age ? AGE : HEAT)[theme] || HEAT.dark;
  const sized = files.filter((f) => f.loc > 0);
  const shown = [...sized].sort((a, b) => b.loc - a.loc).slice(0, maxFiles);
  const values = shown.map((f) => f.metrics?.[metric.key]).filter((v) => typeof v === 'number');
  const max = Math.max(0, ...values);
  const scale = (v) => {
    if (typeof v !== 'number' || max <= 0) return 0;
    return metric.sqrt ? Math.sqrt(v / max) : v / max;
  };

  const byDir = new Map();
  for (const f of shown) {
    const d = f.modulePath || '.';
    if (!byDir.has(d)) byDir.set(d, []);
    byDir.get(d).push(f);
  }
  const top = 18;
  const root = hierarchy({ children: [...byDir].map(([d, fs]) => ({ d, children: fs.map((f) => ({ f })) })) })
    .sum((n) => (n.f ? n.f.loc : 0))
    .sort((a, b) => b.value - a.value);

  d3treemap()
    .tile(treemapSquarify.ratio(1))
    .size([W, H])
    .paddingTop((n) => (n.depth === 1 ? top : 0))
    .paddingRight((n) => (n.depth === 1 ? 2 : 0))
    .paddingBottom((n) => (n.depth === 1 ? 2 : 0))
    .paddingLeft((n) => (n.depth === 1 ? 2 : 0))(root);

  const pct = (v, T) => ((v / T) * 100).toFixed(3) + '%';
  const cells = [];
  const dirs = [];
  for (const D of root.children || []) {
    dirs.push({ label: D.data.d, l: pct(D.x0, W), t: pct(D.y0, H), w: pct(D.x1 - D.x0, W), h: pct(D.y1 - D.y0, H) });
    for (const c of D.children || []) {
      const f = c.data.f;
      const w = c.x1 - c.x0;
      const h = c.y1 - c.y0;
      const v = f.metrics?.[metric.key];
      const bg = typeof v === 'number' ? ramp(st, scale(v)) : NO_VALUE[theme] || NO_VALUE.dark;
      const isSel = f.path === sel;
      const name = f.path.split('/').pop();
      const val = formatMetricValue(metric, f);
      cells.push({
        key: f.path,
        l: pct(c.x0, W), t: pct(c.y0, H), w: pct(w, W), h: pct(h, H),
        bg,
        fg: lum(bg) > 0.6 ? '#172b4d' : 'rgba(255,255,255,.88)',
        name: w > 70 && h > 26 ? name : '',
        val: w > 70 && h > 44 ? val : '',
        tip: `${f.path} — ${val} · ${num(f.loc)} LOC`,
        ring: isSel ? 'inset 0 0 0 2px var(--om-mint)' : 'none',
        z: isSel ? 2 : 1,
        pick: () => onPick(f.path),
      });
    }
  }
  return {
    cells,
    dirs,
    legend: [0, 0.25, 0.5, 0.75, 1].map((t) => ramp(st, t)),
    shown: shown.length,
    total: files.length,
  };
}
