// Ask context sources (epic 35 EGRS-009, §3 "Ask"): structured analysis
// results that Ask the Codebase adds to a question's prompt when the question
// is about them, next to the retrieved snippets.
//
// Three sources. The destination inventory (epic 35): for a question about
// the code's external services ("what external services does this call?",
// "does it phone home?") the prompt gets
//   - the inventory as text: one line per destination with its service label,
//     capabilities, call sites, when it runs, confidence, and the phone-home
//     flag reasons with the repo's expected-services allowlist applied (the
//     same egressQueries the External Service Calls screen reads), plus the
//     lower-bound caveat;
//   - the call sites' code, a few lines either side, as ordinary numbered
//     snippets, so the answer can cite them and the citations validate.
// The anti-pattern findings (epic 41 FR-214, XLAP-030): for a question about
// anti-patterns (or a rule's subject: swallowed exceptions, floating promises,
// dismissed findings, ...) the prompt gets the findings the Code Quality
// Anti-patterns panel shows, in its consequence order: `warning` and `default`
// maturity only (never `audit`, whatever the developer setting), not
// suppressed, and not dismissed. They are read through antipatternQueries,
// which applies the shared dismissal helper, so the count is the panel's and a
// dismissal hides a finding at once. With no findings the text is the panel's
// empty state. The findings' lines come as citable snippets.
// The duplication summary (epic 49 FR-242, DUPHL-004): for a question about
// duplicated code the prompt gets the Code Quality coverage (groups, copies,
// duplicated lines over the eligible lines) in the report's wording: an
// incomplete analysis reads "at least N%" with the plain-language reason and
// "X of Y candidate matches checked" (duplicationText.js), never a raw
// reason code. No snippets.
// The sources take at most SOURCE_BUDGET_SHARE of the snippet budget; the
// retrieved snippets fill the rest. Questions about anything else, and
// snapshots without an inventory (older databases, no egress tables), get no
// context: the prompt is exactly the one before.
//
// Read-only. Everything comes from insight.db; no working-tree reads.
import { getEgressDestinations } from '../queries/egressQueries.js';
import { getAntipatternFindings, getAntipatternStats } from '../queries/antipatternQueries.js';
import { getDuplicationCoverage } from '../queries/duplicationQueries.js';
import { duplicationIncompleteText, duplicationShareText, isDuplicationLowerBound, duplicationUnavailableText } from '../../shared/report/duplicationText.js';
import { antipatternCheckedText } from '../../shared/report/antipatternText.js';
import { estimateTokens, splitLines, applyBudget, SNIPPET_OVERHEAD_TOKENS } from './retrieval.js';

/** At most this share of the snippet budget goes to context sources (text and snippets). */
export const SOURCE_BUDGET_SHARE = 0.5;
/** Inventory lines listed; the rest are counted in one closing line. */
export const MAX_DESTINATIONS = 40;
/** Call sites listed per destination line. */
export const MAX_SITES_PER_DESTINATION = 3;
/** Call-site snippets added, flagged destinations first. */
export const MAX_SITE_SNIPPETS = 12;
/** Lines either side of a call site in its snippet. */
export const SITE_CONTEXT_LINES = 3;

export const EGRESS_SOURCE_ID = 'egress';
export const EGRESS_SOURCE_LABEL = 'Destination inventory';

const EGRESS_PATTERNS = [
  /\b(external|third[- ]party|outside|remote|cloud|web)\s+(services?|apis?|calls?|hosts?|endpoints?|servers?|requests?|dependencies)\b/i,
  /\bphon(e|es|ing)[- ]home\b/i,
  /\b(egress|outbound|telemetry|analytics|crash report(ing|s)?|auto-?updat(e|er|es))\b/i,
  /\bnetwork\s+(calls?|requests?|access|traffic|activity|connections?)\b/i,
  /\b(http|https|api)\s+(calls?|requests?)\b/i,
  /\b(talk|talks|connect|connects|send|sends|call|calls|reach|reaches)\s+(out\s+)?to\s+(the\s+)?(internet|outside|external|network|servers?|services?|hosts?)\b/i,
  /\b(which|what)\s+(hosts|urls|domains|endpoints|servers|destinations|services|apis)\b/i,
  /\bdestinations?\b/i,
];

/** Whether a question asks about the code's external services. */
export function isEgressQuestion(question) {
  const q = typeof question === 'string' ? question : '';
  return EGRESS_PATTERNS.some((re) => re.test(q));
}

const WHEN_LABEL = { startup: 'start-up', background: 'background', user: 'user action', unknown: 'unknown' };

function sitesByDestination(db, commitSha) {
  const rows = db
    .prepare(
      `SELECT destination_key AS destinationKey, path, line, api, package, runs_when AS runsWhen, identity_reads AS identityReads
       FROM metric_egress_site WHERE commit_sha = ? ORDER BY path, line`,
    )
    .all(commitSha);
  const out = new Map();
  for (const r of rows) {
    let identity = [];
    try {
      const v = JSON.parse(r.identityReads);
      if (Array.isArray(v)) identity = v;
    } catch {
      // malformed JSON: no identity reads
    }
    if (!out.has(r.destinationKey)) out.set(r.destinationKey, []);
    out.get(r.destinationKey).push({ ...r, identityReads: identity });
  }
  return out;
}

function destinationLine(d, sites) {
  const parts = [d.serviceLabel ? `${d.destinationKey} (${d.serviceLabel})` : d.destinationKey];
  if (d.isLocal) parts.push('local');
  parts.push(d.capabilities.join(', ') || 'unknown capability');
  parts.push(d.installedUnseen ? 'installed; sends on initialisation; no call site found' : `${d.siteCount} site${d.siteCount === 1 ? '' : 's'}`);
  parts.push(`runs: ${d.runsWhen.map((w) => WHEN_LABEL[w] ?? w).join(', ') || 'unknown'}`);
  if (d.confidence) parts.push(`confidence ${d.confidence}`);
  if (d.package) parts.push(`package ${d.package}`);
  if (d.expected) parts.push('expected service');
  else if (d.flagged) parts.push(`FLAGGED as possible phoning home: ${d.reasons.join(', ')}`);
  const identity = [...new Set(sites.flatMap((s) => s.identityReads))];
  if (identity.length) parts.push(`reads ${identity.join(', ')}`);
  if (sites.length) {
    const listed = sites.slice(0, MAX_SITES_PER_DESTINATION).map((s) => `${s.path}:${s.line} ${s.api}`);
    const more = sites.length - listed.length;
    parts.push(`at ${listed.join('; ')}${more > 0 ? `; and ${more} more` : ''}`);
  }
  return `- ${parts.join(' · ')}`;
}

/**
 * The destination inventory at a commit, as prompt text plus its call sites
 * (flagged destinations first). Null when there is none, or when the database
 * predates the egress tables.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string, allowlist?: Array<{kind: string, value: string}>}} opts
 * @returns {null | {id: string, label: string, text: string, sites: Array<{path: string, line: number}>}}
 */
export function egressInventoryContext(db, { commitSha, allowlist = [] } = {}) {
  let destinations;
  let sites;
  try {
    destinations = getEgressDestinations(db, commitSha, Array.isArray(allowlist) ? allowlist : []);
    sites = sitesByDestination(db, commitSha);
  } catch {
    return null; // no egress tables in this database
  }
  if (!destinations.length) return null;
  // Flagged first, then the rest, then expected ones.
  const order = [...destinations].sort(
    (a, b) => Number(a.expected) - Number(b.expected) || Number(b.flagged) - Number(a.flagged) || a.destinationKey.localeCompare(b.destinationKey),
  );
  const flagged = order.filter((d) => d.flagged).length;
  const callSites = [...sites.values()].reduce((n, s) => n + s.length, 0);
  const lines = [
    `${destinations.length} destination${destinations.length === 1 ? '' : 's'}, ${callSites} call site${callSites === 1 ? '' : 's'}, ` +
      `${flagged} flagged as possible phoning home (not an expected service, and runs at start-up or in the background, is telemetry or update, or reads identity data).`,
  ];
  for (const d of order.slice(0, MAX_DESTINATIONS)) lines.push(destinationLine(d, sites.get(d.destinationKey) ?? []));
  if (order.length > MAX_DESTINATIONS) lines.push(`- and ${order.length - MAX_DESTINATIONS} more destinations`);
  lines.push(
    'This is a lower bound from static analysis: URLs built at runtime, reflection, native code and calls inside dependencies are not seen.',
  );
  // One site per destination first, so the snippets cover as many destinations as they can.
  const perDest = order.map((d) => sites.get(d.destinationKey) ?? []);
  const siteOrder = [];
  for (let i = 0; perDest.some((s) => s.length > i); i++) for (const s of perDest) if (s[i]) siteOrder.push(s[i]);
  return { id: EGRESS_SOURCE_ID, label: EGRESS_SOURCE_LABEL, text: lines.join('\n'), sites: siteOrder };
}

/** A snippet of each site's lines, from the commit's blob, marked with the source id. */
function siteSnippets(db, commitSha, sites, sourceId = EGRESS_SOURCE_ID) {
  const stmt = db.prepare(
    `SELECT t.blob_sha AS blobSha, c.content FROM raw_tree_entry t
     JOIN raw_blob_content c ON c.blob_sha = t.blob_sha WHERE t.commit_sha = ? AND t.path = ?`,
  );
  const blobs = new Map();
  const ranges = [];
  for (const s of sites) {
    if (ranges.length >= MAX_SITE_SNIPPETS) break;
    if (!blobs.has(s.path)) {
      const row = stmt.get(commitSha, s.path);
      blobs.set(s.path, row ? { blobSha: row.blobSha, lines: splitLines(row.content ?? '') } : null);
    }
    const blob = blobs.get(s.path);
    if (!blob || !blob.lines.length) continue;
    const line = Math.min(Math.max(1, s.line), blob.lines.length);
    const last = Math.min(Math.max(line, Number.isInteger(s.endLine) ? s.endLine : line), blob.lines.length);
    const start = Math.max(1, line - SITE_CONTEXT_LINES);
    const end = Math.min(blob.lines.length, last + SITE_CONTEXT_LINES);
    // Overlapping sites in one file share a snippet.
    const same = ranges.find((r) => r.path === s.path && start <= r.endLine + 1 && r.startLine <= end + 1);
    if (same) {
      same.startLine = Math.min(same.startLine, start);
      same.endLine = Math.max(same.endLine, end);
    } else ranges.push({ path: s.path, blobSha: blob.blobSha, startLine: start, endLine: end });
  }
  return ranges.map((r) => ({
    ...r,
    text: blobs.get(r.path).lines.slice(r.startLine - 1, r.endLine).join('\n'),
    source: sourceId,
  }));
}

function egressSource(db, { commitSha, allowlist, tokenBudget }) {
  const inv = egressInventoryContext(db, { commitSha, allowlist });
  if (!inv) return null;
  const textTokens = SNIPPET_OVERHEAD_TOKENS + estimateTokens(inv.label) + estimateTokens(inv.text);
  const room = Math.max(0, tokenBudget - textTokens);
  const { snippets, tokensUsed } = room > 0 ? applyBudget(siteSnippets(db, commitSha, inv.sites), room) : { snippets: [], tokensUsed: 0 };
  return { source: { id: inv.id, label: inv.label, text: inv.text }, snippets, tokensUsed: textTokens + tokensUsed };
}

// --- anti-patterns (XLAP-030) --------------------------------------------------------------

export const ANTIPATTERN_SOURCE_ID = 'antipatterns';
export const ANTIPATTERN_SOURCE_LABEL = 'Anti-pattern findings';
/** Finding lines listed; the rest are counted in one closing line. */
export const MAX_ANTIPATTERN_LINES = 40;

const ANTIPATTERN_PATTERNS = [
  /\banti[- ]?patterns?\b/i,
  /\b(swallow(ed|s|ing)?|empty|silent(ly)?)\s+(exceptions?|errors?|catch(es)?|rescues?|except)\b/i,
  /\b(exceptions?|errors?)\s+(are\s+|get\s+|being\s+)?(swallowed|ignored|silenced)\b/i,
  /\b(floating|unawaited|un-awaited|dangling)\s+promises?\b/i,
  /\bnot\s+awaited\b/i,
  /\bblocking\s+(calls?|i\/?o)\b/i,
  /\bdismiss(ed|al|als)?\b.*\bfindings?\b|\bfindings?\b.*\bdismiss(ed|al|als)?\b/i,
  /\bnoise budget\b/i,
  /\bbad\s+practices?\b/i,
];

/** Whether a question asks about anti-patterns (or a rule's subject). */
export function isAntipatternQuestion(question) {
  const q = typeof question === 'string' ? question : '';
  return ANTIPATTERN_PATTERNS.some((re) => re.test(q));
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The reach chip's words, as the panel shows them. */
function reachText(f) {
  const n = Number(f.entryPointsReached) || 0;
  if (n <= 0 || f.reach === 'none') return 'no production entry point reaches it';
  const eps = plural(n, 'entry point');
  return f.reach === 'import' ? `reached by import from ${eps}` : `reached from ${eps}`;
}

function antipatternLine(f) {
  const loc = f.endLine > f.startLine ? `${f.path}:${f.startLine}-${f.endLine}` : `${f.path}:${f.startLine}`;
  const parts = [`[${f.severity}, ${f.maturity}] ${f.ruleId}`, loc, f.message ?? 'no rule message', reachText(f)];
  if (f.noiseBudget) {
    parts.push(`over its noise budget of ${f.noiseBudget.budget}: one row for ${f.noiseBudget.findings} findings (${f.noiseBudget.hidden} more hidden)`);
  }
  if (f.fix) parts.push(`fix: ${f.fix}`);
  return `- ${parts.join(' · ')}`;
}

/**
 * The commit's anti-pattern findings as the Code Quality panel shows them
 * (warning and default maturity, not suppressed, not dismissed), as prompt
 * text plus their locations. Null when the database has no anti-pattern
 * tables.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string}} opts
 * @returns {null | {id: string, label: string, text: string, count: number,
 *   sites: Array<{path: string, line: number, endLine: number}>}}
 *   count is the panel's row count (a rule over its noise budget is one row).
 */
export function antipatternContext(db, { commitSha } = {}) {
  let stats;
  let list;
  try {
    // No includeAudit: `audit` findings are never sent (FR-214).
    stats = getAntipatternStats(db, commitSha);
    list = getAntipatternFindings(db, commitSha, { limit: MAX_ANTIPATTERN_LINES });
  } catch {
    return null; // no anti-pattern tables in this database
  }
  const base = { id: ANTIPATTERN_SOURCE_ID, label: ANTIPATTERN_SOURCE_LABEL, count: stats.total };
  if (stats.total === 0) {
    const { functions, rules } = stats.checked;
    return {
      ...base,
      text: `No anti-pattern findings. ${antipatternCheckedText({ functions, rules, findings: 0 })}`,
      sites: [],
    };
  }
  const lines = [
    `${plural(stats.total, 'anti-pattern finding')} shown on Code Quality, most consequential first ` +
      `(${stats.byMaturity.default} at default maturity, which the quality score counts; ` +
      `${stats.byMaturity.warning} at warning maturity, shown but not scored). ` +
      `${stats.reached} reached from production entry points; ${stats.bySeverity.error ?? 0} error, ${stats.bySeverity.warning ?? 0} warning.`,
  ];
  if (stats.noiseBudgetRules > 0) lines.push(`${plural(stats.noiseBudgetRules, 'rule')} over the noise budget, each shown as one row.`);
  if (stats.dismissed > 0) lines.push(`${plural(stats.dismissed, 'finding')} dismissed by the user ("not a problem" or "intended") and left out.`);
  for (const f of list.findings) lines.push(antipatternLine(f));
  if (stats.total > list.findings.length) lines.push(`- and ${stats.total - list.findings.length} more findings`);
  lines.push('A rule reports nothing when it cannot resolve a call, so this is not a full list of problems.');
  const sites = list.findings.map((f) => ({ path: f.path, line: f.startLine, endLine: f.endLine }));
  return { ...base, text: lines.join('\n'), sites };
}

function antipatternSource(db, { commitSha, tokenBudget }) {
  const ctx = antipatternContext(db, { commitSha });
  if (!ctx) return null;
  const textTokens = SNIPPET_OVERHEAD_TOKENS + estimateTokens(ctx.label) + estimateTokens(ctx.text);
  const room = Math.max(0, tokenBudget - textTokens);
  const { snippets, tokensUsed } =
    room > 0 ? applyBudget(siteSnippets(db, commitSha, ctx.sites, ANTIPATTERN_SOURCE_ID), room) : { snippets: [], tokensUsed: 0 };
  return { source: { id: ctx.id, label: ctx.label, text: ctx.text }, snippets, tokensUsed: textTokens + tokensUsed };
}

// --- duplication (DUPHL-004) ---------------------------------------------------------------

export const DUPLICATION_SOURCE_ID = 'duplication';
export const DUPLICATION_SOURCE_LABEL = 'Duplication summary';

const DUPLICATION_PATTERNS = [
  /\bduplicat(e|es|ed|ion|ions|ing)\b/i,
  /\bcopy[- ]?(and[- ])?past(e|ed|es|ing)\b/i,
  /\b(code\s+clones?|clones)\b/i,
  /\brepeated\s+code\b/i,
];

/** Whether a question asks about duplicated code. */
export function isDuplicationQuestion(question) {
  const q = typeof question === 'string' ? question : '';
  return DUPLICATION_PATTERNS.some((re) => re.test(q));
}

const sharePct = (share) => `${Math.round((Number.isFinite(share) ? share : 0) * 100)}%`;

/**
 * The commit's duplication coverage as prompt text, in the report's wording.
 * Null when the database has no duplication tables.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string}} opts
 * @returns {null | {id: string, label: string, text: string}}
 */
export function duplicationContext(db, { commitSha } = {}) {
  let d;
  try {
    d = getDuplicationCoverage(db, commitSha);
  } catch {
    return null; // no duplication tables in this database
  }
  const base = { id: DUPLICATION_SOURCE_ID, label: DUPLICATION_SOURCE_LABEL };
  if (!d.available) return { ...base, text: `Duplication: ${duplicationUnavailableText(d)}` };
  const lines = [
    `Duplication: ${plural(d.clusters, 'verified duplicate group')}, ${plural(d.instances, 'copy', 'copies')}; ` +
      `${d.duplicatedLines} of ${d.totalLines} eligible lines are duplicated (${duplicationShareText(d, sharePct(d.share))}), tests included.`,
  ];
  if (isDuplicationLowerBound(d)) lines.push(duplicationIncompleteText(d));
  return { ...base, text: lines.join('\n') };
}

function duplicationSource(db, { commitSha }) {
  const ctx = duplicationContext(db, { commitSha });
  if (!ctx) return null;
  const tokensUsed = SNIPPET_OVERHEAD_TOKENS + estimateTokens(ctx.label) + estimateTokens(ctx.text);
  return { source: ctx, snippets: [], tokensUsed };
}

/** The registered sources, tried in order. */
export const ASK_CONTEXT_SOURCES = Object.freeze([
  Object.freeze({ id: EGRESS_SOURCE_ID, label: EGRESS_SOURCE_LABEL, matches: isEgressQuestion, build: egressSource }),
  Object.freeze({ id: ANTIPATTERN_SOURCE_ID, label: ANTIPATTERN_SOURCE_LABEL, matches: isAntipatternQuestion, build: antipatternSource }),
  Object.freeze({ id: DUPLICATION_SOURCE_ID, label: DUPLICATION_SOURCE_LABEL, matches: isDuplicationQuestion, build: duplicationSource }),
]);

/**
 * The context sources for a question: their prompt text and their snippets,
 * within SOURCE_BUDGET_SHARE of the snippet budget.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{question: string, commitSha: string, tokenBudget: number, allowlist?: Array<{kind: string, value: string}>}} opts
 * @returns {{sources: Array<{id: string, label: string, text: string}>, snippets: object[], tokensUsed: number}}
 */
export function gatherAskContext(db, { question, commitSha, tokenBudget, allowlist = [] } = {}) {
  const out = { sources: [], snippets: [], tokensUsed: 0 };
  let room = Math.floor((Number.isFinite(tokenBudget) ? tokenBudget : 0) * SOURCE_BUDGET_SHARE);
  for (const src of ASK_CONTEXT_SOURCES) {
    if (room <= 0 || !src.matches(question)) continue;
    const r = src.build(db, { commitSha, allowlist, tokenBudget: room });
    if (!r || r.tokensUsed > room) continue;
    out.sources.push(r.source);
    out.snippets.push(...r.snippets);
    out.tokensUsed += r.tokensUsed;
    room -= r.tokensUsed;
  }
  return out;
}
