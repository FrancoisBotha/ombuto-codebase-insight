// README badges (epic 22 FR-155, SHARE-005): health score, critical
// hotspots, cycles and mapped tests, rendered locally as standalone SVG in
// the Flat, Square and Large styles. No external badge service, no scripts,
// no external references. Pure: no I/O. Shared by main (report:badges,
// report:copy, report:saveBadges) and the renderer (the badges panel).
//
// Text widths are estimated from Verdana's advance widths (the font the
// badge names first; Geneva / DejaVu Sans / the system sans-serif are close
// fallbacks), so the SVG needs no font measurement at render time.
//
// Colour bands use the UI's thresholds (src/shared/report/scoreTone.js):
//   - health: the health score badge (GOOD green, FAIR yellow, POOR red);
//   - mapped tests: the sub-score bars on the share as a percentage;
//   - critical hotspots and cycles: green at zero, critical (red) otherwise.
//
// "mapped tests" is the share of source files with a mapped test
// (report_snapshot: source_file_count - untested_file_count over
// source_file_count), by naming or import convention. It is a file count,
// not line coverage, and is never labelled as coverage. The badge id and file
// name stay tested-files so README badges already published keep working
// (QFP-003).
import { healthTone, subscoreTone } from './scoreTone.js';

/** The badges, in panel order. */
export const BADGE_IDS = Object.freeze(['health', 'hotspots', 'cycles', 'tested-files']);

/** Badge labels (the left half of the badge). */
export const BADGE_LABELS = Object.freeze({
  health: 'health',
  hotspots: 'hotspots',
  cycles: 'cycles',
  'tested-files': 'mapped tests',
});

export const BADGE_STYLES = Object.freeze(['flat', 'square', 'large']);
export const DEFAULT_BADGE_STYLE = 'flat';

/** Fill per tone (the Share Report panel's badge colours). */
export const BADGE_COLOURS = Object.freeze({
  green: '#3cc77a',
  yellow: '#e5a830',
  red: '#e06060',
  neutral: '#9aa4af',
});

/** Label background and text colours. */
const LABEL_FILL = '#444c56';
const LABEL_TEXT = '#ffffff';
const VALUE_TEXT = '#161a1f';
const FONT_FAMILY = 'Verdana,Geneva,DejaVu Sans,sans-serif';

/** Value shown when the snapshot has no figure for a badge. */
export const NO_VALUE = 'n/a';

/** Shown under the badges: they are a picture of one analysed commit. */
export const BADGE_NOTE = 'Badges reflect the analysed commit. Save them again after a new analysis.';

const STYLE_METRICS = Object.freeze({
  flat: { height: 20, fontSize: 11, padX: 5, baseline: 14, radius: 3, letterSpacing: 0, gloss: true, upper: false },
  square: { height: 20, fontSize: 11, padX: 5, baseline: 14, radius: 0, letterSpacing: 0, gloss: false, upper: false },
  large: { height: 28, fontSize: 10, padX: 9, baseline: 18, radius: 0, letterSpacing: 1, gloss: false, upper: true },
});

// --- text width ---------------------------------------------------------------------------

// Verdana advance widths in em (1 em = the font size).
const DIGIT = 0.636;
const CHAR_EM = new Map(
  Object.entries({
    a: 0.601, b: 0.623, c: 0.521, d: 0.623, e: 0.596, f: 0.352, g: 0.623, h: 0.633, i: 0.274, j: 0.344,
    k: 0.592, l: 0.274, m: 0.973, n: 0.633, o: 0.607, p: 0.623, q: 0.623, r: 0.427, s: 0.521, t: 0.394,
    u: 0.633, v: 0.592, w: 0.818, x: 0.592, y: 0.592, z: 0.525,
    A: 0.684, B: 0.686, C: 0.698, D: 0.771, E: 0.632, F: 0.575, G: 0.775, H: 0.751, I: 0.421, J: 0.455,
    K: 0.693, L: 0.557, M: 0.843, N: 0.748, O: 0.787, P: 0.603, Q: 0.787, R: 0.695, S: 0.684, T: 0.616,
    U: 0.732, V: 0.684, W: 0.989, X: 0.685, Y: 0.615, Z: 0.685,
    ' ': 0.352, '.': 0.364, ',': 0.364, ':': 0.454, ';': 0.454, '/': 0.454, '\\': 0.454, '-': 0.431,
    '_': 0.636, '%': 1.076, '(': 0.454, ')': 0.454, '[': 0.454, ']': 0.454, '+': 0.818, '=': 0.818,
    '!': 0.394, '?': 0.545, "'": 0.269, '"': 0.46, '#': 0.818, '&': 0.706, '*': 0.636, '<': 0.818,
    '>': 0.818, '@': 1.0, '|': 0.454, '~': 0.818,
  }),
);
for (const d of '0123456789') CHAR_EM.set(d, DIGIT);
/** Verdana Bold runs about 10% wider. */
const BOLD_FACTOR = 1.1;

/**
 * Estimated rendered width of `text` in px for the badge font.
 *
 * @param {string} text
 * @param {{fontSize?: number, bold?: boolean, letterSpacing?: number}} [options]
 */
export function estimateTextWidth(text, { fontSize = 11, bold = false, letterSpacing = 0 } = {}) {
  const chars = [...String(text ?? '')];
  let em = 0;
  for (const ch of chars) em += CHAR_EM.get(ch) ?? (ch.codePointAt(0) > 0x2e80 ? 1 : DIGIT);
  return em * fontSize * (bold ? BOLD_FACTOR : 1) + letterSpacing * chars.length;
}

// --- SVG ----------------------------------------------------------------------------------

const XML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const xml = (s) => String(s).replace(/[&<>"']/g, (c) => XML_ESCAPES[c]);
const r1 = (n) => Math.round(n * 10) / 10;
const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** A tone name (BADGE_COLOURS key) or #rgb / #rrggbb, as a fill; throws otherwise. */
function fillOf(colour) {
  if (typeof colour === 'string' && Object.hasOwn(BADGE_COLOURS, colour)) return BADGE_COLOURS[colour];
  if (typeof colour === 'string' && HEX.test(colour)) return colour.toLowerCase();
  throw new TypeError(`badges: colour must be a tone (${Object.keys(BADGE_COLOURS).join(', ')}) or a #hex colour`);
}

function styleOf(style) {
  const s = style ?? DEFAULT_BADGE_STYLE;
  if (!BADGE_STYLES.includes(s)) throw new TypeError(`badges: style must be one of ${BADGE_STYLES.join(', ')}`);
  return s;
}

/**
 * A standalone SVG badge: the label on grey, the value on `colour`.
 *
 * @param {{label: string, value: string, colour: string, style?: 'flat'|'square'|'large'}} badge
 * @returns {string}
 */
export function renderBadgeSvg({ label, value, colour, style } = {}) {
  const m = STYLE_METRICS[styleOf(style)];
  const fill = fillOf(colour);
  const labelText = m.upper ? String(label ?? '').toUpperCase() : String(label ?? '');
  const valueText = m.upper ? String(value ?? '').toUpperCase() : String(value ?? '');
  const font = { fontSize: m.fontSize, letterSpacing: m.letterSpacing };
  const labelW = estimateTextWidth(labelText, font) + 2 * m.padX;
  const valueW = estimateTextWidth(valueText, { ...font, bold: true }) + 2 * m.padX;
  const width = Math.round(labelW + valueW);
  const lw = r1(labelW);
  const h = m.height;
  const name = xml(`${label ?? ''}: ${value ?? ''}`);
  const spacing = m.letterSpacing ? ` letter-spacing="${m.letterSpacing}"` : '';

  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${h}" viewBox="0 0 ${width} ${h}" role="img" aria-label="${name}">`,
    `  <title>${name}</title>`,
  ];
  if (m.gloss) {
    lines.push(
      '  <linearGradient id="s" x2="0" y2="100%">',
      '    <stop offset="0" stop-color="#ffffff" stop-opacity=".1"/>',
      '    <stop offset="1" stop-opacity=".1"/>',
      '  </linearGradient>',
    );
  }
  lines.push(
    '  <clipPath id="r">',
    `    <rect width="${width}" height="${h}" rx="${m.radius}" fill="#ffffff"/>`,
    '  </clipPath>',
    '  <g clip-path="url(#r)">',
    `    <rect width="${lw}" height="${h}" fill="${LABEL_FILL}"/>`,
    `    <rect x="${lw}" width="${r1(width - lw)}" height="${h}" fill="${fill}"/>`,
  );
  if (m.gloss) lines.push(`    <rect width="${width}" height="${h}" fill="url(#s)"/>`);
  lines.push(
    '  </g>',
    `  <g font-family="${FONT_FAMILY}" font-size="${m.fontSize}" text-anchor="middle" text-rendering="geometricPrecision"${spacing}>`,
    `    <text x="${r1(lw / 2)}" y="${m.baseline}" fill="${LABEL_TEXT}">${xml(labelText)}</text>`,
    `    <text x="${r1(lw + (width - lw) / 2)}" y="${m.baseline}" fill="${VALUE_TEXT}" font-weight="bold">${xml(valueText)}</text>`,
    '  </g>',
    '</svg>',
  );
  return `${lines.join('\n')}\n`;
}

// --- colour bands -------------------------------------------------------------------------

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

/** The health score badge's tone (GOOD / FAIR / POOR cutoffs). */
export const healthBadgeTone = (score) => healthTone(score).tone;

/** Mapped tests: the sub-score bar tone on the share (0..1) as a percentage. */
export const testedFilesBadgeTone = (share) => (isNum(share) ? subscoreTone(share * 100) : 'neutral');

/** Critical hotspots and cycles: green at zero, critical (red) otherwise. */
export const countBadgeTone = (n) => (!isNum(n) ? 'neutral' : n === 0 ? 'green' : 'red');

// --- badges -------------------------------------------------------------------------------

/** `<id>.svg` */
export const badgeFileName = (id) => `${id}.svg`;

/**
 * Label, value and tone of each badge from the snapshot's values.
 * @param {{healthScore?: number|null, criticalHotspots?: number|null, cycles?: number|null,
 *          testedFiles?: {share: number|null}|null}} values
 */
function badgeFacts(values) {
  const v = values ?? {};
  const share = v.testedFiles?.share;
  return {
    health: { value: isNum(v.healthScore) ? `${Math.round(v.healthScore)} / 100` : NO_VALUE, tone: healthBadgeTone(v.healthScore) },
    hotspots: { value: isNum(v.criticalHotspots) ? `${v.criticalHotspots} critical` : NO_VALUE, tone: countBadgeTone(v.criticalHotspots) },
    cycles: { value: isNum(v.cycles) ? String(v.cycles) : NO_VALUE, tone: countBadgeTone(v.cycles) },
    'tested-files': { value: isNum(share) ? `${Math.round(share * 100)}%` : NO_VALUE, tone: testedFilesBadgeTone(share) },
  };
}

/**
 * The badges for one snapshot, in BADGE_IDS order.
 *
 * @param {object} values  see badgeFacts
 * @param {{style?: string, ids?: string[]}} [options]  ids: keep only these (default: all)
 * @returns {Array<{id: string, label: string, value: string, tone: string, colour: string, style: string, fileName: string, svg: string}>}
 */
export function buildBadges(values, { style, ids } = {}) {
  const s = styleOf(style);
  const facts = badgeFacts(values);
  const wanted = Array.isArray(ids) ? new Set(ids) : null;
  return BADGE_IDS.filter((id) => !wanted || wanted.has(id)).map((id) => {
    const { value, tone } = facts[id];
    const label = BADGE_LABELS[id];
    const colour = BADGE_COLOURS[tone];
    return { id, label, value, tone, colour, style: s, fileName: badgeFileName(id), svg: renderBadgeSvg({ label, value, colour, style: s }) };
  });
}

/**
 * The README Markdown for a badge: `![label: value](path)`. Brackets and
 * backslashes in the alt text are escaped; spaces and parentheses in the
 * path are percent-encoded.
 */
export function badgeMarkdown({ label, value }, filePath) {
  const alt = `${label}: ${value}`.replace(/[\\[\]]/g, (c) => `\\${c}`);
  const target = String(filePath).replace(/[ ()]/g, (c) => encodeURIComponent(c).replace('(', '%28').replace(')', '%29'));
  return `![${alt}](${target})`;
}
