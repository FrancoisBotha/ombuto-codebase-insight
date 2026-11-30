// The HTML report renderer (epic 22 FR-153, NFR-045, SHARE-002). Turns the
// SHARE-001 report model (src/main/report/reportModel.js) into one complete,
// self-contained HTML document, used for the on-screen preview (a sandboxed
// iframe) and for the HTML and PDF exports. Pure: no I/O, deterministic for a
// given model and options.
//
// Self-contained and inert (NFR-045):
//   - one inline <style>: light theme, A4 width, print rules (break-inside:
//     avoid on sections and table rows), the system font stack, no web fonts,
//     no url() and no @import;
//   - inline SVG only: the score bars, and the architecture module graph drawn
//     by the Epic 17 diagram renderer (src/renderer/lib/diagramSvg.js) in
//     light colours. Its only url() references are its own #markers;
//   - no <script>, no event handler, no src / href attribute at all, and a
//     Content-Security-Policy of default-src 'none' as a second line;
//   - every model string (paths, package and rule names, risk text, labels,
//     the narrative) goes through escapeHtml; enum-like values (tones,
//     severities, levels) are whitelisted, never echoed into markup.
//
// Sections render in the prototype's order (the AI narrative right after the
// summary). A section is rendered only when it is in the model and available
// (with text for the narrative, something to draw for the architecture);
// unavailable sections are omitted, never rendered empty. The footer says what
// is included and adjusts to the names option and the AI narrative.
import { diagramSvg } from '../../renderer/lib/diagramSvg.js';
import { GRAPH_NODE_HEIGHT } from '../../renderer/lib/diagramLayoutCore.js';
import { REPORT_SECTION_LABELS } from './reportSections.js';
import {
  NOT_COMPARABLE,
  boundaryReasons,
  duplicationIncompleteText,
  duplicationQualifiers,
  duplicationShareText,
  duplicationUnavailableText,
  excludedRisksText,
  isDuplicationLowerBound,
} from './duplicationText.js';
import { antipatternsPartText, partRowsText, smellsUnscoredText } from './qualityParts.js';
import { antipatternCheckedText } from './antipatternText.js';
import { INFORMATION_ONLY_LABEL, isInformationOnly } from './scoreTone.js';
import { scoringMethodChange } from './scoringMethod.js';
import { dependencyCheckText, testLockfilesText } from './dependencyCheckText.js';
import { MAPPED_TEST_LABEL, MAPPED_TEST_NOTE, UNMAPPED_TEST_LABEL } from './testMappingText.js';

/** Body text font: the platform UI font, no web fonts (NFR-045). */
export const REPORT_FONT_STACK = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
/** Paths, numbers and the diagram labels. */
export const REPORT_MONO_STACK = 'ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace';
/** How AI-written content is marked (FR-154). */
export const AI_WRITTEN_MARK = '✦ AI-written';
/** The rendering order: the prototype puts the AI narrative right after the summary. */
export const REPORT_DISPLAY_ORDER = Object.freeze([
  'summary', 'narrative', 'health', 'trend', 'hotspots', 'risks', 'quality', 'antipatterns', 'deps', 'secrets', 'architecture',
]);
/** Rows shown in the Trend section's new and resolved risk lists. */
export const TREND_RISK_ROWS = 10;

// --- text ---------------------------------------------------------------------------------

// eslint-disable-next-line no-control-regex
const NOT_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F￾￿]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** Text safe inside an HTML element or a double- or single-quoted attribute; control characters dropped. */
export function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(NOT_TEXT, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const MONTHS = Object.freeze([
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December',
]);

function toDate(value) {
  if (value instanceof Date) return value;
  if (typeof value === 'number' || typeof value === 'string') return new Date(value);
  return new Date(NaN);
}

/**
 * "21 November 2026" (UTC, so the same model renders the same everywhere).
 * @param {Date|string|number} value  a Date, an ISO string or epoch milliseconds
 */
export function formatReportDate(value) {
  const d = toDate(value);
  if (Number.isNaN(d.getTime())) return 'an unknown date';
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** A model time (unix seconds) as a report date, or null. */
const secondsDate = (s) => (Number.isFinite(s) ? formatReportDate(s * 1000) : null);

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const INT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const ONE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });
const DASH = '—';
const int = (v) => (isNum(v) ? INT.format(v) : DASH);
const one = (v) => (isNum(v) ? ONE.format(v) : DASH);
const pct = (share) => (isNum(share) ? `${Math.round(share * 100)}%` : DASH);
const signed = (v) => (!isNum(v) ? DASH : v > 0 ? `+${ONE.format(v)}` : v < 0 ? `−${ONE.format(-v)}` : '0');
const plural = (n, word, many = `${word}s`) => `${int(n)} ${n === 1 ? word : many}`;
const list = (v) => (Array.isArray(v) ? v : []);
const nonEmpty = (v) => typeof v === 'string' && v.trim() !== '';
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);

// --- whitelisted enums --------------------------------------------------------------------

const TONES = ['green', 'yellow', 'red', 'neutral'];
const LEVELS = ['critical', 'warning', 'info'];
const DEP_SEVERITIES = ['critical', 'high', 'moderate', 'low'];
const LEVEL_LABEL = Object.freeze({ critical: 'CRITICAL', warning: 'WARNING', info: 'INFO' });
const DEP_TONE = Object.freeze({ critical: 'critical', high: 'warning', moderate: 'warning', low: 'info' });
const BAR_FILL = Object.freeze({ green: '#2ecc71', yellow: '#f39c12', red: '#e74c3c', neutral: '#b0b8c4' });
const BAR_TRACK = '#eef1f4';
const toneOf = (t) => pick(t, TONES, 'neutral');
const levelOf = (l) => pick(l, LEVELS, 'info');
const safeKey = (k) => (typeof k === 'string' && /^[a-z][a-z0-9_]*$/.test(k) ? k : 'item');

// --- markup helpers -----------------------------------------------------------------------

const esc = escapeHtml;
const pill = (cls, text) => `<span class="pill ${cls}">${esc(text)}</span>`;
const levelPill = (level) => pill(`level-${levelOf(level)}`, LEVEL_LABEL[levelOf(level)]);
const mono = (text) => `<span class="mono">${esc(text)}</span>`;
const muted = (text) => `<span class="muted">${esc(text)}</span>`;

function table(headers, rows, { cls = '' } = {}) {
  if (rows.length === 0) return '';
  const head = headers.map((h) => (typeof h === 'string' ? `<th>${esc(h)}</th>` : `<th class="${h.cls}">${esc(h.text)}</th>`)).join('');
  return `<table${cls ? ` class="${cls}"` : ''}><thead><tr>${head}</tr></thead><tbody>\n${rows.join('\n')}\n</tbody></table>`;
}
const row = (cells, attrs = '') => `<tr${attrs}>${cells.map((c) => (typeof c === 'string' ? `<td>${c}</td>` : `<td class="${c.cls}">${c.html}</td>`)).join('')}</tr>`;
const num = (html) => ({ cls: 'num', html });

/** A key / value table (th / td rows). */
function facts(pairs) {
  const rows = pairs.filter(Boolean).map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td>${v}</td></tr>`);
  return rows.length ? `<table class="facts"><tbody>\n${rows.join('\n')}\n</tbody></table>` : '';
}

function sectionHtml(key, body, { title = REPORT_SECTION_LABELS[key], extra = '' } = {}) {
  return `<section data-section="${safeKey(key)}" class="section-${safeKey(key)}">\n<h2>${esc(title)}${extra}</h2>\n${body}\n</section>`;
}

/**
 * An inline SVG score bar (0..100). No fill when there is no score. Hidden
 * from assistive technology: the value is in the text next to it, and no model
 * text ever goes into an attribute.
 * @param {string} key   data-bar value (sanitised)
 * @param {number|null} score
 * @param {string} tone  green | yellow | red | neutral
 */
function scoreBar(key, score, tone, { height = 6 } = {}) {
  const fill = isNum(score)
    ? `<rect data-fill="" x="0" y="0" width="${one(Math.min(100, Math.max(0, score)))}" height="${height}" rx="${height / 2}" fill="${BAR_FILL[toneOf(tone)]}"/>`
    : '';
  return (
    `<svg data-bar="${safeKey(key)}" class="bar" xmlns="http://www.w3.org/2000/svg" width="100" height="${height}" viewBox="0 0 100 ${height}" preserveAspectRatio="none" aria-hidden="true">` +
    `<rect x="0" y="0" width="100" height="${height}" rx="${height / 2}" fill="${BAR_TRACK}"/>${fill}</svg>`
  );
}

// --- architecture diagram -----------------------------------------------------------------

/** Light theme values for the Epic 17 diagram renderer (src/renderer/assets/ds/colors.css [data-theme="light"]). */
const LIGHT_VARS = Object.freeze({
  '--om-card': '#ffffff',
  '--om-card-raised': '#ffffff',
  '--om-inset': '#f4f5f7',
  '--om-surface': '#f5f7fa',
  '--om-text': '#2c3e50',
  '--om-text-strong': '#172b4d',
  '--om-text-muted': '#6b778c',
  '--om-text-value': '#172b4d',
  '--om-border': '#e1e4e8',
  '--om-border-hover': '#4a90e2',
  '--om-blue': '#4a90e2',
  '--om-warning': '#f39c12',
  '--om-danger': '#e74c3c',
  '--om-teal': '#0d9488',
  '--om-mint': '#1f845a',
  '--om-gray-500': '#8993a4',
  '--om-gray-300': '#6b778c',
  '--om-white-04': 'rgba(9,30,66,.04)',
  '--om-tone-blue-bg': '#e6f0ff',
  '--om-tone-blue-fg': '#3451a3',
  '--om-tone-yellow-bg': '#fff3cd',
  '--om-tone-yellow-fg': '#856404',
  '--om-tone-red-bg': '#fde8ea',
  '--om-tone-red-fg': '#7f1d1d',
  '--om-tone-green-bg': '#dcfce7',
  '--om-tone-green-fg': '#166534',
  '--om-tone-orange-bg': '#fff3cd',
  '--om-tone-orange-fg': '#856404',
  '--om-tone-neutral-bg': '#e1e4e8',
  '--om-tone-neutral-fg': '#44546f',
  '--ai': '#4338ca',
  '--font-mono': REPORT_MONO_STACK,
});
const lightVar = (name) => LIGHT_VARS[name] ?? '';

const LAYOUT_PAD = 20;
const LAYOUT_GAP_X = 24;
const LAYOUT_GAP_Y = 40;
const LAYOUT_ROW_MAX = 680;
const nodeWidth = (label) => Math.min(260, Math.max(80, String(label).length * 7 + 24));

/**
 * A deterministic layered layout for a graph diagram, in the elkjs layout
 * result shape diagramSvg reads ({ kind, width, height, nodes, edges }), for
 * when the caller has no elkjs layout (the report renderer is synchronous).
 * Layers by longest path from the sources (cycles cut after one pass per
 * node), top to bottom, rows wrapped at A4 width, orthogonal edges.
 *
 * @param {object} diagram  a graph diagram model (module graph)
 */
export function reportDiagramLayout(diagram) {
  const nodes = list(diagram?.nodes).filter((n) => n && n.id !== undefined && n.id !== null);
  const ids = new Set(nodes.map((n) => String(n.id)));
  const edges = list(diagram?.edges).filter((e) => e && ids.has(String(e.from)) && ids.has(String(e.to)) && e.from !== e.to);
  const layer = new Map(nodes.map((n) => [String(n.id), 0]));
  for (let pass = 0; pass < nodes.length; pass += 1) {
    let changed = false;
    for (const e of edges) {
      const want = layer.get(String(e.from)) + 1;
      if (want > layer.get(String(e.to)) && want < nodes.length) {
        layer.set(String(e.to), want);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const byLayer = new Map();
  for (const n of nodes) {
    const l = layer.get(String(n.id));
    if (!byLayer.has(l)) byLayer.set(l, []);
    byLayer.get(l).push(n);
  }
  const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const frames = {};
  let y = LAYOUT_PAD;
  let width = 0;
  for (const l of [...byLayer.keys()].sort((a, b) => a - b)) {
    const members = byLayer.get(l).sort((a, b) => cmp(String(a.label ?? a.id), String(b.label ?? b.id)) || cmp(String(a.id), String(b.id)));
    let x = LAYOUT_PAD;
    for (const n of members) {
      const w = nodeWidth(n.label ?? n.id);
      if (x > LAYOUT_PAD && x + w > LAYOUT_ROW_MAX) {
        x = LAYOUT_PAD;
        y += GRAPH_NODE_HEIGHT + LAYOUT_GAP_Y;
      }
      frames[String(n.id)] = { x, y, width: w, height: GRAPH_NODE_HEIGHT };
      x += w + LAYOUT_GAP_X;
      width = Math.max(width, x - LAYOUT_GAP_X + LAYOUT_PAD);
    }
    y += GRAPH_NODE_HEIGHT + LAYOUT_GAP_Y;
  }
  const height = y - LAYOUT_GAP_Y + LAYOUT_PAD;
  const routes = {};
  for (const e of edges) {
    const a = frames[String(e.from)];
    const b = frames[String(e.to)];
    const sx = a.x + a.width / 2;
    const tx = b.x + b.width / 2;
    let points;
    if (b.y > a.y) {
      const mid = a.y + a.height + (b.y - a.y - a.height) / 2;
      points = [{ x: sx, y: a.y + a.height }, { x: sx, y: mid }, { x: tx, y: mid }, { x: tx, y: b.y }];
    } else if (b.y < a.y) {
      const mid = b.y + b.height + (a.y - b.y - b.height) / 2;
      points = [{ x: sx, y: a.y }, { x: sx, y: mid }, { x: tx, y: mid }, { x: tx, y: b.y + b.height }];
    } else {
      const below = a.y + a.height + LAYOUT_GAP_Y / 2;
      points = [{ x: sx, y: a.y + a.height }, { x: sx, y: below }, { x: tx, y: below }, { x: tx, y: b.y + b.height }];
    }
    routes[String(e.id)] = { points };
  }
  return { kind: 'graph', width: Math.max(width, 2 * LAYOUT_PAD), height: Math.max(height, 2 * LAYOUT_PAD), nodes: frames, edges: routes };
}

/** The architecture diagram as inline SVG markup, or null when there is nothing to draw. */
export function architectureSvg(section, layout) {
  const diagram = section?.diagram;
  if (!diagram || diagram.available === false || list(diagram.nodes).length === 0) return null;
  const drawn = diagramSvg(diagram, { layout: layout ?? reportDiagramLayout(diagram), readVar: lightVar });
  if (!drawn) return null;
  const svg = drawn.svg.replace(/^<\?xml[^>]*\?>\s*/, '').trim();
  if (!svg.startsWith('<svg ')) return null;
  return `<svg data-diagram="module-graph" class="diagram" role="img" aria-label="Module graph" ${svg.slice(5)}`;
}

// --- sections -----------------------------------------------------------------------------

function summaryBody(s) {
  const t = s.testedFiles ?? {};
  const cell = (label, value, sub = '') =>
    `<div class="cell"><span class="cell-label">${esc(label)}</span><span class="cell-value">${esc(value)}</span>${sub ? `<span class="cell-sub">${esc(sub)}</span>` : ''}</div>`;
  const cells = [
    cell('Files', int(s.files)),
    // SCORE-005: "N (source S, tests T)"; the total alone when the split is missing.
    cell('Lines of code', isNum(s.sourceLoc) && isNum(s.testLoc) ? `${int(s.loc)} (source ${int(s.sourceLoc)}, tests ${int(s.testLoc)})` : int(s.loc)),
    cell('Contributors', int(s.contributors), isNum(s.activeContributors) ? `${int(s.activeContributors)} active` : ''),
    cell('Commits', int(s.commits)),
    cell(MAPPED_TEST_LABEL, pct(t.share), isNum(t.sourceFiles) ? `${int(t.tested)} of ${plural(t.sourceFiles, 'source file')}` : ''),
    cell('Import cycles', int(s.cycles)),
  ];
  const languages = list(s.languages)
    .filter((l) => l && nonEmpty(l.language))
    .slice(0, 6)
    .map((l) => `${esc(l.language)} ${muted(pct(l.share))}`);
  const meta = [
    s.branch ? `Branch ${mono(s.branch)}` : null,
    s.shortSha ? `commit ${mono(s.shortSha)}` : null,
    secondsDate(s.analysedAt) ? `analysed ${esc(secondsDate(s.analysedAt))}` : null,
    isNum(s.ageDays) ? `history of ${esc(plural(s.ageDays, 'day'))}` : null,
  ].filter(Boolean);
  return [
    `<div class="cells">${cells.join('')}</div>`,
    languages.length ? `<p class="line">Languages: ${languages.join(' · ')}</p>` : '',
    meta.length ? `<p class="line muted">${meta.join(' · ')}</p>` : '',
    // QFP-003: the test figure is a convention, not coverage.
    `<p class="note">${esc(MAPPED_TEST_LABEL)}. ${esc(MAPPED_TEST_NOTE)}.</p>`,
  ].filter(Boolean).join('\n');
}

function narrativeBody(s) {
  const paragraphs = s.text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${esc(p.replace(/\s*\n\s*/g, ' '))}</p>`);
  const by = [s.provider, s.model].filter(nonEmpty).join(' · ');
  return `${paragraphs.join('\n')}\n<p class="note">${by ? `Written by ${esc(by)} from` : 'Written by AI from'} the report metrics only, never from source code. Check it against the figures below.</p>`;
}

function healthBody(s) {
  const tone = toneOf(s.tone);
  const head =
    `<div class="score-line"><span class="score">${esc(one(s.score))}</span>` +
    `${nonEmpty(s.toneLabel) ? pill(`tone-${tone}`, s.toneLabel) : ''}` +
    `${scoreBar('score', s.score, tone, { height: 8 })}</div>`;
  const formula = [
    nonEmpty(s.weightsVersion) ? `Formula ${mono(s.weightsVersion)}` : null,
    s.provisional ? 'provisional: the weights are not final yet' : null,
  ].filter(Boolean);
  const rows = list(s.subscores).map((sub) => {
    const key = safeKey(sub.key);
    const status = sub.status;
    const analysed = status === 'analysed' && isNum(sub.score);
    const value = status === 'off' ? 'off' : analysed ? one(sub.score) : 'n/a';
    // XLAP-027: the quality sub-score's parts, Anti-patterns in place of smells.
    const parts = Array.isArray(sub.parts) && sub.parts.length ? partRowsText(sub.parts) : '';
    // DEPCK-004: the Dependencies sub-score names the packages not checked against the registry.
    const label = `${esc(sub.label)}${nonEmpty(sub.reason) ? `<span class="sub">${esc(sub.reason)}</span>` : ''}${
      parts ? `<span class="sub">Parts: ${esc(parts)}</span>` : ''}${nonEmpty(sub.note) ? `<span class="sub">${esc(sub.note)}</span>` : ''}`;
    // SCORE-003: a weight-0 sub-score is information only: neutral bar, no weight.
    const infoOnly = analysed && isInformationOnly(sub);
    const bar = scoreBar(key, analysed ? sub.score : null, infoOnly ? 'neutral' : sub.tone);
    const weight = infoOnly ? INFORMATION_ONLY_LABEL : isNum(sub.weight) && analysed ? pct(sub.weight) : DASH;
    return row([label, { cls: 'bar-cell', html: bar }, num(esc(value)), num(esc(weight))], ` data-subscore="${key}"`);
  });
  return [
    head,
    formula.length ? `<p class="line muted">${formula.join(' · ')}</p>` : '',
    table(['Signal', { cls: 'bar-cell', text: 'Score' }, { cls: 'num', text: '' }, { cls: 'num', text: 'Weight' }], rows, { cls: 'subscores' }),
  ].filter(Boolean).join('\n');
}

function riskRows(risks) {
  return list(risks).map((r) =>
    row([
      levelPill(r.level),
      `${esc(r.title)}${nonEmpty(r.detail) ? `<span class="sub">${esc(r.detail)}</span>` : ''}`,
      esc(r.category),
      nonEmpty(r.targetRef) ? mono(r.targetRef) : DASH,
    ]),
  );
}

const shownOf = (shown, total, word) => (isNum(total) && total > shown ? `<p class="note">Showing ${int(shown)} of ${plural(total, word)}.</p>` : '');

function trendBody(s) {
  const p = s.previous ?? {};
  const h = s.health ?? {};
  const since = [p.shortSha ? `commit ${mono(p.shortSha)}` : null, secondsDate(p.analysedAt) ? `analysed ${esc(secondsDate(p.analysedAt))}` : null].filter(Boolean).join(', ');
  const change = (x) => (x?.comparable === false ? NOT_COMPARABLE : signed(x?.delta));
  const head = `<p class="line">Health score ${mono(one(h.previous))} → ${mono(one(h.current))} <strong>(${esc(change(h))})</strong>${since ? ` since the previous analysis (${since})` : ''}.</p>`;
  // DUPACC-006: a methodology boundary is stated, and its scores show "Not comparable" instead of a change.
  // XLAP-027: the snapshot where weights_version changed is marked "Scoring method changed".
  const scoring = scoringMethodChange(s.comparability);
  const boundary = [
    scoring ? `<p class="note" data-marker="scoring-method-changed"><strong>${esc(scoring.label)}</strong> ${esc(scoring.text.slice(scoring.label.length).trim())}</p>` : '',
    ...[...boundaryReasons(s.comparability), excludedRisksText(s.comparability)].filter(Boolean).map((t) => `<p class="note">${esc(t)}</p>`),
  ]
    .filter(Boolean)
    .join('\n');
  const subRows = list(s.subscores)
    .filter((x) => isNum(x.delta) || (x.comparable === false && (isNum(x.previous) || isNum(x.current))))
    .map((x) => row([esc(x.label), num(esc(one(x.previous))), num(esc(one(x.current))), num(esc(change(x)))]));
  const c = s.counts ?? {};
  const nNew = c.new?.total ?? list(s.newRisks).length;
  const nResolved = c.resolved?.total ?? list(s.resolvedRisks).length;
  const counts = `<p class="line">${esc(plural(nNew, 'new risk'))}${isNum(c.new?.critical) && c.new.critical > 0 ? ` (${esc(int(c.new.critical))} critical)` : ''}, ${esc(plural(nResolved, 'resolved risk'))}.</p>`;
  const newRisks = list(s.newRisks).slice(0, TREND_RISK_ROWS);
  const resolved = list(s.resolvedRisks).slice(0, TREND_RISK_ROWS);
  const RISK_HEAD = ['Severity', 'Risk', 'Category', 'Target'];
  return [
    head,
    boundary,
    table(['Signal', { cls: 'num', text: 'Before' }, { cls: 'num', text: 'Now' }, { cls: 'num', text: 'Change' }], subRows),
    counts,
    newRisks.length ? `<h3>New risks</h3>\n${table(RISK_HEAD, riskRows(newRisks))}${shownOf(newRisks.length, nNew, 'new risk')}` : '',
    resolved.length ? `<h3>Resolved risks</h3>\n${table(RISK_HEAD, riskRows(resolved))}${shownOf(resolved.length, nResolved, 'resolved risk')}` : '',
  ].filter(Boolean).join('\n');
}

function hotspotsBody(s) {
  const rows = list(s.hotspots).map((h) =>
    row([
      num(esc(int(h.rank))),
      `${mono(h.path)}${nonEmpty(h.reason) ? `<span class="sub">${esc(h.reason)}</span>` : ''}`,
      num(esc(int(h.churnCommits))),
      num(esc(int(h.complexitySum))),
      num(esc(int(h.busFactor))),
      nonEmpty(h.topOwner) ? esc(h.topOwner) : DASH,
    ]),
  );
  const head = [{ cls: 'num', text: '#' }, 'Path', { cls: 'num', text: 'Commits' }, { cls: 'num', text: 'Complexity' }, { cls: 'num', text: 'Bus factor' }, 'Top owner'];
  return `${table(head, rows)}\n${shownOf(rows.length, s.total, 'hotspot')}`.trim();
}

function risksBody(s) {
  const c = s.counts ?? {};
  const counts = LEVELS.map((l) => `${levelPill(l)} ${esc(int(c[l] ?? 0))}`).join(' ');
  const rows = riskRows(s.risks);
  return [
    `<p class="line">${counts}</p>`,
    rows.length ? table(['Severity', 'Risk', 'Category', 'Target'], rows) : '<p class="line">No risks were found.</p>',
    shownOf(rows.length, s.total, 'risk'),
  ].filter(Boolean).join('\n');
}

function qualityBody(s) {
  const smells = s.smells ?? {};
  const sev = smells.bySeverity ?? {};
  const d = s.duplication ?? {};
  const dead = s.deadCode ?? {};
  const todos = s.todos ?? {};
  const age = todos.byAge ?? {};
  const t = s.tests ?? {};
  const join = (parts) => parts.filter(Boolean).join(', ');
  return facts([
    // XLAP-027: the score part is anti-patterns; smells are listed but not scored.
    ['Anti-patterns', esc(antipatternsPartText(s.antipatterns))],
    ['Code smells', esc(`${int(smells.count)}${isNum(smells.count) && smells.count > 0 ? ` (${join([`${int(sev.error ?? 0)} error`, `${int(sev.warning ?? 0)} warning`, `${int(sev.info ?? 0)} info`])})` : ''}; ${smellsUnscoredText()}`)],
    ['Duplication', d.available === false
      ? esc(duplicationUnavailableText(d))
      : esc(`${duplicationShareText(d, pct(d.share))} of lines (${[`${plural(d.duplicatedLines, 'duplicated line')} in ${plural(d.clusters, 'cluster')}`, ...duplicationQualifiers(d)].join('; ')})`) +
        // DUPHL-004: a lower bound gives its plain-language reason under the figure.
        (isDuplicationLowerBound(d) ? `<span class="sub">${esc(duplicationIncompleteText(d))}</span>` : '')],
    // Confident findings only (DEADC-012); the uncertain ones are named, not counted.
    ['Dead code', esc(`${int(dead.count)}${isNum(dead.count) && dead.count > 0 ? ` (${join([
      `${int(dead.unreferencedExports ?? 0)} unreferenced exports`,
      `${int(dead.unimportedFiles ?? 0)} unimported files`,
      `${int(dead.unusedPrivates ?? 0)} unused privates`,
    ])})` : ''}${dead.possibleDynamicUse || dead.testOnlyUse ? `; not counted: ${join([
      dead.possibleDynamicUse ? `${int(dead.possibleDynamicUse)} possibly used dynamically` : null,
      dead.testOnlyUse ? `${int(dead.testOnlyUse)} used only by tests` : null,
    ])}` : ''}`)],
    ['TODOs', esc(`${int(todos.count)}${isNum(todos.oldestDays) ? `, oldest ${plural(todos.oldestDays, 'day')}` : ''}`)],
    isNum(todos.count) && todos.count > 0
      ? ['TODO age', esc(join([
        `under 30 days ${int(age.under30 ?? 0)}`,
        `30–180 days ${int(age.from30to180 ?? 0)}`,
        `180–365 days ${int(age.from180to365 ?? 0)}`,
        `over a year ${int(age.over365 ?? 0)}`,
        todos.unknownAge ? `unknown ${int(todos.unknownAge)}` : null,
      ]))]
      : null,
    [UNMAPPED_TEST_LABEL, esc(`${int(t.untestedFiles)} of ${int(t.sourceFiles)}`)],
  ]);
}

const pkgCell = (p) => `${mono(p.package)}${nonEmpty(p.ecosystem) ? ` ${muted(p.ecosystem)}` : ''}`;

function depsBody(s) {
  const p = s.packages ?? {};
  const v = s.vulnerabilities ?? {};
  const o = s.outdated ?? {};
  const bySeverity = DEP_SEVERITIES.map((k) => `${int(v[k] ?? 0)} ${k}`).join(', ');
  const vulnerable = list(s.vulnerable).map((x) => {
    const sev = pick(x.maxSeverity, DEP_SEVERITIES, null);
    return row([
      pkgCell(x),
      mono(x.version),
      sev ? pill(`level-${DEP_TONE[sev]}`, sev.toUpperCase()) : DASH,
      num(esc(int(x.advisoryCount))),
      esc(x.isDirect ? 'direct' : 'transitive'),
    ]);
  });
  const outdated = list(o.packages).map((x) => row([pkgCell(x), mono(x.version), mono(x.latestVersion), num(esc(int(x.majorBehind)))]));
  const licences = list(s.licenseFlags).map((x) => row([pkgCell(x), mono(x.version), esc(x.license ?? DASH), esc(x.flag ?? DASH)]));
  return [
    facts([
      ['Packages', esc(`${int(p.total)} (${int(p.direct)} direct, ${int(p.transitive)} transitive, ${int(p.dev)} dev)`)],
      ['Known vulnerabilities', esc(`${plural(v.packages, 'package')} (${bySeverity})`)],
      // DEPCK-004: both check counts, and what the figures cover when the registry missed packages.
      ['Outdated', esc(`${plural(o.count, 'package')}, ${int(o.majorBehind)} a major version behind, ${int(o.deprecated)} deprecated, ${dependencyCheckText(s, int)}`)],
      ['Licence flags', esc(int(list(s.licenseFlags).length))],
      // DEPFX-001: only when some lockfiles under test folders were left out.
      ...(testLockfilesText(s.testLockfilesSkipped) ? [['Not counted', esc(testLockfilesText(s.testLockfilesSkipped, int))]] : []),
    ]),
    vulnerable.length ? `<h3>Vulnerable packages</h3>\n${table(['Package', 'Version', 'Worst', { cls: 'num', text: 'Advisories' }, 'Dependency'], vulnerable)}` : '',
    outdated.length ? `<h3>Outdated packages</h3>\n${table(['Package', 'Version', 'Latest', { cls: 'num', text: 'Majors behind' }], outdated)}` : '',
    licences.length ? `<h3>Licence flags</h3>\n${table(['Package', 'Version', 'Licence', 'Flag'], licences)}` : '',
  ].filter(Boolean).join('\n');
}

function secretsBody(s) {
  const b = s.bySeverity ?? {};
  const rules = list(s.byRule).map((r) => {
    const level = pick(r.severity, ['critical', 'warning'], 'warning');
    return row([esc(r.ruleLabel ?? r.ruleId), levelPill(level), num(esc(int(r.count)))]);
  });
  const paths = list(s.paths).map((x) => row([mono(x.path), num(esc(int(x.count)))]));
  return [
    // QFP-007 (FR-255): counts cover active findings; dismissed ones are named apart.
    `<p class="line">${esc(plural(s.total, 'finding'))} in ${esc(plural(s.pathCount, 'file'))} (${esc(int(b.critical ?? 0))} critical, ${esc(int(b.warning ?? 0))} warning)${isNum(s.dismissed) && s.dismissed > 0 ?`; ${esc(int(s.dismissed))} dismissed` : ''}.</p>`,
    '<p class="note">Rules and file paths only: secret values, previews and line content are never included.</p>',
    rules.length ? `<h3>By rule</h3>\n${table(['Rule', 'Severity', { cls: 'num', text: 'Findings' }], rules)}` : '',
    paths.length ? `<h3>Files</h3>\n${table(['Path', { cls: 'num', text: 'Findings' }], paths)}${shownOf(paths.length, s.pathCount, 'file')}` : '',
  ].filter(Boolean).join('\n');
}

/** XLAP-030 (FR-214): the findings the Code Quality panel shows (warning and default maturity, not dismissed). */
function antipatternsBody(s) {
  const total = isNum(s.total) ? s.total : 0;
  if (total === 0) {
    const c = s.checked ?? {};
    return `<p class="line">${esc(antipatternCheckedText({ functions: c.functions, rules: c.rules, findings: 0 }))}</p>`;
  }
  const b = s.bySeverity ?? {};
  const m = s.byMaturity ?? {};
  const notes = [
    `${int(m.default ?? 0)} at default maturity (scored), ${int(m.warning ?? 0)} at warning maturity (shown, not scored); ${int(s.reached ?? 0)} reached from production entry points.`,
    (s.noiseBudgetRules ?? 0) > 0 ? `${plural(s.noiseBudgetRules, 'rule')} over the noise budget, each counted as one finding.` : null,
    (s.dismissed ?? 0) > 0 ? `${plural(s.dismissed, 'dismissed finding')} left out.` : null,
  ].filter(Boolean);
  const rules = list(s.byRule).map((r) =>
    row([mono(r.ruleId), esc(r.message ?? DASH), esc(pick(r.severity, ['error', 'warning'], 'warning')), esc(pick(r.maturity, ['default', 'warning'], 'warning')), num(esc(int(r.count)))]),
  );
  const paths = list(s.paths).map((x) => row([mono(x.path), num(esc(int(x.count)))]));
  return [
    `<p class="line">${esc(plural(total, 'finding'))} in ${esc(plural(s.pathCount, 'file'))} (${esc(int(b.error ?? 0))} error, ${esc(int(b.warning ?? 0))} warning).</p>`,
    `<p class="note">${esc(notes.join(' '))}</p>`,
    rules.length ? `<h3>By rule</h3>\n${table(['Rule', 'Consequence', 'Severity', 'Maturity', { cls: 'num', text: 'Findings' }], rules)}` : '',
    paths.length ? `<h3>Files</h3>\n${table(['Path', { cls: 'num', text: 'Findings' }], paths)}${shownOf(paths.length, s.pathCount, 'file')}` : '',
  ].filter(Boolean).join('\n');
}

function architectureBody(s, svg) {
  const line = `<p class="line">${esc(plural(s.shownModules, 'module'))} shown${isNum(s.totalModules) && s.totalModules !== s.shownModules ? ` of ${esc(int(s.totalModules))}` : ''}. Arrows point from the importing module to the imported one.</p>`;
  return [line, s.truncated && nonEmpty(s.note) ? `<p class="note">${esc(s.note)}</p>` : '', `<div class="diagram-box">${svg}</div>`].filter(Boolean).join('\n');
}

// --- plan ---------------------------------------------------------------------------------

/** The sections to render, in display order, with the architecture SVG drawn once. */
function plan(model, opts = {}) {
  const out = [];
  if (!model || model.available !== true) return out;
  const sections = model.sections ?? {};
  for (const key of REPORT_DISPLAY_ORDER) {
    const s = sections[key];
    if (!s || s.available !== true) continue;
    if (key === 'narrative') {
      if (!nonEmpty(s.text)) continue;
      out.push({ key, s });
    } else if (key === 'architecture') {
      const svg = architectureSvg(s, opts.architectureLayout ?? null);
      if (svg) out.push({ key, s, svg });
    } else {
      out.push({ key, s });
    }
  }
  return out;
}

/**
 * The keys of the sections that render, in display order: in the model,
 * available, and with something to show (narrative text, a drawable graph).
 *
 * @param {object} model  the report model
 * @param {{architectureLayout?: object|null}} [opts]
 */
export function renderedSectionKeys(model, opts = {}) {
  return plan(model, opts).map((p) => p.key);
}

/** Shared footer for the section keys actually rendered by an export. */
export function footerFor(model, keys, { appVersion, generatedAt } = {}) {
  const version = nonEmpty(appVersion) ? appVersion.trim() : 'unknown';
  const when = formatReportDate(generatedAt ?? new Date());
  const included = keys.length ? keys.map((k) => REPORT_SECTION_LABELS[k]).join(', ') : 'no sections';
  const names = model?.contributors?.hidden === false || model?.options?.includeNames === true ? 'Contributor names included.' : 'Contributor names hidden.';
  const parts = [
    `Generated locally by Ombuto Codebase Insight ${version} on ${when}.`,
    `Includes: ${included}.`,
    'Metrics and file paths only, no source code.',
    names,
  ];
  if (keys.includes('narrative')) parts.push(`The AI narrative is marked ${AI_WRITTEN_MARK}.`);
  return parts.join(' ');
}

/**
 * The footer line: "Generated locally by Ombuto Codebase Insight <version> on
 * <date>." plus the included sections, "Metrics and file paths only, no
 * source code.", whether contributor names are hidden or included, and the
 * AI-written mark when the narrative is in the report.
 *
 * @param {object} model
 * @param {{appVersion?: string, generatedAt?: Date|string|number, architectureLayout?: object|null}} [opts]
 */
export function reportFooterText(model, opts = {}) {
  return footerFor(model, renderedSectionKeys(model, opts), opts);
}

// --- document -----------------------------------------------------------------------------

const CSS = `
:root { color-scheme: light; }
@page { size: A4; margin: 14mm 12mm; }
* { box-sizing: border-box; }
html { background: #ffffff; }
body { margin: 0; background: #ffffff; color: #2c3e50; font-family: ${REPORT_FONT_STACK}; font-size: 13px; line-height: 1.45; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
.report { width: 100%; max-width: 210mm; margin: 0 auto; padding: 14mm 14mm 10mm; }
.mono, .score, .cell-value, td.num { font-family: ${REPORT_MONO_STACK}; }
header.report-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; border-bottom: 1px solid #e1e4e8; padding-bottom: 16px; }
.kicker { display: block; font-size: 10px; font-weight: 600; text-transform: uppercase; letter-spacing: .5px; color: #6b778c; }
h1 { margin: 4px 0; font-size: 22px; font-weight: 600; color: #172b4d; font-family: ${REPORT_MONO_STACK}; word-break: break-word; }
.head-meta { font-size: 11px; color: #6b778c; }
.head-score { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.head-score .score { font-size: 34px; font-weight: 300; line-height: 1; color: #172b4d; }
section { break-inside: avoid; page-break-inside: avoid; margin-top: 22px; }
h2 { margin: 0 0 8px; font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .5px; color: #44546f; break-after: avoid; page-break-after: avoid; }
h3 { margin: 12px 0 4px; font-size: 11px; font-weight: 600; color: #44546f; break-after: avoid; page-break-after: avoid; }
p { margin: 4px 0; }
.line { font-size: 12px; }
.note { font-size: 11px; color: #6b778c; }
.muted { color: #6b778c; }
.notice { margin-top: 22px; font-size: 13px; color: #44546f; }
.cells { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px 14px; margin-bottom: 8px; }
.cell { display: flex; flex-direction: column; }
.cell-label { font-size: 10px; font-weight: 600; text-transform: uppercase; color: #6b778c; }
.cell-value { font-size: 16px; color: #172b4d; }
.cell-sub { font-size: 10px; color: #6b778c; }
table { width: 100%; border-collapse: collapse; font-size: 11.5px; }
thead { display: table-header-group; }
tr, .cell, .score-line { break-inside: avoid; page-break-inside: avoid; }
th { text-align: left; font-weight: 600; color: #44546f; font-size: 10.5px; padding: 4px 6px 4px 0; border-bottom: 1px solid #e1e4e8; }
td { padding: 5px 6px 5px 0; border-top: 1px solid #eef1f4; vertical-align: top; word-break: break-word; }
th.num, td.num { text-align: right; white-space: nowrap; }
table.facts th { width: 36%; border-bottom: none; border-top: 1px solid #eef1f4; font-size: 11.5px; }
.sub { display: block; font-size: 10.5px; color: #6b778c; }
.bar { display: block; width: 100%; height: 6px; }
.bar-cell { width: 34%; vertical-align: middle; }
.score-line { display: flex; align-items: center; gap: 12px; margin-bottom: 6px; }
.score-line .score { font-size: 24px; color: #172b4d; }
.score-line .bar { flex: 1; height: 8px; }
.pill { display: inline-block; font-size: 9.5px; font-weight: 600; padding: 1px 7px; border-radius: 999px; white-space: nowrap; font-family: ${REPORT_FONT_STACK}; }
.tone-green { background: #dcfce7; color: #166534; }
.tone-yellow { background: #fff3cd; color: #856404; }
.tone-red { background: #fde8ea; color: #7f1d1d; }
.tone-neutral { background: #e1e4e8; color: #44546f; }
.level-critical { background: #fde8ea; color: #7f1d1d; }
.level-warning { background: #fff3cd; color: #856404; }
.level-info { background: #e6f0ff; color: #3451a3; }
section.section-narrative { border: 1px dashed rgba(67, 56, 202, .35); background: #f8f8fd; border-radius: 6px; padding: 12px 14px; }
section.section-narrative h2 { color: #4338ca; }
.ai-mark { margin-left: 8px; font-size: 10px; font-weight: 600; letter-spacing: .04em; color: #4338ca; text-transform: none; }
.diagram-box { margin-top: 6px; border: 1px solid #e1e4e8; border-radius: 4px; overflow: hidden; }
svg.diagram { display: block; max-width: 100%; height: auto; }
footer { margin-top: 26px; padding-top: 12px; border-top: 1px solid #e1e4e8; font-size: 10px; color: #6b778c; break-inside: avoid; page-break-inside: avoid; }
@media print {
  .report { max-width: none; padding: 0; }
  section { margin-top: 16px; }
}
`.trim();

const CSP = "default-src 'none'; style-src 'unsafe-inline'";

function headerHtml(model) {
  const repo = nonEmpty(model?.repo?.name) ? model.repo.name : model?.sections?.summary?.repoName;
  const meta = [
    nonEmpty(model?.repo?.branch) ? model.repo.branch : null,
    nonEmpty(model?.shortSha) ? `@ ${model.shortSha}` : null,
  ].filter(Boolean).join(' ');
  const date = secondsDate(model?.analysedAt);
  const health = model?.available === true && model.sections?.health?.available === true ? model.sections.health : null;
  const score = health && isNum(health.score)
    ? `<div class="head-score"><span class="score">${esc(one(health.score))}</span>${nonEmpty(health.toneLabel) ? pill(`tone-${toneOf(health.tone)}`, health.toneLabel) : ''}</div>`
    : '';
  return (
    '<header class="report-head">\n<div>' +
    '<span class="kicker">Codebase Health Report</span>' +
    `<h1>${esc(nonEmpty(repo) ? repo : 'No repository')}</h1>` +
    `<span class="head-meta mono">${esc([meta, date ? `analysed ${date}` : null].filter(Boolean).join(' · '))}</span>` +
    `</div>${score}\n</header>`
  );
}

function bodyOf(p) {
  switch (p.key) {
    case 'summary': return sectionHtml('summary', summaryBody(p.s));
    case 'narrative': return sectionHtml('narrative', narrativeBody(p.s), { extra: ` <span class="ai-mark">${esc(AI_WRITTEN_MARK)}</span>` });
    case 'health': return sectionHtml('health', healthBody(p.s));
    case 'trend': return sectionHtml('trend', trendBody(p.s));
    case 'hotspots': return sectionHtml('hotspots', hotspotsBody(p.s));
    case 'risks': return sectionHtml('risks', risksBody(p.s));
    case 'quality': return sectionHtml('quality', qualityBody(p.s));
    case 'antipatterns': return sectionHtml('antipatterns', antipatternsBody(p.s));
    case 'deps': return sectionHtml('deps', depsBody(p.s));
    case 'secrets': return sectionHtml('secrets', secretsBody(p.s));
    case 'architecture': return sectionHtml('architecture', architectureBody(p.s, p.svg));
    default: return '';
  }
}

/**
 * The report as one complete, self-contained HTML document (FR-153, NFR-045).
 *
 * @param {object} model  the SHARE-001 report model
 * @param {object} [opts]
 * @param {string} [opts.appVersion]   the app version for the footer
 * @param {Date|string|number} [opts.generatedAt]  when the report is generated (default: now)
 * @param {object|null} [opts.architectureLayout]  an elkjs layout of the architecture diagram
 *   (diagramLayoutCore's result shape); without one a built-in layered layout is used
 * @returns {string}
 */
export function renderReportHtml(model, opts = {}) {
  const parts = plan(model, opts);
  const keys = parts.map((p) => p.key);
  const repo = nonEmpty(model?.repo?.name) ? model.repo.name : 'Codebase';
  const date = formatReportDate(opts.generatedAt ?? new Date());
  const notice = model?.available === true ? '' : `<p class="notice">${esc(nonEmpty(model?.reason) ? model.reason : 'Analyse a repository first.')}</p>\n`;
  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    '<meta name="color-scheme" content="light">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(`${repo} health report · ${date}`)}</title>`,
    `<style>\n${CSS}\n</style>`,
    '</head>',
    '<body>',
    '<main class="report">',
    headerHtml(model),
    `${notice}${parts.map(bodyOf).join('\n')}`,
    `<footer>${esc(footerFor(model, keys, opts))}</footer>`,
    '</main>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
