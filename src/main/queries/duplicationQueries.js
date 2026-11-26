// Verified duplication queries (DUPACC-005, FR-043, FR-047). Read-only over
// one commit's stored analysis: metric_duplication_analysis (algorithm
// version, completeness, counters), metric_duplication_cluster / _instance
// (shared token size, token and offset spans) and metric_duplication_evidence
// (anchor/member pairs with their verified match kind), plus raw_blob_content
// and raw_duplication_token for pair evidence. Nothing is verified here: the
// worker verified every group before storing it, so opening the view never
// retokenizes or compares source.
//
// Semantics (the definitions travel in the DTOs as DUPLICATION_DEFINITIONS):
//   - Only an analysis recorded by the current DUPLICATION_VERSION is shown.
//     Legacy rows, another version or an 'unavailable' analysis answer
//     `available: false, reason: 'reanalysis_required'` and no groups.
//   - A group's match kind is its weakest member evidence (exact <
//     structural < changed_literal). No token-overlap (Dice) score exists.
//   - An instance whose stored source is missing (no tree entry or no
//     raw_blob_content row) is unavailable evidence, and so is its group:
//     `kind: 'unavailable'`, never exact, even when every source is missing.
//     `verifiedMatchKind` keeps what the worker stored.
//   - Groups rank by duplicatedTokens = shared tokens × (instances − 1), then
//     shared tokens, instance count and group id. Lists report total,
//     returned, the limit applied and whether it capped the list.
//   - Coverage: lines of verified instance spans (first to last matched
//     token), unioned once per path, over the physical lines of the eligible
//     files. Both sides use the detection eligibility policy
//     (src/shared/duplication/eligibility.js); tests are included.
//   - Pair evidence comes from the stored blobs of the analysed commit (by
//     blob SHA), never the working tree, and is bounded by maxTokens/maxChars.
//
// Caches: per database connection, results and blob sources are kept until
// the data can have changed. Every call compares the connection's
// `PRAGMA data_version` (commits by other connections, i.e. the worker's
// reanalysis) and total_changes() (its own writes); invalidateDuplicationCaches()
// drops everything explicitly (main calls it when a run completes).
import {
  DUPLICATION_VERSION,
  DUPLICATION_DEFINITIONS,
  MATCH_KIND_ORDER,
  queryEnvelope,
} from '../../shared/duplication/contract.js';
import { eligibleScope } from '../../shared/duplication/eligibility.js';
import { DEFAULT_QUALITY_LIMIT, MAX_QUALITY_LIMIT, clampLimit } from './qualityLimits.js';

/** Pair evidence caps: tokens (and listed identifier / literal changes) and characters of source per side. */
export const DEFAULT_EVIDENCE_TOKENS = 500;
export const MAX_EVIDENCE_TOKENS = 5000;
export const DEFAULT_EVIDENCE_CHARS = 20_000;
export const MAX_EVIDENCE_CHARS = 200_000;

/** Bounds of the per-connection caches. */
const MAX_CACHED_RESULTS = 64;
const MAX_CACHED_SOURCE_CHARS = 16_000_000;

// --- caches ----------------------------------------------------------------------------

const states = new WeakMap();
let generation = 0;

/** Drops every cached duplication result and source (e.g. when an analysis run completes). */
export function invalidateDuplicationCaches() {
  generation++;
}

function stampOf(db) {
  try {
    const version = db.pragma('data_version', { simple: true });
    const changes = db.prepare('SELECT total_changes() AS n').get().n;
    return `${generation}|${version}|${changes}`;
  } catch {
    return null; // not a better-sqlite3 connection: never cache
  }
}

function stateOf(db) {
  const stamp = stampOf(db);
  let s = states.get(db);
  if (!s || stamp === null || s.stamp !== stamp) {
    s = { stamp, results: new Map(), sources: new Map(), sourceChars: 0, present: new Map() };
    if (stamp !== null) states.set(db, s);
  }
  return s;
}

function cached(state, key, compute) {
  if (state.results.has(key)) return state.results.get(key);
  const value = compute();
  if (state.stamp !== null) {
    if (state.results.size >= MAX_CACHED_RESULTS) state.results.delete(state.results.keys().next().value);
    state.results.set(key, value);
  }
  return value;
}

/** Whether a blob's content is stored (index lookup; the content is not read). */
function hasSource(db, state, blobSha) {
  if (blobSha == null) return false;
  if (state.sources.has(blobSha)) return state.sources.get(blobSha) !== null;
  if (!state.present.has(blobSha)) {
    state.present.set(blobSha, db.prepare('SELECT 1 AS ok FROM raw_blob_content WHERE blob_sha = ?').get(blobSha) !== undefined);
  }
  return state.present.get(blobSha);
}

/** A blob's stored content, read once per connection state (LRU, bounded by characters); null when not stored. */
function sourceOf(db, state, blobSha) {
  if (blobSha == null) return null;
  if (state.sources.has(blobSha)) {
    const hit = state.sources.get(blobSha);
    state.sources.delete(blobSha);
    state.sources.set(blobSha, hit);
    return hit;
  }
  const content = db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?').get(blobSha)?.content ?? null;
  state.sources.set(blobSha, content);
  state.sourceChars += content?.length ?? 0;
  while (state.sourceChars > MAX_CACHED_SOURCE_CHARS && state.sources.size > 1) {
    const [oldest, text] = state.sources.entries().next().value;
    state.sources.delete(oldest);
    state.sourceChars -= text?.length ?? 0;
  }
  return content;
}

// --- analysis envelope -----------------------------------------------------------------

function analysisOf(db, commitSha) {
  return db.prepare('SELECT * FROM metric_duplication_analysis WHERE commit_sha = ?').get(commitSha) ?? null;
}

const isCurrent = (analysis) => analysis?.algorithm_version === DUPLICATION_VERSION && ['complete', 'incomplete'].includes(analysis.status);

const weakest = (kinds) => kinds.reduce((w, k) => (MATCH_KIND_ORDER.indexOf(k) > MATCH_KIND_ORDER.indexOf(w) ? k : w), MATCH_KIND_ORDER[0]);

const verifiedSpan = (r) =>
  Number.isInteger(r.start_token) && r.start_token >= 0 && Number.isInteger(r.end_token) && r.end_token > r.start_token &&
  Number.isInteger(r.start_line) && r.start_line >= 1 && Number.isInteger(r.end_line) && r.end_line >= r.start_line;

// --- groups ----------------------------------------------------------------------------

/**
 * Verified duplication groups, ranked (see the header), each with its
 * instances: path, role (anchor / member), the member's evidence id and
 * stored match kind, blob, token / offset / line spans and source
 * availability. The envelope carries the algorithm version, completeness
 * (status, incomplete, reason, candidate / verified / skipped counters),
 * total / returned / capped with the limit applied, and the definitions.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{limit?: number}} [options]  groups returned (default DEFAULT_QUALITY_LIMIT, at most MAX_QUALITY_LIMIT)
 */
export function getDuplication(db, commitSha, options = {}) {
  const limit = clampLimit(options.limit);
  const state = stateOf(db);
  return cached(state, `groups|${commitSha}|${limit}`, () => computeGroups(db, state, commitSha, limit));
}

function computeGroups(db, state, commitSha, limit) {
  const analysis = analysisOf(db, commitSha);
  let total = 0;
  let clusters = [];
  if (isCurrent(analysis)) {
    total = db
      .prepare('SELECT COUNT(*) AS n FROM metric_duplication_cluster WHERE commit_sha = ? AND algorithm_version = ?')
      .get(commitSha, DUPLICATION_VERSION).n;
    const rows = db
      .prepare(
        `SELECT cluster_id, shared_tokens, line_count, instance_count FROM metric_duplication_cluster
         WHERE commit_sha = ? AND algorithm_version = ?
         ORDER BY shared_tokens * (instance_count - 1) DESC, shared_tokens DESC, instance_count DESC, cluster_id
         LIMIT ?`,
      )
      .all(commitSha, DUPLICATION_VERSION, limit);
    const instancesOf = db.prepare(
      `SELECT i.path, i.start_line, i.end_line, i.start_token, i.end_token, i.start_offset, i.end_offset, e.blob_sha AS tree_blob
       FROM metric_duplication_instance i
       LEFT JOIN raw_tree_entry e ON e.commit_sha = i.commit_sha AND e.path = i.path
       WHERE i.commit_sha = ? AND i.cluster_id = ?
       ORDER BY i.path, i.start_token, i.start_line`,
    );
    const evidenceOf = db.prepare(
      `SELECT evidence_id, anchor_path, member_path, anchor_blob, member_blob, anchor_start, member_start, match_kind
       FROM metric_duplication_evidence
       WHERE commit_sha = ? AND cluster_id = ? AND algorithm_version = ?
       ORDER BY evidence_id`,
    );
    clusters = rows.map((c, k) => group(db, state, c, k + 1, instancesOf.all(commitSha, c.cluster_id), evidenceOf.all(commitSha, c.cluster_id, DUPLICATION_VERSION)));
  }
  const envelope = queryEnvelope(analysis, total, clusters);
  return {
    commitSha,
    ...envelope,
    status: envelope.available ? analysis.status : null,
    limit,
    maxLimit: MAX_QUALITY_LIMIT,
    definitions: DUPLICATION_DEFINITIONS,
  };
}

function group(db, state, c, rank, rows, evidence) {
  const at = (p, token) => `${p}\u0000${token}`;
  const anchors = new Map(evidence.map((e) => [at(e.anchor_path, e.anchor_start), e]));
  const members = new Map(evidence.map((e) => [at(e.member_path, e.member_start), e]));
  let missingSourceCount = 0;
  let unmatched = 0;
  const instances = rows.map((r) => {
    const key = at(r.path, r.start_token);
    const member = members.get(key);
    const anchor = member ? null : anchors.get(key);
    const blobSha = member?.member_blob ?? anchor?.anchor_blob ?? r.tree_blob ?? null;
    const source = r.tree_blob != null && hasSource(db, state, blobSha) ? 'available' : 'unavailable';
    if (source === 'unavailable') missingSourceCount++;
    if (!member && !anchor) unmatched++;
    return {
      path: r.path,
      role: member ? 'member' : anchor ? 'anchor' : null,
      evidenceId: member?.evidence_id ?? null,
      matchKind: member?.match_kind ?? null,
      blobSha,
      startLine: r.start_line,
      endLine: r.end_line,
      lines: r.end_line - r.start_line + 1,
      startToken: r.start_token,
      endToken: r.end_token,
      startOffset: r.start_offset,
      endOffset: r.end_offset,
      tokenCount: verifiedSpan(r) ? r.end_token - r.start_token : 0,
      source,
    };
  });
  const verifiedMatchKind = evidence.length && !unmatched ? weakest(evidence.map((e) => e.match_kind)) : null;
  const evidenceStatus = verifiedMatchKind && missingSourceCount === 0 ? 'available' : 'unavailable';
  return {
    clusterId: c.cluster_id,
    rank,
    kind: evidenceStatus === 'available' ? verifiedMatchKind : 'unavailable',
    verifiedMatchKind,
    evidenceStatus,
    missingSourceCount,
    sharedTokens: c.shared_tokens,
    tokenCount: c.shared_tokens,
    duplicatedTokens: c.shared_tokens * Math.max(0, c.instance_count - 1),
    lineCount: c.line_count,
    instanceCount: c.instance_count,
    instances,
  };
}

// --- coverage --------------------------------------------------------------------------

/**
 * Duplicated-line coverage of a commit (see the header): groups and instances
 * of the current analysis, duplicatedLines (verified spans, once per path) of
 * totalLines (physical lines of eligible files) and their share, the eligible
 * file count, instances left out of the numerator (outside the eligibility
 * policy, without a verified token span, or past their file's end) and the
 * percentage definition. Before a current analysis the numerator is zero and
 * `available` is false.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 */
export function getDuplicationCoverage(db, commitSha) {
  const state = stateOf(db);
  return cached(state, `coverage|${commitSha}`, () => computeCoverage(db, commitSha));
}

function computeCoverage(db, commitSha) {
  const analysis = analysisOf(db, commitSha);
  const available = isCurrent(analysis);
  const scope = eligibleScope(db, commitSha);
  let clusters = 0;
  let instances = 0;
  let outOfScopeInstances = 0;
  let duplicatedLines = 0;
  if (available) {
    const dup = db
      .prepare(
        `SELECT COUNT(*) AS clusters, COALESCE(SUM(instance_count), 0) AS instances
         FROM metric_duplication_cluster WHERE commit_sha = ? AND algorithm_version = ?`,
      )
      .get(commitSha, DUPLICATION_VERSION);
    clusters = dup.clusters;
    instances = dup.instances;
    const spans = new Map();
    for (const r of db
      .prepare(
        `SELECT i.path, i.start_line, i.end_line, i.start_token, i.end_token
         FROM metric_duplication_instance i
         JOIN metric_duplication_cluster c ON c.commit_sha = i.commit_sha AND c.cluster_id = i.cluster_id
         WHERE i.commit_sha = ? AND c.algorithm_version = ?`,
      )
      .iterate(commitSha, DUPLICATION_VERSION)) {
      const fileLines = scope.lines.get(r.path);
      if (fileLines === undefined || !verifiedSpan(r) || r.end_line > fileLines) {
        outOfScopeInstances++;
        continue;
      }
      let list = spans.get(r.path);
      if (!list) spans.set(r.path, (list = []));
      list.push([r.start_line, r.end_line]);
    }
    for (const list of spans.values()) {
      list.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
      let [s, e] = list[0];
      for (const [s2, e2] of list.slice(1)) {
        if (s2 <= e) e = Math.max(e, e2);
        else {
          duplicatedLines += e - s + 1;
          [s, e] = [s2, e2];
        }
      }
      duplicatedLines += e - s + 1;
    }
  }
  return {
    commitSha,
    available,
    algorithmVersion: available ? DUPLICATION_VERSION : null,
    incomplete: !available || analysis.status !== 'complete',
    reason: available ? analysis.reason ?? null : 'reanalysis_required',
    clusters,
    instances,
    duplicatedLines,
    totalLines: scope.eligibleLines,
    share: scope.eligibleLines > 0 ? duplicatedLines / scope.eligibleLines : 0,
    eligibleFiles: scope.eligibleFiles,
    outOfScopeInstances,
    includesTests: DUPLICATION_DEFINITIONS.includesTests,
    definition: DUPLICATION_DEFINITIONS.percentage,
  };
}

// --- pair evidence ---------------------------------------------------------------------

const positiveInt = (v) => Number.isInteger(v) && v > 0;
const cap = (value, dflt, max) => {
  const n = Number(value);
  if (value === undefined || value === null || !Number.isFinite(n)) return dflt;
  return Math.min(max, Math.max(1, Math.floor(n)));
};

/**
 * A pair-evidence request as the query takes it (the IPC handler's guard):
 * clusterId a positive integer; evidenceId a positive integer or null (the
 * group's first pair); maxTokens / maxChars clamped to their caps.
 * @throws {TypeError} on a missing or malformed id
 */
export function normalizeEvidenceRequest(request) {
  const { clusterId, evidenceId = null, maxTokens, maxChars } = request ?? {};
  if (!positiveInt(clusterId)) throw new TypeError('clusterId must be a positive integer');
  if (evidenceId !== null && !positiveInt(evidenceId)) throw new TypeError('evidenceId must be a positive integer');
  return {
    clusterId,
    evidenceId,
    maxTokens: cap(maxTokens, DEFAULT_EVIDENCE_TOKENS, MAX_EVIDENCE_TOKENS),
    maxChars: cap(maxChars, DEFAULT_EVIDENCE_CHARS, MAX_EVIDENCE_CHARS),
  };
}

/**
 * One anchor/member pair of a group, for side-by-side review: each side's
 * path, blob, spans and a bounded source window (from the start of the first
 * matched line, at most maxChars) with the matched region's offsets in it;
 * the stored match kind (and `kind`, unavailable when a side's source is
 * missing); identifier renames and literal changes (at most maxTokens each)
 * and the aligned token pairs (at most maxTokens) with what changed. All from
 * the stored analysis; nothing is re-verified.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {{clusterId: number, evidenceId?: number|null, maxTokens?: number, maxChars?: number}} request
 */
export function getDuplicationEvidence(db, commitSha, request) {
  const req = normalizeEvidenceRequest(request);
  const state = stateOf(db);
  return cached(state, `evidence|${commitSha}|${req.clusterId}|${req.evidenceId}|${req.maxTokens}|${req.maxChars}`, () =>
    computeEvidence(db, state, commitSha, req),
  );
}

function computeEvidence(db, state, commitSha, req) {
  const analysis = analysisOf(db, commitSha);
  const caps = { maxTokens: req.maxTokens, maxChars: req.maxChars };
  const base = { commitSha, clusterId: req.clusterId, evidenceId: req.evidenceId, caps };
  if (!isCurrent(analysis)) {
    return { ...base, available: false, algorithmVersion: null, reason: 'reanalysis_required', found: false };
  }
  const head = { ...base, available: true, algorithmVersion: DUPLICATION_VERSION, reason: analysis.reason ?? null };
  const e = db
    .prepare(
      `SELECT e.* FROM metric_duplication_evidence e
       JOIN metric_duplication_cluster c ON c.commit_sha = e.commit_sha AND c.cluster_id = e.cluster_id
       WHERE e.commit_sha = ? AND e.cluster_id = ? AND c.algorithm_version = ? AND e.algorithm_version = ?
         AND (? IS NULL OR e.evidence_id = ?)
       ORDER BY e.evidence_id LIMIT 1`,
    )
    .get(commitSha, req.clusterId, DUPLICATION_VERSION, DUPLICATION_VERSION, req.evidenceId, req.evidenceId);
  if (!e) return { ...head, found: false };

  const tokensOf = db.prepare(
    `SELECT token_index, kind, text, start_offset, end_offset, start_line, end_line FROM raw_duplication_token
     WHERE blob_sha = ? AND algorithm_version = ? AND token_index >= ? AND token_index < ?
     ORDER BY token_index`,
  );
  const instanceOf = db.prepare(
    `SELECT start_line, end_line, start_offset, end_offset FROM metric_duplication_instance
     WHERE commit_sha = ? AND cluster_id = ? AND path = ? AND start_token = ?`,
  );
  const returned = Math.min(e.shared_tokens, req.maxTokens);
  const side = (path, blobSha, start) => {
    const tokens = tokensOf.all(blobSha, e.algorithm_version, start, start + returned);
    const inst = instanceOf.get(commitSha, req.clusterId, path, start);
    const startOffset = inst?.start_offset ?? tokens[0]?.start_offset ?? null;
    const endOffset = inst?.end_offset ?? null;
    const span = {
      path,
      blobSha,
      startToken: start,
      endToken: start + e.shared_tokens,
      startOffset,
      endOffset,
      startLine: inst?.start_line ?? tokens[0]?.start_line ?? null,
      endLine: inst?.end_line ?? null,
    };
    return { span: { ...span, ...sourceWindow(sourceOf(db, state, blobSha), span, req.maxChars) }, tokens };
  };
  const a = side(e.anchor_path, e.anchor_blob, e.anchor_start);
  const m = side(e.member_path, e.member_blob, e.member_start);

  const tokensComplete = a.tokens.length === returned && m.tokens.length === returned;
  const pairs = tokensComplete
    ? a.tokens.map((x, i) => {
        const y = m.tokens[i];
        const change = x.text === y.text ? 'same' : x.kind === y.kind && x.kind === 'identifier' ? 'identifier' : x.kind === y.kind && x.kind === 'literal' ? 'literal' : 'different';
        const tok = (t) => ({ text: t.text, kind: t.kind, startOffset: t.start_offset, endOffset: t.end_offset });
        return { index: i, anchor: tok(x), member: tok(y), change };
      })
    : [];

  const renames = Object.entries(parseJson(e.identifier_map, {}))
    .filter(([from, to]) => from !== to)
    .map(([from, to]) => ({ from, to: String(to) }))
    .sort((x, y) => (x.from < y.from ? -1 : x.from > y.from ? 1 : 0));
  const literals = parseJson(e.literal_changes, []);
  const listed = (items) => {
    const list = Array.isArray(items) ? items : [];
    return { total: list.length, returned: Math.min(list.length, req.maxTokens), capped: list.length > req.maxTokens, items: list.slice(0, req.maxTokens) };
  };
  const bothSources = a.span.source === 'available' && m.span.source === 'available';
  return {
    ...head,
    found: true,
    evidenceId: e.evidence_id,
    matchKind: e.match_kind,
    kind: bothSources ? e.match_kind : 'unavailable',
    definition: DUPLICATION_DEFINITIONS.matchKinds[bothSources ? e.match_kind : 'unavailable'],
    sharedTokens: e.shared_tokens,
    anchor: a.span,
    member: m.span,
    identifierChanges: listed(renames),
    literalChanges: listed(literals),
    tokens: {
      status: tokensComplete ? 'available' : 'unavailable',
      total: e.shared_tokens,
      returned: pairs.length,
      capped: tokensComplete && pairs.length < e.shared_tokens,
      pairs,
    },
  };
}

function parseJson(text, fallback) {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
}

/**
 * The bounded source window of one side: from the start of the first matched
 * line to the end of the last (at most maxChars), with the matched region at
 * [matchStart, matchEnd) inside it. Unavailable when the content is not
 * stored or the stored offsets do not fit it.
 */
function sourceWindow(content, span, maxChars) {
  const none = { source: 'unavailable', text: null, textStartLine: null, textStartOffset: null, matchStart: null, matchEnd: null, textTruncated: false };
  const { startOffset: s, endOffset: e } = span;
  if (content == null || !Number.isInteger(s) || !Number.isInteger(e) || s < 0 || e <= s || e > content.length) return none;
  const lineStart = content.lastIndexOf('\n', s - 1) + 1;
  const nl = content.indexOf('\n', e);
  const lineEnd = nl === -1 ? content.length : nl;
  const windowEnd = Math.min(lineEnd, lineStart + maxChars);
  return {
    source: 'available',
    text: content.slice(lineStart, windowEnd),
    textStartLine: span.startLine,
    textStartOffset: lineStart,
    matchStart: Math.min(s, windowEnd) - lineStart,
    matchEnd: Math.min(e, windowEnd) - lineStart,
    textTruncated: windowEnd < lineEnd,
  };
}

export { DEFAULT_QUALITY_LIMIT, MAX_QUALITY_LIMIT };
