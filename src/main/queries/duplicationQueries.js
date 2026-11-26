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
//   - Reference similarity (AD_HOC-001): every instance is scored against
//     the group's displayed reference (the anchor of its evidence) from its
//     own stored evidence row, by order-sensitive comparison of the stored
//     tokens of the common region (DUPLICATION_DEFINITIONS.referenceSimilarity,
//     contract.js referenceSimilarity). No evidence row against the reference
//     (an overlap chain), missing source or tokens, or tokens that contradict
//     the stored match kind are `unavailable` and never qualify.
//   - `minSimilarity` (percent, tenths; absent or 0 = no filter) filters the
//     full scored set before the limit: only copies meeting it (unrounded,
//     inclusive) are shown, groups below MIN_MATCHED_TOKENS, without an
//     available reference or with fewer than two qualifying copies are
//     omitted, and the kept groups rank again by their shown copies. `filter`
//     reports matching / total groups and what was left out. Coverage and the
//     stat strip stay unfiltered.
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
  MIN_MATCHED_TOKENS,
  groupMatchKind,
  meetsMinSimilarity,
  normalizeMinSimilarity,
  queryEnvelope,
  referenceSimilarity,
} from '../../shared/duplication/contract.js';
import { computeDuplicationCoverage, duplicationAnalysisOf, isCurrentAnalysis, verifiedSpan } from '../../shared/duplication/coverage.js';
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

// Shared with the report providers (DUPACC-006): src/shared/duplication/coverage.js.
const analysisOf = duplicationAnalysisOf;
const isCurrent = isCurrentAnalysis;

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
  const minSimilarity = normalizeMinSimilarity(options.minSimilarity);
  const state = stateOf(db);
  return cached(state, `groups|${commitSha}|${limit}|${minSimilarity}`, () => {
    const analysis = analysisOf(db, commitSha);
    const all = isCurrent(analysis) ? cached(state, `scored|${commitSha}`, () => scoreGroups(db, state, commitSha)) : [];
    const { clusters, total, filter } = minSimilarity === null ? unfiltered(all, limit) : filtered(all, minSimilarity, limit);
    const envelope = queryEnvelope(analysis, total, clusters);
    return {
      commitSha,
      ...envelope,
      status: envelope.available ? analysis.status : null,
      limit,
      maxLimit: MAX_QUALITY_LIMIT,
      filter: { ...filter, totalGroups: envelope.available ? all.length : 0, matchingGroups: envelope.available ? filter.matchingGroups : 0 },
      definitions: DUPLICATION_DEFINITIONS,
    };
  });
}

const RANK = (x, y) =>
  y.duplicatedTokens - x.duplicatedTokens || y.sharedTokens - x.sharedTokens || y.instanceCount - x.instanceCount || x.clusterId - y.clusterId;

/** No similarity filter: every stored group in the stored ranking, as before AD_HOC-001. */
function unfiltered(all, limit) {
  const clusters = all.slice(0, limit).map((g, k) => ({ ...g, rank: k + 1 }));
  return {
    clusters,
    total: all.length,
    filter: { minSimilarity: null, active: false, minMatchedTokens: MIN_MATCHED_TOKENS, matchingGroups: all.length, excluded: { belowThreshold: 0, unavailable: 0, belowMinTokens: 0 } },
  };
}

/**
 * The minimum-similarity filter over the full scored set, before the limit:
 * each group keeps its reference and the copies whose own similarity to it
 * meets the threshold (unrounded, inclusive); a group needs the minimum
 * matched-token size, an available reference and two qualifying copies.
 * Kept groups are ranked again by their shown copies.
 */
function filtered(all, minSimilarity, limit) {
  const excluded = { belowThreshold: 0, unavailable: 0, belowMinTokens: 0 };
  const kept = [];
  for (const g of all) {
    if (g.sharedTokens < MIN_MATCHED_TOKENS) {
      excluded.belowMinTokens++;
      continue;
    }
    const ref = g.instances.find((i) => i.referenceSimilarity.status === 'reference');
    const copies = g.instances.filter((i) => i !== ref);
    const qualifying = ref
      ? copies.filter((i) => i.referenceSimilarity.status === 'available' && meetsMinSimilarity(i.referenceSimilarity.identical, i.referenceSimilarity.compared, minSimilarity))
      : [];
    if (!qualifying.length) {
      if (ref && copies.some((i) => i.referenceSimilarity.status === 'available')) excluded.belowThreshold++;
      else excluded.unavailable++;
      continue;
    }
    const shown = new Set([ref, ...qualifying]);
    const instances = g.instances.filter((i) => shown.has(i));
    const kind = groupMatchKind(qualifying.map((i) => i.matchKind));
    kept.push({
      ...g,
      kind: kind.kind,
      verifiedMatchKind: kind.verifiedMatchKind,
      evidenceStatus: kind.evidenceStatus,
      missingSourceCount: 0,
      duplicatedTokens: g.sharedTokens * qualifying.length,
      instanceCount: instances.length,
      excludedInstanceCount: g.instances.length - instances.length,
      minReferenceSimilarity: Math.min(...qualifying.map((i) => i.referenceSimilarity.percent)),
      instances,
    });
  }
  kept.sort(RANK);
  return {
    clusters: kept.slice(0, limit).map((g, k) => ({ ...g, rank: k + 1 })),
    total: kept.length,
    filter: { minSimilarity, active: true, minMatchedTokens: MIN_MATCHED_TOKENS, matchingGroups: kept.length, excluded },
  };
}

/** Every stored group of the commit in the stored ranking, each instance scored against the displayed reference. */
function scoreGroups(db, state, commitSha) {
  const rows = db
    .prepare(
      `SELECT cluster_id, shared_tokens, line_count, instance_count FROM metric_duplication_cluster
       WHERE commit_sha = ? AND algorithm_version = ?
       ORDER BY shared_tokens * (instance_count - 1) DESC, shared_tokens DESC, instance_count DESC, cluster_id`,
    )
    .all(commitSha, DUPLICATION_VERSION);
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
  const tokensOf = tokenReader(db);
  return rows.map((c, k) => group(db, state, c, k + 1, instancesOf.all(commitSha, c.cluster_id), evidenceOf.all(commitSha, c.cluster_id, DUPLICATION_VERSION), tokensOf));
}

/** (blobSha, start, count) → the stored tokens [start, start + count) of a blob, in order. */
function tokenReader(db) {
  const stmt = db.prepare(
    `SELECT kind, text FROM raw_duplication_token
     WHERE blob_sha = ? AND algorithm_version = ? AND token_index >= ? AND token_index < ?
     ORDER BY token_index`,
  );
  return (blobSha, start, count) => (blobSha == null || !Number.isInteger(start) ? [] : stmt.all(blobSha, DUPLICATION_VERSION, start, start + count));
}

/**
 * A copy's similarity to the displayed reference (AD_HOC-001), from its own
 * stored evidence row against that reference only: unavailable without such a
 * row (an overlap chain), without stored source on either side, without the
 * stored tokens or when they disagree with the stored match kind.
 */
function similarityToReference(e, reference, refSource, memberSource, compared, tokensOf) {
  const none = (reason) => ({ status: 'unavailable', reason, identical: null, compared, percent: null });
  if (!e || !reference || e.anchor_path !== reference.path || e.anchor_start !== reference.startToken) return none('no_reference_evidence');
  if (refSource !== 'available' || memberSource !== 'available') return none('missing_source');
  return referenceSimilarity(tokensOf(e.anchor_blob, e.anchor_start, compared), tokensOf(e.member_blob, e.member_start, compared), e.match_kind, compared);
}

function group(db, state, c, rank, rows, evidence, tokensOf) {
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
      evidence: member ?? null,
    };
  });
  // The displayed reference: the anchor of the group's first evidence row (the
  // grouping's anchor), else the first instance in path / token order.
  const first = evidence[0];
  const reference = (first && instances.find((i) => i.path === first.anchor_path && i.startToken === first.anchor_start)) ?? instances[0] ?? null;
  let incompatible = 0;
  for (const i of instances) {
    const e = i.evidence;
    delete i.evidence;
    if (i === reference) {
      i.referenceSimilarity = i.source === 'available'
        ? { status: 'reference', identical: c.shared_tokens, compared: c.shared_tokens, percent: 100 }
        : { status: 'unavailable', reason: 'missing_source', identical: null, compared: c.shared_tokens, percent: null };
      continue;
    }
    i.referenceSimilarity = similarityToReference(e, reference, reference.source, i.source, c.shared_tokens, tokensOf);
    if (i.referenceSimilarity.reason === 'incompatible_evidence') incompatible++;
  }
  const copies = instances.filter((i) => i !== reference);
  const minReferenceSimilarity = reference?.referenceSimilarity.status === 'reference' && copies.length && copies.every((i) => i.referenceSimilarity.status === 'available')
    ? Math.min(...copies.map((i) => i.referenceSimilarity.percent))
    : null;
  const { verifiedMatchKind, evidenceStatus: stored } = groupMatchKind(evidence.map((e) => e.match_kind), { unmatched, missingSourceCount });
  // Stored tokens that contradict the stored match kind are unavailable evidence, never Exact.
  // (Tokens that are merely not stored leave the verified kind; their similarity is unavailable.)
  const evidenceStatus = incompatible ? 'unavailable' : stored;
  return {
    clusterId: c.cluster_id,
    rank,
    kind: evidenceStatus === 'available' ? verifiedMatchKind : 'unavailable',
    verifiedMatchKind,
    evidenceStatus,
    missingSourceCount,
    reference: reference ? { path: reference.path, startLine: reference.startLine, endLine: reference.endLine, startToken: reference.startToken } : null,
    minReferenceSimilarity,
    excludedInstanceCount: 0,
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
  return cached(state, `coverage|${commitSha}`, () => computeDuplicationCoverage(db, commitSha));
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
  // The pair's similarity, as the list measures it (AD_HOC-001): over the whole region, not the capped token list.
  const readAll = tokenReader(db);
  // Stored source of both blobs is required (as in the list); the drawn window may still be unavailable.
  const similarity = hasSource(db, state, e.anchor_blob) && hasSource(db, state, e.member_blob)
    ? referenceSimilarity(readAll(e.anchor_blob, e.anchor_start, e.shared_tokens), readAll(e.member_blob, e.member_start, e.shared_tokens), e.match_kind, e.shared_tokens)
    : { status: 'unavailable', reason: 'missing_source', identical: null, compared: e.shared_tokens, percent: null };
  return {
    ...head,
    found: true,
    evidenceId: e.evidence_id,
    matchKind: e.match_kind,
    kind: bothSources && similarity.reason !== 'incompatible_evidence' ? e.match_kind : 'unavailable',
    definition: DUPLICATION_DEFINITIONS.matchKinds[bothSources && similarity.reason !== 'incompatible_evidence' ? e.match_kind : 'unavailable'],
    sharedTokens: e.shared_tokens,
    referenceSimilarity: similarity,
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

export { DEFAULT_QUALITY_LIMIT, MAX_QUALITY_LIMIT, normalizeMinSimilarity };
