// Pure view-model for line ownership in the renderer (epic 4 FR-026, FR-028):
// the Hotspots inspector's Authors / Top owner / Bus factor cells and Top
// Authors bars (from hotspots:file-ownership), and the Files blame-age strip
// (from files:blame). See src/main/queries/ownershipQueries.js for the shapes.
// No DOM, no IPC, no Vue (tests/unit/renderer/ownershipModel.test.js).
//
// Missing data never shows as zero: without git history the cells say
// "History unavailable"; for a file that was not blamed (binary, generated,
// empty, blame failed) or while ownership is unknown they say "—".
import { HISTORY_UNAVAILABLE } from './historyModel.js';

const DASH = '—';
const DAY = 86_400;

/**
 * Blame-age buckets, new to old (screen spec: new #6dd4a0 → old #2d333b),
 * as design tokens (src/renderer/assets/ds/colors.css). A line falls in the
 * first bucket whose `maxDays` its age is below.
 */
export const BLAME_AGE_BUCKETS = Object.freeze([
  Object.freeze({ maxDays: 7, color: 'var(--om-mint)', label: 'under a week' }),
  Object.freeze({ maxDays: 60, color: 'var(--om-mint-deep)', label: 'under 2 months' }),
  Object.freeze({ maxDays: 365, color: 'var(--om-gray-500)', label: 'under a year' }),
  Object.freeze({ maxDays: Infinity, color: 'var(--om-gray-700)', label: 'a year or more' }),
]);

/** Gutter colour for a line with no blame. */
export const BLAME_NONE = 'var(--om-inset)';

/**
 * Colour for a line's age in days at HEAD. A commit authored after HEAD's
 * commit time (clock skew, rebases) counts as new. Unknown → BLAME_NONE.
 * @param {number|null|undefined} days
 */
export function blameAgeColor(days) {
  if (days === null || days === undefined || !Number.isFinite(days)) return BLAME_NONE;
  const d = Math.max(0, days);
  return BLAME_AGE_BUCKETS.find((b) => d < b.maxDays).color;
}

const isoDate = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);

function ageText(days) {
  const d = Math.floor(Math.max(0, days));
  if (d < 1) return 'today';
  if (d === 1) return '1 day ago';
  return `${d.toLocaleString()} days ago`;
}

/**
 * The CodeView blame function for a files:blame answer: (lineNo) => { bg, tip,
 * days } for a blamed line, null for a line outside every range. Age is
 * measured at HEAD's commit time (newest blamed commit when unknown), so it
 * does not drift with the wall clock. Null when there is no blame.
 * @param {{blamed: boolean, headCommittedAt: number|null, newestAt: number|null,
 *          ranges: Array<{startLine: number, endLine: number, sha: string, authoredAt: number, authorName: string}>}|null} strip
 * @returns {((lineNo: number) => {bg: string, tip: string, days: number}|null)|null}
 */
export function blameLineFn(strip) {
  if (!strip?.blamed || !Array.isArray(strip.ranges) || strip.ranges.length === 0) return null;
  const ref = strip.headCommittedAt ?? strip.newestAt;
  const ranges = [...strip.ranges].sort((a, b) => a.startLine - b.startLine).map((r) => {
    const days = (ref - r.authoredAt) / DAY;
    return {
      a: r.startLine,
      b: r.endLine,
      mark: {
        bg: blameAgeColor(days),
        tip: `${isoDate(r.authoredAt)} · ${r.authorName} · ${String(r.sha).slice(0, 7)} · ${ageText(days)}`,
        days,
      },
    };
  });
  return (lineNo) => {
    let lo = 0;
    let hi = ranges.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = ranges[mid];
      if (lineNo < r.a) hi = mid - 1;
      else if (lineNo > r.b) lo = mid + 1;
      else return r.mark;
    }
    return null;
  };
}

/**
 * The Files legend's note beside "new → old": '' when the file is blamed,
 * 'history unavailable' without history, '—' otherwise (not blamed, unknown).
 */
export function blameStripNote(strip) {
  if (strip?.blamed) return '';
  if (strip && strip.historyAvailable === false) return HISTORY_UNAVAILABLE.toLowerCase();
  return DASH;
}

const pct = (share) => `${Math.round(share * 100)}%`;
const num = (v) => Number(v).toLocaleString();

/**
 * Hotspots inspector cells Authors, Top owner and Bus factor (screen spec
 * order), as { k, v, u, missing }. `historyOff` (the screen knows history is
 * unavailable) wins over the ownership answer.
 * @param {object|null} own  hotspots:file-ownership answer
 * @param {{historyOff?: boolean}} [opts]
 */
export function ownershipCells(own, { historyOff = false } = {}) {
  const off = historyOff || own?.historyAvailable === false;
  if (off || !own?.blamed) {
    const v = off ? HISTORY_UNAVAILABLE : DASH;
    const u = off ? 'needs git history' : own ? 'not blamed' : 'blame';
    return [
      { k: 'Authors', v, u, missing: true },
      { k: 'Top owner', v, u, missing: true },
      { k: 'Bus factor', v, u, missing: true },
    ];
  }
  const has = (x) => x !== null && x !== undefined;
  const bf = own.busFactor;
  return [
    { k: 'Authors', v: has(own.authorCount) ? num(own.authorCount) : DASH, u: 'line owners · blame', missing: !has(own.authorCount) },
    {
      k: 'Top owner', v: own.topOwner ? pct(own.topOwner.share) : DASH, u: own.topOwner?.name ?? 'of lines',
      missing: !own.topOwner, tip: own.topOwner ? `${own.topOwner.name} <${own.topOwner.email}> owns ${pct(own.topOwner.share)} of lines` : undefined,
    },
    {
      k: 'Bus factor', v: has(bf) ? num(bf) : DASH, u: !has(bf) ? 'people' : bf === 1 ? 'at risk' : 'people', missing: !has(bf),
      tip: 'Fewest authors who together own at least 50% of the lines',
    },
  ];
}

/**
 * Top Authors bars (largest share first, as the query orders them): name,
 * share label and width, and a tooltip with lines owned and commits.
 * @param {object|null} own  hotspots:file-ownership answer
 * @param {{historyOff?: boolean}} [opts]
 */
export function topAuthorBars(own, { historyOff = false } = {}) {
  if (historyOff || !own?.blamed || !Array.isArray(own.authors)) return [];
  const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
  return own.authors.map((a) => ({
    key: `${a.name}<${a.email}>`,
    name: a.name,
    pct: pct(a.share),
    w: `${Math.min(100, Math.max(0, Math.round(a.share * 100)))}%`,
    tip: `${a.name} <${a.email}> · ${plural(a.linesOwned, 'line', 'lines')} · ${plural(a.commitCount, 'commit', 'commits')}`,
  }));
}
