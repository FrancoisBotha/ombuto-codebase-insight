// Duplication clusters (CQUAL-002, FR-043, NFR-012): groups the analysed
// commit's raw_fingerprint windows by hash, merges matching windows into
// maximal duplicated regions, and clusters the regions that match each other.
// Fills metric_duplication_cluster (line_count, instance_count) and
// metric_duplication_instance (path, start_line, end_line).
//
// Fingerprints come from src/worker/parse/fingerprints.js: a winnowed rolling
// hash over FINGERPRINT_WINDOW_TOKENS normalised tokens, so two windows with
// the same hash are the same code up to formatting, comments, identifier names
// and literal values. A duplicated region longer than one window shares a run
// of hashes, one per winnowed window; this module joins those runs back up.
//
// Detection is hash-indexed, never pairwise over files (NFR-012):
//   1. DUPLICATE_FINGERPRINTS_SQL finds every hash that occurs more than once
//      among the commit's non-generated blobs (one covering-index scan per
//      blob) and fetches those rows through ix_raw_fingerprint_hash. A blob
//      shared by two paths of the commit counts at each path.
//   2. Rows are mapped to the commit's eligible paths: binary, generated
//      (raw_blob.is_generated) and vendored / generated paths (isGeneratedPath)
//      never take part, so they never appear as instances.
//   3. clusterFingerprints (pure) does the rest:
//      - discoverCandidates supplies bounded, deterministic non-overlapping pairs;
//        loadDuplicationAnalysis exposes its completeness and counters;
//      - per file pair, matches sorted by position are merged while both sides
//        overlap or touch and advance together, giving maximal regions
//        (region A in file a ↔ region B in file b). A same-file region that
//        overlaps itself, or a lopsided region chained from one window
//        matching many (MAX_REGION_SKEW), is split into non-overlapping
//        window tiles instead of being dropped or inflated (DUPACC-003);
//      - regions are joined with union-find: through the pair-regions they
//        share, and two regions of one file are the same region when they
//        share at least SAME_REGION_OVERLAP of the shorter one's lines (a
//        shorter copy elsewhere matched a prefix; a reformatted copy matched
//        one line more or less). Adjacent regions only touching on a boundary
//        line stay apart. One connected component is one cluster, and
//        overlapping same-file regions inside it merge into one instance, so
//        (path, start_line) is unique;
//      - clusters with fewer than two instances or a line_count (the longest
//        instance) under MIN_DUPLICATE_LINES are discarded;
//      - clusters are ordered by their first instance (path, start_line,
//        end_line) and numbered from 1, so the same fingerprints always give
//        the same cluster ids and rows.
import { isGeneratedPath } from '../../shared/files/fileHeuristics.js';

/** Clusters whose longest instance spans fewer lines than this are not stored. */
export const MIN_DUPLICATE_LINES = 6;

/**
 * Historical threshold retained for callers; discovery now uses explicit pair budgets.
 */
export const MAX_PAIRED_OCCURRENCES = 64;

/**
 * Two regions of one file are the same duplicated region when they share at
 * least this fraction of the shorter one's lines. Consecutive windows share a
 * boundary line, so adjacent regions of different clusters overlap by one
 * line and must not merge.
 */
export const SAME_REGION_OVERLAP = 0.5;

/**
 * A merged pair-region whose longer side exceeds this multiple of its shorter
 * side, and whose windows matched more than one window on the other side, is
 * a chained repeat (one window "matching" a long run of copies), not one
 * duplicated region. It is split into non-overlapping window tiles instead.
 */
export const MAX_REGION_SKEW = 2;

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

const ELIGIBLE_PATHS_SQL = `
  SELECT t.path, t.blob_sha, b.language
  FROM raw_tree_entry t
  JOIN raw_blob b ON b.blob_sha = t.blob_sha
  WHERE t.commit_sha = ? AND b.is_binary = 0 AND b.is_generated = 0
  ORDER BY t.path`;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byPathLine = (a, b) => cmp(a.path, b.path) || a.start - b.start || a.end - b.end;
const overlaps = (aStart, aEnd, bStart, bEnd) => aStart <= bEnd && bStart <= aEnd;

export const CANDIDATE_BUDGET = Object.freeze({ maxCandidates: 50_000, maxCandidatesPerHash: 2048 });

/** Indexed discovery costs O(W log W + B) time and O(W + B) memory.
 * Count eligible suffixes with binary search rather than enumerating skipped
 * pairs. B caps emitted pairs globally and per hash/language/version partition.
 * Token ranges are half-open; legacy line ranges are inclusive. No sampling
 * can claim completeness: every omitted eligible pair is counted explicitly.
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
    let emitted = 0;
    for (let i = 0; i < rows.length; i++) {
      const anchor = rows[i];
      let lo = i + 1; let hi = rows.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (rows[mid].path === anchor.path && start(rows[mid]) < end(anchor)) lo = mid + 1;
        else hi = mid;
      }
      const eligible = rows.length - lo;
      eligibleCount += eligible;
      const take = Math.min(eligible, budget.maxCandidates - candidates.length, budget.maxCandidatesPerHash - emitted);
      for (let j = lo; j < lo + take; j++) candidates.push({ hash: anchor.hash, anchor, member: rows[j] });
      emitted += take;
      if (take < eligible) {
        if (candidates.length === budget.maxCandidates) exhausted.add('maxCandidates');
        if (emitted === budget.maxCandidatesPerHash) exhausted.add('maxCandidatesPerHash');
      }
    }
  }
  const skippedCount = eligibleCount - candidates.length;
  return { candidates, discovery: { status: skippedCount ? 'incomplete' : 'complete',
    reason: skippedCount ? 'candidate_budget' : null, candidateCount: candidates.length,
    eligibleCount, skippedCount, budget, exhausted: [...exhausted].sort() } };
}

/**
 * Merges one file pair's matches (sorted by sa, ea, sb) into maximal regions.
 * A match extends a region when it overlaps or touches the region on both
 * sides and does not move backwards on side B.
 */
function mergeMatches(matches) {
  matches.sort((x, y) => x.sa - y.sa || x.ea - y.ea || x.sb - y.sb);
  const open = [];
  const regions = [];
  for (const m of matches) {
    for (let i = open.length - 1; i >= 0; i--) {
      if (open[i].ea + 1 < m.sa) {
        regions.push(open[i]);
        open.splice(i, 1);
      }
    }
    const r = open.find((o) => m.sa <= o.ea + 1 && m.sb >= o.sb && m.sb <= o.eb + 1);
    if (r) {
      if (m.ea > r.ea) r.ea = m.ea;
      if (m.eb > r.eb) r.eb = m.eb;
      r.parts.push(m);
    } else {
      open.push({ sa: m.sa, ea: m.ea, sb: m.sb, eb: m.eb, parts: [m] });
    }
  }
  regions.push(...open);
  return regions;
}

/**
 * A merged region is repeat-structured when one window on either side matched
 * more than one window on the other side (frequent fingerprints, tandem
 * repeats). Merging such matches chains them into one region that either
 * overlaps itself (same file) or grows on one side only (a 6-line window
 * "matching" a 2,000-line run). Neither is a valid duplicated region.
 */
function isRepeatStructured(region) {
  const seenA = new Set();
  const seenB = new Set();
  for (const m of region.parts) {
    const ka = `${m.sa}\0${m.ea}`;
    const kb = `${m.sb}\0${m.eb}`;
    if (seenA.has(ka) || seenB.has(kb)) return true;
    seenA.add(ka);
    seenB.add(kb);
  }
  return false;
}

/** Sorted, non-overlapping line intervals: 'equal' | 'free' | 'conflict' for [s, e]. */
function tileState(tiles, s, e) {
  let lo = 0;
  let hi = tiles.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tiles[mid].end < s) lo = mid + 1;
    else hi = mid;
  }
  const t = tiles[lo];
  if (!t || t.start > e) return { state: 'free', at: lo };
  return { state: t.start === s && t.end === e ? 'equal' : 'conflict', at: lo };
}

/**
 * Replaces a repeat-structured region by its individual window matches,
 * keeping only those whose windows are non-overlapping tiles: each side is
 * either an already accepted tile or overlaps none. Matches are visited in
 * position order, so the result is deterministic and each instance stays one
 * window long, bounded however many candidates the budget emitted.
 * Returns the accepted [windowA, windowB] pairs and the rejected count.
 */
function tileMatches(parts, sameFile) {
  const tilesA = [];
  const tilesB = sameFile ? tilesA : [];
  const accepted = [];
  let rejected = 0;
  const sorted = parts.slice().sort((x, y) => x.sa - y.sa || x.ea - y.ea || x.sb - y.sb || x.eb - y.eb);
  for (const m of sorted) {
    if (sameFile && overlaps(m.sa, m.ea, m.sb, m.eb)) { rejected++; continue; }
    const a = tileState(tilesA, m.sa, m.ea);
    if (a.state === 'conflict') { rejected++; continue; }
    if (a.state === 'free') tilesA.splice(a.at, 0, { start: m.sa, end: m.ea });
    const b = tileState(tilesB, m.sb, m.eb);
    if (b.state === 'conflict') {
      if (a.state === 'free') tilesA.splice(tilesA.findIndex((t) => t.start === m.sa && t.end === m.ea), 1);
      rejected++;
      continue;
    }
    if (b.state === 'free') tilesB.splice(b.at, 0, { start: m.sb, end: m.eb });
    accepted.push([{ start: m.sa, end: m.ea }, { start: m.sb, end: m.eb }]);
  }
  return { accepted, rejected };
}

/** Minimal union-find over integer ids. */
function unionFind(n) {
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  return { find, union };
}

/**
 * Clusters fingerprint windows into duplicated regions. Pure and
 * order-independent: the same set of windows always gives the same clusters,
 * ids and instance order.
 *
 * @param {Iterable<{path: string, hash: number, startLine: number, endLine: number}>} fingerprints
 *        windows of the files eligible for duplication (callers exclude generated / vendored files)
 * @param {{minLines?: number, maxCandidates?: number, maxCandidatesPerHash?: number, overlapRatio?: number}} [options]
 * @returns {Array<{clusterId: number, lineCount: number, instanceCount: number,
 *                  instances: Array<{path: string, startLine: number, endLine: number}>}>}
 */
export function clusterFingerprints(
  fingerprints,
  options = {},
) {
  return analyzeFingerprints(fingerprints, options).clusters;
}

function clusterCandidates(candidates, { minLines = MIN_DUPLICATE_LINES, overlapRatio = SAME_REGION_OVERLAP } = {}) {
  const filePairs = new Map();
  for (const { anchor: a, member: b } of candidates) {
    const key = `${a.path}\0${b.path}`;
    let fp = filePairs.get(key);
    if (!fp) filePairs.set(key, (fp = { pathA: a.path, pathB: b.path, matches: [] }));
    fp.matches.push({ sa: a.startLine, ea: a.endLine, sb: b.startLine, eb: b.endLine });
  }

  // 3. Maximal regions per file pair, then union-find over the regions.
  const regionIds = new Map(); // "path\0start\0end" → id
  const regions = []; // id → { path, start, end }
  const idOf = (path, start, end) => {
    const key = `${path}\0${start}\0${end}`;
    let id = regionIds.get(key);
    if (id === undefined) {
      id = regions.length;
      regionIds.set(key, id);
      regions.push({ path, start, end });
    }
    return id;
  };
  const links = [];
  const grouping = { regionCount: 0, tiledRegionCount: 0, rejectedMatchCount: 0 };
  for (const fp of [...filePairs.values()].sort((x, y) => cmp(x.pathA, y.pathA) || cmp(x.pathB, y.pathB))) {
    const sameFile = fp.pathA === fp.pathB;
    for (const r of mergeMatches(fp.matches)) {
      const lenA = r.ea - r.sa + 1;
      const lenB = r.eb - r.sb + 1;
      const lopsided = Math.max(lenA, lenB) > MAX_REGION_SKEW * Math.min(lenA, lenB);
      if ((sameFile && overlaps(r.sa, r.ea, r.sb, r.eb)) || (lopsided && isRepeatStructured(r))) {
        // Frequent/self-overlapping repeats: keep the non-overlapping window
        // pairs instead of dropping (or inflating) the whole chained region.
        grouping.tiledRegionCount++;
        const { accepted, rejected } = tileMatches(r.parts, sameFile);
        grouping.rejectedMatchCount += rejected;
        for (const [a, b] of accepted) {
          links.push([idOf(fp.pathA, a.start, a.end), idOf(fp.pathB, b.start, b.end)]);
          grouping.regionCount++;
        }
        continue;
      }
      links.push([idOf(fp.pathA, r.sa, r.ea), idOf(fp.pathB, r.sb, r.eb)]);
      grouping.regionCount++;
    }
  }
  const uf = unionFind(regions.length);
  for (const [a, b] of links) uf.union(a, b);
  // Same-file regions sharing most of their lines are one region. Sweep each
  // file's regions by start line, comparing with the open ones.
  const order = regions.map((r, id) => ({ ...r, id })).sort(byPathLine);
  let active = [];
  let activePath = null;
  for (const r of order) {
    if (r.path !== activePath) {
      activePath = r.path;
      active = [];
    }
    active = active.filter((o) => o.end >= r.start);
    for (const o of active) {
      const shared = Math.min(o.end, r.end) - r.start + 1;
      const shorter = Math.min(o.end - o.start, r.end - r.start) + 1;
      if (shared >= shorter * overlapRatio) uf.union(o.id, r.id);
    }
    active.push(r);
  }

  // 4. Components → clusters, merging overlapping same-file regions.
  const components = new Map();
  for (let id = 0; id < regions.length; id++) {
    const root = uf.find(id);
    let list = components.get(root);
    if (!list) components.set(root, (list = []));
    list.push(regions[id]);
  }
  const clusters = [];
  for (const members of components.values()) {
    members.sort(byPathLine);
    const instances = [];
    for (const r of members) {
      const last = instances[instances.length - 1];
      if (last && last.path === r.path && r.start <= last.end) {
        if (r.end > last.end) last.end = r.end;
      } else {
        instances.push({ path: r.path, start: r.start, end: r.end });
      }
    }
    if (instances.length < 2) continue;
    let lineCount = 0;
    for (const i of instances) lineCount = Math.max(lineCount, i.end - i.start + 1);
    if (lineCount < minLines) continue;
    clusters.push({
      lineCount,
      instanceCount: instances.length,
      instances: instances.map((i) => ({ path: i.path, startLine: i.start, endLine: i.end })),
    });
  }

  // 5. Deterministic order and ids.
  const byInstances = (x, y) => {
    const n = Math.min(x.instances.length, y.instances.length);
    for (let i = 0; i < n; i++) {
      const d = cmp(x.instances[i].path, y.instances[i].path) || x.instances[i].startLine - y.instances[i].startLine || x.instances[i].endLine - y.instances[i].endLine;
      if (d !== 0) return d;
    }
    return x.instances.length - y.instances.length;
  };
  clusters.sort(byInstances);
  return { clusters: clusters.map((c, i) => ({ clusterId: i + 1, ...c })), grouping };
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
 * discovery is returned even when there are no candidates or clusters.
 * Clusters remain legacy line-based output, not verified common regions. */
export function loadDuplicationAnalysis(db, { commitSha, ...options }) {
  const pathsOf = new Map(); // blob_sha → eligible paths
  for (const r of db.prepare(ELIGIBLE_PATHS_SQL).iterate(commitSha)) {
    if (isGeneratedPath(r.path)) continue;
    let list = pathsOf.get(r.blob_sha);
    if (!list) pathsOf.set(r.blob_sha, (list = []));
    list.push({ path: r.path, language: r.language });
  }


  const fingerprints = [];
  for (const r of pathsOf.size ? db.prepare(DUPLICATE_FINGERPRINTS_SQL).iterate(commitSha) : []) {
    const paths = pathsOf.get(r.blob_sha);
    if (!paths) continue;
    for (const { path, language } of paths) fingerprints.push({ path, language, hash: r.hash,
      blobSha: r.blob_sha, algorithmVersion: r.algorithm_version, startToken: r.start_token, endToken: r.end_token,
      startLine: r.start_line, endLine: r.end_line });
  }
  return analyzeFingerprints(fingerprints, options);
}

/** Pure worker envelope, including empty results and retained pair evidence. */
export function analyzeFingerprints(fingerprints, options = {}) {
  const result = discoverCandidates(fingerprints, options);
  return { ...result, ...clusterCandidates(result.candidates, options) };
}
