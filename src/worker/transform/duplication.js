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
//      - occurrences of one hash are paired (all pairs up to
//        MAX_PAIRED_OCCURRENCES occurrences, consecutive pairs above it so a
//        boilerplate hash cannot explode quadratically). A pair inside one file
//        whose windows overlap is a self-match of repetitive code and dropped;
//      - per file pair, matches sorted by position are merged while both sides
//        overlap or touch and advance together, giving maximal regions
//        (region A in file a ↔ region B in file b). Same-file regions that
//        overlap each other are dropped (self-overlap again, at region level);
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
 * A hash with at most this many occurrences is paired every-with-every; above
 * it only consecutive occurrences (by path, line) are paired. Identical regions
 * still end up in one cluster through union-find, while a hash seen thousands
 * of times costs O(n) instead of O(n²).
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
 * The commit's fingerprints whose hash occurs more than once among the
 * commit's non-generated blobs. Parameter: commit_sha. The outer SELECT runs
 * as a SEARCH on ix_raw_fingerprint_hash (see the test's EXPLAIN QUERY PLAN).
 */
export const DUPLICATE_FINGERPRINTS_SQL = `
  SELECT f.hash, f.blob_sha, f.start_line, f.end_line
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
  SELECT t.path, t.blob_sha
  FROM raw_tree_entry t
  JOIN raw_blob b ON b.blob_sha = t.blob_sha
  WHERE t.commit_sha = ? AND b.is_binary = 0 AND b.is_generated = 0
  ORDER BY t.path`;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byPathLine = (a, b) => cmp(a.path, b.path) || a.start - b.start || a.end - b.end;
const overlaps = (aStart, aEnd, bStart, bEnd) => aStart <= bEnd && bStart <= aEnd;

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
    } else {
      open.push({ sa: m.sa, ea: m.ea, sb: m.sb, eb: m.eb });
    }
  }
  regions.push(...open);
  return regions;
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
 * @param {{minLines?: number, maxPaired?: number, overlapRatio?: number}} [options]
 * @returns {Array<{clusterId: number, lineCount: number, instanceCount: number,
 *                  instances: Array<{path: string, startLine: number, endLine: number}>}>}
 */
export function clusterFingerprints(
  fingerprints,
  { minLines = MIN_DUPLICATE_LINES, maxPaired = MAX_PAIRED_OCCURRENCES, overlapRatio = SAME_REGION_OVERLAP } = {},
) {
  // 1. Occurrences per hash, deduplicated by (path, start, end).
  const byHash = new Map();
  for (const f of fingerprints) {
    let list = byHash.get(f.hash);
    if (!list) byHash.set(f.hash, (list = new Map()));
    const key = `${f.path}\0${f.startLine}\0${f.endLine}`;
    if (!list.has(key)) list.set(key, { path: f.path, start: f.startLine, end: f.endLine });
  }

  // 2. Pair matches, grouped per file pair (pathA <= pathB by sort order).
  const filePairs = new Map(); // "a\0b" → { pathA, pathB, matches }
  const addMatch = (a, b) => {
    if (a.path === b.path && overlaps(a.start, a.end, b.start, b.end)) return; // self-overlap
    const key = `${a.path}\0${b.path}`;
    let fp = filePairs.get(key);
    if (!fp) filePairs.set(key, (fp = { pathA: a.path, pathB: b.path, matches: [] }));
    fp.matches.push({ sa: a.start, ea: a.end, sb: b.start, eb: b.end });
  };
  for (const list of byHash.values()) {
    if (list.size < 2) continue;
    const occ = [...list.values()].sort(byPathLine);
    if (occ.length <= maxPaired) {
      for (let i = 0; i < occ.length; i++) for (let j = i + 1; j < occ.length; j++) addMatch(occ[i], occ[j]);
    } else {
      for (let i = 1; i < occ.length; i++) addMatch(occ[i - 1], occ[i]);
    }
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
  for (const fp of filePairs.values()) {
    for (const r of mergeMatches(fp.matches)) {
      if (fp.pathA === fp.pathB && overlaps(r.sa, r.ea, r.sb, r.eb)) continue;
      links.push([idOf(fp.pathA, r.sa, r.ea), idOf(fp.pathB, r.sb, r.eb)]);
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
  return clusters.map((c, i) => ({ clusterId: i + 1, ...c }));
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
export function loadDuplication(db, { commitSha }) {
  const pathsOf = new Map(); // blob_sha → eligible paths
  for (const r of db.prepare(ELIGIBLE_PATHS_SQL).iterate(commitSha)) {
    if (isGeneratedPath(r.path)) continue;
    let list = pathsOf.get(r.blob_sha);
    if (!list) pathsOf.set(r.blob_sha, (list = []));
    list.push(r.path);
  }
  if (pathsOf.size === 0) return [];

  const fingerprints = [];
  for (const r of db.prepare(DUPLICATE_FINGERPRINTS_SQL).iterate(commitSha)) {
    const paths = pathsOf.get(r.blob_sha);
    if (!paths) continue;
    for (const path of paths) fingerprints.push({ path, hash: r.hash, startLine: r.start_line, endLine: r.end_line });
  }
  return clusterFingerprints(fingerprints);
}
