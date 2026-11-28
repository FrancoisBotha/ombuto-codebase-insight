// Duplication groups (CQUAL-002, DUPACC-003/004, FR-043, NFR-012). Hashes
// discover candidates; only ordered token evidence can establish groups.
//   1. DUPLICATE_FINGERPRINTS_SQL finds repeated hashes among the commit's
//      eligible blobs through ix_raw_fingerprint_hash (never pairwise files).
//   2. discoverCandidates emits bounded, deterministic non-overlapping pairs
//      and counts every omitted eligible pair.
//   3. groupDuplication.js verifies pairs on stored tokens, merges windows
//      only along one token alignment, and builds groups around verified
//      common token regions (see that module for the invariants).
//   4. persistDuplication.js writes groups, token/offset spans, anchor/member
//      evidence and analysis metadata (version, completeness) in one transaction.
// Group ids are analysis-local; they do not identify code across analyses.
import { DUPLICATION_VERSION, MIN_MATCHED_TOKENS } from '../../shared/duplication/contract.js';
import { duplicationPaths } from '../../shared/duplication/eligibility.js';
import { createEvidenceStore } from './verifyDuplication.js';
import { groupVerifiedCandidates } from './groupDuplication.js';
export { persistDuplicationAnalysis } from './persistDuplication.js';

/**
 * Legacy physical-span threshold, kept for help text until the query/help
 * tickets replace it. Eligibility uses MIN_MATCHED_TOKENS (shared token size),
 * never physical lines: comments and formatting cannot qualify a match.
 */
export const MIN_DUPLICATE_LINES = 6;

/**
 * Historical threshold retained for callers; discovery now uses explicit pair budgets.
 */
export const MAX_PAIRED_OCCURRENCES = 64;

/**
 * The commit's fingerprints whose hash occurs more than once among the
 * commit's non-generated blobs. Parameter: commit_sha. The outer SELECT runs
 * as a SEARCH on ix_raw_fingerprint_hash (see the test's EXPLAIN QUERY PLAN).
 */
export const DUPLICATE_FINGERPRINTS_SQL = `
  SELECT f.hash, f.blob_sha, f.start_line, f.end_line, f.start_token, f.end_token, f.algorithm_version
  FROM raw_fingerprint f
  WHERE f.hash IN (
    SELECT f2.hash
    FROM raw_tree_entry t
    JOIN raw_blob b ON b.blob_sha = t.blob_sha
    JOIN raw_fingerprint f2 ON f2.blob_sha = t.blob_sha
    WHERE t.commit_sha = ? AND b.is_binary = 0 AND b.is_generated = 0
    GROUP BY f2.hash
    HAVING count(*) > 1)
  ORDER BY f.hash, f.blob_sha, f.start_line`;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

export const CANDIDATE_BUDGET = Object.freeze({ maxCandidates: 50_000, maxCandidatesPerHash: 2048 });

/**
 * Spends `room` candidates on a bucket whose eligible pairs exceed it
 * (DUPHL-003, FR-241). `rows` is sorted (path first) and deduplicated;
 * `firstEligible[i]` is the first row after i that does not overlap it.
 * Members are visited round-robin by file: the first row of each path in path
 * order, then the second of each, and so on. Pairs of two different files are
 * emitted first (anchor in round-robin order, members after it in that order),
 * then same-file pairs. Every pair keeps the sort-order-earlier row as anchor.
 * Cost is O(rows + emitted + rounds per anchor): same-file rows are skipped at
 * most once per round, and the single-file tail is never scanned for its own file.
 */
function emitBudgeted(rows, firstEligible, room, candidates) {
  const n = rows.length;
  const groupOf = new Int32Array(n);
  const groupEnd = [];
  for (let i = 0, g = -1; i < n; i++) {
    if (i === 0 || rows[i].path !== rows[i - 1].path) groupEnd[++g] = i;
    groupOf[i] = g;
    groupEnd[g] = i + 1;
  }
  const groupStart = groupEnd.map((_, g) => (g === 0 ? 0 : groupEnd[g - 1]));
  const rr = new Int32Array(n);
  let filled = 0;
  let tailStart = -1;
  let active = groupEnd.map((_, g) => g);
  for (let round = 0; active.length; round++) {
    if (active.length === 1 && tailStart < 0) tailStart = filled;
    for (const g of active) rr[filled++] = groupStart[g] + round;
    active = active.filter(g => groupStart[g] + round + 1 < groupEnd[g]);
  }
  if (tailStart < 0) tailStart = n;
  const tailGroup = tailStart < n ? groupOf[rr[tailStart]] : -1;
  let emitted = 0;
  const push = (a, b) => {
    const [anchor, member] = a < b ? [rows[a], rows[b]] : [rows[b], rows[a]];
    candidates.push({ hash: anchor.hash, anchor, member });
    emitted++;
  };
  // Cross-file pairs. Anchors in the single-file tail have no later member of another file.
  for (let k = 0; k < tailStart && emitted < room; k++) {
    const a = rr[k];
    const g = groupOf[a];
    const scanEnd = g === tailGroup ? tailStart : n;
    for (let m = k + 1; m < scanEnd && emitted < room; m++) {
      if (groupOf[rr[m]] !== g) push(a, rr[m]);
    }
  }
  // Same-file pairs, anchors still in round-robin order.
  for (let k = 0; k < n && emitted < room; k++) {
    const a = rr[k];
    const last = groupEnd[groupOf[a]];
    for (let j = firstEligible[a]; j < last && emitted < room; j++) push(a, j);
  }
  return emitted;
}

/** Indexed discovery costs O(W log W + B) time and O(W + B) memory.
 * Count eligible suffixes with binary search rather than enumerating skipped
 * pairs. B caps emitted pairs globally and per hash/language/version partition.
 * Token ranges are half-open; legacy line ranges are inclusive. No sampling
 * can claim completeness: every omitted eligible pair is counted explicitly.
 * A bucket within budget emits every pair; an over-budget bucket spends its
 * room on distinct files first (emitBudgeted).
 */
export function discoverCandidates(fingerprints, options = {}) {
  const budget = { ...CANDIDATE_BUDGET, ...Object.fromEntries(
    Object.entries(options).filter(([key]) => key in CANDIDATE_BUDGET)) };
  for (const value of Object.values(budget)) {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Candidate budgets must be non-negative safe integers');
  }
  const positioned = r => Number.isInteger(r.startToken) && Number.isInteger(r.endToken);
  const start = r => positioned(r) ? r.startToken : r.startLine;
  const end = r => positioned(r) ? r.endToken : r.endLine + 1;
  const order = (a, b) => cmp(a.path, b.path) || start(a) - start(b) || end(a) - end(b) ||
    cmp(a.blobSha ?? '', b.blobSha ?? '') || a.startLine - b.startLine || a.endLine - b.endLine;
  const partitions = new Map();
  for (const row of fingerprints) {
    const key = JSON.stringify([row.hash, row.language ?? '', row.algorithmVersion ?? '', positioned(row)]);
    if (!partitions.has(key)) partitions.set(key, []);
    partitions.get(key).push(row);
  }
  const candidates = [];
  let eligibleCount = 0;
  const exhausted = new Set();
  for (const key of [...partitions.keys()].sort()) {
    const rows = partitions.get(key).sort(order).filter((r, i, all) => i === 0 || order(all[i - 1], r) !== 0);
    // firstEligible[i]: the first row after i that does not overlap it (same path, start before i's end).
    const firstEligible = new Int32Array(rows.length);
    let bucketEligible = 0;
    for (let i = 0; i < rows.length; i++) {
      const anchor = rows[i];
      let lo = i + 1; let hi = rows.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (rows[mid].path === anchor.path && start(rows[mid]) < end(anchor)) lo = mid + 1;
        else hi = mid;
      }
      firstEligible[i] = lo;
      bucketEligible += rows.length - lo;
    }
    eligibleCount += bucketEligible;
    const room = Math.min(budget.maxCandidates - candidates.length, budget.maxCandidatesPerHash);
    if (bucketEligible <= room) {
      for (let i = 0; i < rows.length; i++) {
        for (let j = firstEligible[i]; j < rows.length; j++) candidates.push({ hash: rows[i].hash, anchor: rows[i], member: rows[j] });
      }
      continue;
    }
    const emitted = emitBudgeted(rows, firstEligible, room, candidates);
    if (emitted < bucketEligible) {
      if (candidates.length === budget.maxCandidates) exhausted.add('maxCandidates');
      if (emitted === budget.maxCandidatesPerHash) exhausted.add('maxCandidatesPerHash');
    }
  }
  const skippedCount = eligibleCount - candidates.length;
  return { candidates, discovery: { status: skippedCount ? 'incomplete' : 'complete',
    reason: skippedCount ? 'candidate_budget' : null, candidateCount: candidates.length,
    eligibleCount, skippedCount, budget, exhausted: [...exhausted].sort() } };
}

/** Verified common regions; IDs are analysis-local. */
export function clusterFingerprints(fingerprints, options = {}) {
  return analyzeFingerprints(fingerprints, options).clusters;
}

/**
 * Reads the commit's duplicated fingerprints through the hash index and
 * returns its clusters (see clusterFingerprints). Generated and vendored files
 * are excluded before clustering.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{commitSha: string}} args
 * @returns {ReturnType<typeof clusterFingerprints>}
 */
export function loadDuplication(db, args) {
  return loadDuplicationAnalysis(db, args).clusters;
}

/** Worker handoff for grouping: candidates preserve verifier coordinates;
 * discovery and analysis metadata are returned even when there are no
 * candidates or groups. Every returned group has directly verified
 * common-region evidence. Paths outside the shared eligibility policy
 * (eligibility.js: supported language, not generated/vendored) never take part,
 * so an unsupported grammar cannot leave every analysis incomplete. */
export function loadDuplicationAnalysis(db, { commitSha, ...options }) {
  const pathsOf = new Map(); // blob_sha → eligible paths
  let eligibleFiles = 0;
  let eligibleLines = 0;
  // The shared policy (eligibility.js) the coverage queries also use.
  for (const p of duplicationPaths(db, commitSha)) {
    let list = pathsOf.get(p.blobSha);
    if (!list) pathsOf.set(p.blobSha, (list = []));
    list.push({ path: p.path, language: p.language });
    if (p.eligible) {
      eligibleFiles++;
      eligibleLines += p.lineCount;
    }
  }

  const fingerprints = [];
  for (const r of pathsOf.size ? db.prepare(DUPLICATE_FINGERPRINTS_SQL).iterate(commitSha) : []) {
    const paths = pathsOf.get(r.blob_sha);
    if (!paths) continue;
    for (const { path, language } of paths) fingerprints.push({ path, language, hash: r.hash,
      blobSha: r.blob_sha, algorithmVersion: r.algorithm_version, startToken: r.start_token, endToken: r.end_token,
      startLine: r.start_line, endLine: r.end_line });
  }
  // Line-only (legacy) rows carry no token positions: they verify as unavailable without a store.
  let store = null;
  const readEvidence = row => {
    if (!Number.isInteger(row.startToken) || !Number.isInteger(row.endToken)) return row;
    store ??= createEvidenceStore(db);
    return store.read(row);
  };
  const result = analyzeFingerprints(fingerprints, { ...options, readEvidence });
  return { ...result, analysis: { ...result.analysis, eligibleFiles, eligibleLines } };
}

/**
 * Pure worker envelope: discovery, verified groups, algorithm version and
 * completeness. Incomplete when discovery hit its budget, evidence was
 * unavailable for a candidate, or grouping hit its refinement budget; the
 * metadata is produced (and persisted) even when no group survives.
 */
export function analyzeFingerprints(fingerprints, options = {}) {
  const result = discoverCandidates(fingerprints, options);
  const grouped = groupVerifiedCandidates(result.candidates,
    { ...options, minTokens: Math.max(MIN_MATCHED_TOKENS, options.minTokens ?? MIN_MATCHED_TOKENS) });
  const g = grouped.grouping;
  const reason = result.discovery.reason ?? (g.unavailableCount ? 'unavailable_evidence' : g.reason);
  return { ...result, ...grouped, algorithmVersion: DUPLICATION_VERSION,
    analysis: { status: reason ? 'incomplete' : 'complete', reason,
      candidateCount: result.discovery.candidateCount, verifiedCount: g.verifiedCount,
      // Complete requires zero skipped work; a truncated refinement counts as one skipped step.
      skippedCount: result.discovery.skippedCount + g.unavailableCount + (g.status === 'incomplete' ? 1 : 0) } };
}
