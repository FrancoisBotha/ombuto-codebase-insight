// Pure view-model for line ownership in the renderer (epic 4 FR-026, FR-028):
// the Hotspots inspector's Authors / Top owner / Bus factor cells and Top
// Authors bars (from hotspots:file-ownership), and the Files blame-age strip
// (from files:blame). See src/main/queries/ownershipQueries.js for the shapes.
// No DOM, no IPC, no Vue (tests/unit/renderer/ownershipModel.test.js).
//
// Missing data never shows as zero: without git history the cells say
// "History unavailable"; for a file that was not blamed (binary, generated,
// empty, blame failed) or while ownership is unknown they say "—".
//
// Identities (AUTHID-011, epic 46 FR-229): owners are identities (author
// records merged by mailmap, email, GitHub noreply or alias) with their merged
// line share; the hover tip lists the member names. Human owners come first,
// then bots and agents, badged, under "Automation" (ownerGroups). A file
// with bus factor 0 has no human owner and says so. machineShareLines gives
// the "Machine-authored: N%" and (when non-zero) "Agent-assisted: N%" lines.
// Blame strip tooltips badge bot and agent lines.
import { HISTORY_UNAVAILABLE } from './historyModel.js';
import { authorKindBadge, isMachineKind } from './authorKindModel.js';

/** What a file with bus factor 0 (no human-owned line) reads (epic 46 FR-225). */
export const NO_HUMAN_OWNER = 'No human owner';
/** Heading of the bot and agent owners, listed after the human owners. */
export const AUTOMATION_LABEL = 'Automation';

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
    const badge = authorKindBadge(r.authorKind);
    const who = badge ? `${r.authorName} (${badge.label})` : r.authorName;
    return {
      a: r.startLine,
      b: r.endLine,
      mark: {
        bg: blameAgeColor(days),
        tip: `${isoDate(r.authoredAt)} · ${who} · ${String(r.sha).slice(0, 7)} · ${ageText(days)}`,
        days,
        kind: isMachineKind(r.authorKind) ? r.authorKind : 'human',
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
  const none = bf === 0;
  return [
    { k: 'Authors', v: has(own.authorCount) ? num(own.authorCount) : DASH, u: 'human owners · blame', missing: !has(own.authorCount) },
    {
      k: 'Top owner', v: own.topOwner ? pct(own.topOwner.share) : DASH, u: own.topOwner?.name ?? (none ? NO_HUMAN_OWNER : 'of lines'),
      missing: !own.topOwner, tip: own.topOwner ? `${own.topOwner.name} <${own.topOwner.email}> owns ${pct(own.topOwner.share)} of lines` : undefined,
    },
    {
      k: 'Bus factor', v: has(bf) ? num(bf) : DASH, u: !has(bf) ? 'people' : none ? NO_HUMAN_OWNER : bf === 1 ? 'at risk' : 'people', missing: !has(bf),
      tip: none
        ? 'No human owns a line of this file: every blamed line was last written by a bot or AI agent'
        : 'Fewest human owners who together own at least 50% of the human-owned lines (bots and AI agents are not owners)',
    },
  ];
}

const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

/** The answer's owners as identities; the older `authors` shape counts as human identities with one member each. */
function ownerList(own) {
  if (Array.isArray(own.owners) && own.owners.length > 0) return own.owners;
  if (!Array.isArray(own.authors)) return [];
  return own.authors.map((a) => ({ ...a, kind: 'human', members: [{ name: a.name, email: a.email }] }));
}

function ownerRow(o) {
  const members = Array.isArray(o.members) && o.members.length > 0 ? o.members : [{ name: o.name, email: o.email ?? null }];
  const badge = authorKindBadge(o.kind);
  const head = badge ? `${o.name} (${badge.label})` : o.name;
  const memberText = members.map((m) => (m.email ? `${m.name} <${m.email}>` : m.name)).join(', ');
  return {
    key: o.identityId !== undefined && o.identityId !== null ? `id:${o.identityId}` : `${o.name}<${members[0]?.email ?? ''}>`,
    name: o.name,
    kind: isMachineKind(o.kind) ? o.kind : 'human',
    badge,
    members: [...new Set(members.map((m) => m.name).filter(Boolean))],
    pct: pct(o.share),
    w: `${Math.min(100, Math.max(0, Math.round(o.share * 100)))}%`,
    tip: `${head} · ${plural(o.linesOwned, 'line', 'lines')} · ${plural(o.commitCount, 'commit', 'commits')}\n`
      + `${members.length === 1 ? 'Author record' : `${members.length} author records`}: ${memberText}`,
  };
}

/**
 * The owners of a file as identities (Hotspots inspector, File view owners
 * list): `humans` (largest first, as the query orders them), then
 * `automation`, the bot and agent identities, each with its badge. Each row:
 * { key, name, kind, badge, members (names), pct, w, tip (lines, commits and
 * every member record) }. `noHumanOwner` and `note` ("No human owner") for
 * bus factor 0.
 * @param {object|null} own  hotspots:file-ownership answer
 * @param {{historyOff?: boolean}} [opts]
 */
export function ownerGroups(own, { historyOff = false } = {}) {
  const empty = { humans: [], automation: [], automationLabel: AUTOMATION_LABEL, noHumanOwner: false, note: '' };
  if (historyOff || !own?.blamed) return empty;
  const rows = ownerList(own).map(ownerRow);
  const noHumanOwner = own.busFactor === 0;
  return {
    ...empty,
    humans: rows.filter((r) => r.kind === 'human'),
    automation: rows.filter((r) => r.kind !== 'human'),
    noHumanOwner,
    note: noHumanOwner ? NO_HUMAN_OWNER : '',
  };
}

/**
 * Top Authors bars: the human identities, then the bots and agents (see
 * ownerGroups), with name, badge, share label and width, and a tooltip with
 * lines owned, commits and the identity's member records.
 * @param {object|null} own  hotspots:file-ownership answer
 * @param {{historyOff?: boolean}} [opts]
 */
export function topAuthorBars(own, opts = {}) {
  const g = ownerGroups(own, opts);
  return [...g.humans, ...g.automation];
}

/**
 * The file's machine share lines: "Machine-authored: N%" (lines last written
 * by a bot or agent over the blamed lines) and, when non-zero,
 * "Agent-assisted: N%" (lines from a human commit with an agent co-author
 * trailer). Empty without blame or history. Each: { k, text, tip }.
 * @param {object|null} own  hotspots:file-ownership answer
 * @param {{historyOff?: boolean}} [opts]
 */
export function machineShareLines(own, { historyOff = false } = {}) {
  if (historyOff || !own?.blamed) return [];
  const share = own.machineShare;
  if (typeof share !== 'number' || !Number.isFinite(share)) return [];
  const blamed = own.blamedLines;
  const counted = Number.isFinite(own.machineLines) && Number.isFinite(blamed);
  const out = [{
    k: 'machine',
    text: `Machine-authored: ${pct(share)}`,
    tip: `Lines last written by a bot or AI agent${counted ? `: ${plural(own.machineLines, 'line', 'lines')} of ${num(blamed)} blamed` : ''}. Reported, not scored.`,
  }];
  const assisted = own.assistedLines;
  if (Number.isFinite(assisted) && assisted > 0 && Number.isFinite(blamed) && blamed > 0) {
    out.push({
      k: 'assisted',
      text: `Agent-assisted: ${pct(assisted / blamed)}`,
      tip: `Lines from a human commit with an AI agent Co-authored-by trailer: ${plural(assisted, 'line', 'lines')} of ${num(blamed)} blamed. Reported, not scored.`,
    });
  }
  return out;
}
