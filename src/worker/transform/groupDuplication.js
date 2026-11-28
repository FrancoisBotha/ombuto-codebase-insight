// Coherent duplication groups (DUPACC-004). Input: discovery candidate pairs
// (src/worker/transform/duplication.js discoverCandidates). Output: groups whose
// every instance matches one explicitly identified common token region,
// verified directly against the group's anchor instance.
//
//   1. Verify every candidate window pair (verifyDuplication.verifyCandidate).
//      Hash equality is never evidence. Then drop periodic self-matches
//      (FR-239): a maximal contiguous region of one file covered by verified
//      same-file pairs at PERIODIC_MIN_DISPLACEMENTS or more distinct
//      displacements is a repeating table, and its same-file pairs are
//      discarded. Cross-file pairs touching it are kept.
//   2. Pair regions: per (instance A, instance B, token displacement) verified
//      windows that overlap or touch are merged, and every extension is
//      verified again over the whole region, so one identifier mapping holds
//      across it. Different displacements never merge (no line arithmetic),
//      and a same-file region may not overlap its own copy. Regions shorter
//      than the matched-token minimum are discarded. So is a region made
//      entirely of import/export tokens (any files), and a same-file region
//      whose tokens are at least DECLARATIVE_SHARE declarative (FR-240,
//      declarativeTokens.js). Cross-file declarative regions are kept.
//   3. Common cores: boundary refinement. Every region boundary is projected
//      through every region covering it, to a fixpoint, so each region splits
//      into elementary token segments that correspond one-to-one with the
//      partner's segments. Segments joined by verified pair regions form
//      components; consecutive components with the same membership coalesce.
//      A component meeting the minimum is a group around its common core.
//   4. A pair region not wholly represented by kept core groups (part of it
//      fell in a core below the minimum) stays its own two-instance group. So
//      A-B / B-C overlap never claims an A-B-C region unless the verified
//      common core meets the minimum: transitive overlap alone merges nothing.
//   5. Each group is verified anchor-to-member; members that fail are dropped.
//      The FR-240 rule is applied again to the group's common region.
//   6. Of groups whose instances all lie in one file over the same merged
//      line coverage, only the highest-ranked is kept.
//
// Work is bounded by the discovery budget (candidate pairs) and by
// GROUPING_BUDGET.maxRefinementCuts. When refinement would exceed it, no core
// is claimed: verified pair regions are returned as pair groups and the
// grouping reports itself incomplete ('grouping_budget').
//
// Determinism: every map is visited in sorted key order, so any permutation of
// the candidates yields identical groups, ids, evidence and ranking inputs.
// Group ids rank groups by verified duplicated tokens (shared tokens times
// copies beyond the first), then by instance positions. They are analysis-local:
// nothing promises the same id for the same code in another analysis.
import { DUPLICATION_VERSION, MIN_MATCHED_TOKENS } from '../../shared/duplication/contract.js';
import { verifyCandidate } from './verifyDuplication.js';
import { declarativeClassifier } from './declarativeTokens.js';

export const GROUPING_BUDGET = Object.freeze({ maxRefinementCuts: 200_000 });

/**
 * A same-file region matched against itself at this many distinct token
 * displacements is a repeating structure (a table or list), not duplication
 * (epic 49 FR-239). Hand-written code pasted twice has one displacement.
 */
export const PERIODIC_MIN_DISPLACEMENTS = 3;

/**
 * A same-file verified match whose matched tokens are at least this share
 * declarative (object, array, enum, type and interface bodies; import and
 * export lists) is a data table or declaration, not duplicated logic (epic 49
 * FR-240). Cross-file declarative matches are kept.
 */
export const DECLARATIVE_SHARE = 0.9;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const ACCEPTED = new Set(['exact', 'structural', 'changed_literal']);
const accepted = (e) => ACCEPTED.has(e.matchKind);
/** An instance location: one path (a shared blob at two paths is two locations) of one grammar partition. */
const locOf = (r) => JSON.stringify([r.path, r.blobSha ?? '', r.language ?? '', r.algorithmVersion ?? '']);
const rowKey = (r) => JSON.stringify([locOf(r), r.startToken, r.endToken]);
const byRange = (a, b) => cmp(a.path, b.path) || a.startToken - b.startToken || a.endToken - b.endToken ||
  cmp(a.blobSha ?? '', b.blobSha ?? '');

/** Union of two windows with the same displacement; tokens stay ordered and unique. */
function extend(a, b) {
  if (b.endToken <= a.endToken) return a;
  return { ...a, endToken: b.endToken, tokens: a.tokens.concat(b.tokens.slice(a.endToken - b.startToken)) };
}
const sameFileOverlap = (a, b) => locOf(a) === locOf(b) && a.startToken < b.endToken && b.startToken < a.endToken;
/** A sub-range of a candidate side with its tokens. */
function slice(side, start, end) {
  return { ...side, startToken: start, endToken: end,
    tokens: side.tokens.slice(start - side.startToken, end - side.startToken) };
}

/**
 * @param {Array<{anchor: object, member: object}>} candidates discovery pairs, anchor before member
 * @param {{readEvidence?: (row: object) => object, minTokens?: number, maxRefinementCuts?: number}} [options]
 */
export function groupVerifiedCandidates(candidates, options = {}) {
  const { readEvidence = (r) => r, minTokens = MIN_MATCHED_TOKENS } = options;
  const maxCuts = options.maxRefinementCuts ?? GROUPING_BUDGET.maxRefinementCuts;
  const grouping = { verifiedCount: 0, unavailableCount: 0, rejectedMatchCount: 0, periodicPairCount: 0, declarativePairCount: 0,
    importExportPairCount: 0, regionCount: 0,
    coreGroupCount: 0, pairGroupCount: 0, droppedMemberCount: 0, duplicateCoverageCount: 0, refinementCuts: 0,
    status: 'complete', reason: null };

  // 1. Verify candidate windows (each window's evidence is read once).
  const cache = new Map();
  const read = (r) => {
    const k = rowKey(r);
    if (!cache.has(k)) cache.set(k, readEvidence(r));
    return cache.get(k);
  };
  const verified = [];
  for (const candidate of candidates) {
    const a = read(candidate.anchor);
    const b = read(candidate.member);
    const evidence = verifyCandidate(a, b);
    if (!accepted(evidence)) {
      if (evidence.matchKind === 'unavailable') grouping.unavailableCount++;
      else grouping.rejectedMatchCount++;
      continue;
    }
    grouping.verifiedCount++;
    const [x, y] = byRange(a, b) <= 0 ? [a, b] : [b, a];
    verified.push({ a: x, b: y });
  }

  // 1b. Periodic same-file self-matches (a repeating table) are not duplication.
  const periodic = periodicPairs(verified);
  grouping.periodicPairCount = periodic.size;
  const alignments = new Map();
  for (const pair of verified) {
    if (periodic.has(pair)) continue;
    const k = JSON.stringify([locOf(pair.a), locOf(pair.b), pair.b.startToken - pair.a.startToken]);
    if (!alignments.has(k)) alignments.set(k, []);
    alignments.get(k).push(pair);
  }

  // 2. Maximal pair regions with one consistent token alignment.
  const notDuplication = declarativeRule(grouping);
  const regions = [];
  const retain = (pair) => {
    if (!pair || pair.a.endToken - pair.a.startToken < minTokens || sameFileOverlap(pair.a, pair.b)) return;
    if (notDuplication([pair.a, pair.b])) return;
    regions.push(pair);
  };
  for (const k of [...alignments.keys()].sort()) {
    const pairs = alignments.get(k).sort((p, q) => p.a.startToken - q.a.startToken || p.a.endToken - q.a.endToken);
    let current = null;
    for (const pair of pairs) {
      if (current && pair.a.startToken <= current.a.endToken) {
        if (pair.a.endToken <= current.a.endToken) continue; // already inside the verified region
        const merged = { a: extend(current.a, pair.a), b: extend(current.b, pair.b) };
        if (!sameFileOverlap(merged.a, merged.b) && accepted(verifyCandidate(merged.a, merged.b))) {
          current = merged;
          continue;
        }
      }
      retain(current);
      current = pair;
    }
    retain(current);
  }
  regions.sort((p, q) => byRange(p.a, q.a) || byRange(p.b, q.b));
  grouping.regionCount = regions.length;

  // 3. Common cores by boundary refinement, then 4. pair groups for the rest.
  const cores = refine(regions, minTokens, maxCuts, grouping);
  const groups = cores ? cores.groups : [];
  for (const [index, r] of regions.entries()) {
    if (cores && cores.represented[index]) continue;
    groups.push({ members: [r.a, r.b], support: 1 });
    grouping.pairGroupCount++;
  }
  if (!cores) { grouping.status = 'incomplete'; grouping.reason = 'grouping_budget'; }

  // 5. Direct anchor/member verification, ranking and analysis-local ids.
  const clusters = [];
  const seen = new Set();
  for (const { members, support } of groups) {
    members.sort(byRange);
    const id = JSON.stringify(members.map(rowKey));
    if (seen.has(id)) continue;
    seen.add(id);
    if (notDuplication(members)) continue;
    const [anchor, ...rest] = members;
    const evidence = [];
    for (const member of rest) {
      const e = verifyCandidate(anchor, member);
      if (accepted(e) && e.sharedTokens >= minTokens) evidence.push(e);
      else grouping.droppedMemberCount++;
    }
    if (!evidence.length) continue;
    const instances = [evidence[0].anchor, ...evidence.map((e) => e.member)];
    const sharedTokens = anchor.endToken - anchor.startToken;
    clusters.push({ algorithmVersion: DUPLICATION_VERSION, sharedTokens,
      duplicatedTokens: sharedTokens * (instances.length - 1),
      lineCount: Math.max(...instances.map((i) => i.endLine - i.startLine + 1)),
      instanceCount: instances.length, anchor: instances[0], instances, evidence,
      supportingPairCount: support });
  }
  clusters.sort((x, y) => y.duplicatedTokens - x.duplicatedTokens || y.sharedTokens - x.sharedTokens || order(x, y));
  // 6. One same-file group per line coverage: a lower-ranked group whose
  // instances all lie in one file over the same lines as a kept one adds nothing.
  const covered = new Set();
  const distinct = clusters.filter((c) => {
    const key = sameFileCoverage(c.instances);
    if (key === null) return true;
    if (covered.has(key)) { grouping.duplicateCoverageCount++; return false; }
    covered.add(key);
    return true;
  });
  return { clusters: distinct.map((c, i) => ({ clusterId: i + 1, ...c })), grouping };
}

/**
 * The verified same-file pairs lying inside a periodic region (FR-239). Per
 * location, the pairs' sides are merged into maximal contiguous token regions
 * (overlapping or touching); a region holding pairs (both sides inside it) at
 * PERIODIC_MIN_DISPLACEMENTS or more distinct token displacements is a
 * repeating structure, and every same-file pair inside it is returned.
 * Cross-file pairs are never returned. Order-independent.
 * @param {Array<{a: object, b: object}>} pairs verified pairs, a before b
 * @returns {Set<{a: object, b: object}>}
 */
function periodicPairs(pairs) {
  const byLoc = new Map();
  for (const pair of pairs) {
    const loc = locOf(pair.a);
    if (loc !== locOf(pair.b)) continue;
    if (!byLoc.has(loc)) byLoc.set(loc, []);
    byLoc.get(loc).push(pair);
  }
  const periodic = new Set();
  for (const list of byLoc.values()) {
    const spans = list.flatMap((p) => [[p.a.startToken, p.a.endToken], [p.b.startToken, p.b.endToken]])
      .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    const regions = []; // maximal [start, end)
    for (const [s, e] of spans) {
      const last = regions[regions.length - 1];
      if (last && s <= last[1]) last[1] = Math.max(last[1], e);
      else regions.push([s, e]);
    }
    const regionOf = (start) => {
      let lo = 0;
      let hi = regions.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (regions[mid][0] <= start) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    };
    const inside = new Map(); // region index → pairs with both sides in it
    for (const p of list) {
      const r = regionOf(p.a.startToken);
      if (r !== regionOf(p.b.startToken)) continue;
      if (!inside.has(r)) inside.set(r, []);
      inside.get(r).push(p);
    }
    for (const members of inside.values()) {
      const displacements = new Set(members.map((p) => p.b.startToken - p.a.startToken));
      if (displacements.size >= PERIODIC_MIN_DISPLACEMENTS) for (const p of members) periodic.add(p);
    }
  }
  return periodic;
}

/**
 * FR-240: whether a verified match (its instances, which share one token
 * ancestry per position) is not duplication: every matched token is an
 * import/export token (counted in importExportPairCount), or all instances lie
 * in one file and at least DECLARATIVE_SHARE of the tokens are import/export
 * or declarative (counted in declarativePairCount).
 * @returns {(members: object[]) => boolean}
 */
function declarativeRule(grouping) {
  const classifiers = new Map();
  return (members) => {
    const [first] = members;
    const language = first.language ?? '';
    if (!classifiers.has(language)) classifiers.set(language, declarativeClassifier(language));
    const classify = classifiers.get(language);
    let imports = 0;
    let declarative = 0;
    for (const t of first.tokens) {
      const cls = classify(t.syntaxContext);
      if (cls === 'import') imports++;
      else if (cls === 'declarative') declarative++;
    }
    const n = first.tokens.length;
    if (imports === n) { grouping.importExportPairCount++; return true; }
    const loc = locOf(first);
    if (members.every((m) => locOf(m) === loc) && (imports + declarative) / n >= DECLARATIVE_SHARE) {
      grouping.declarativePairCount++;
      return true;
    }
    return false;
  };
}

/** Path and merged line coverage of a group whose instances all share one location, else null. */
function sameFileCoverage(instances) {
  const loc = locOf(instances[0]);
  if (instances.some((i) => locOf(i) !== loc)) return null;
  const spans = instances.map((i) => [i.startLine, i.endLine]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const merged = [];
  for (const [s, e] of spans) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1] + 1) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return JSON.stringify([loc, merged]);
}

/** Instance-by-instance position order: the deterministic tie-break. */
function order(x, y) {
  const n = Math.min(x.instances.length, y.instances.length);
  for (let i = 0; i < n; i++) {
    const d = byRange(x.instances[i], y.instances[i]);
    if (d) return d;
  }
  return x.instances.length - y.instances.length;
}

/**
 * Splits pair regions at every projected boundary and groups the resulting
 * elementary segments. Returns null when the cut budget is exceeded.
 * @returns {{groups: Array<{members: object[], support: number}>, represented: boolean[]} | null}
 */
function refine(regions, minTokens, maxCuts, grouping) {
  // Region sides by location: [regionIndex, side, otherSide].
  const sidesAt = new Map();
  const cuts = new Map();
  const queue = [];
  const addCut = (loc, c) => {
    let set = cuts.get(loc);
    if (!set) cuts.set(loc, (set = new Set()));
    if (set.has(c)) return true;
    if (grouping.refinementCuts >= maxCuts) return false;
    set.add(c);
    grouping.refinementCuts++;
    queue.push([loc, c]);
    return true;
  };
  for (const [index, r] of regions.entries()) {
    for (const [side, other] of [[r.a, r.b], [r.b, r.a]]) {
      const loc = locOf(side);
      if (!sidesAt.has(loc)) sidesAt.set(loc, []);
      sidesAt.get(loc).push({ index, side, other });
    }
  }
  for (const r of regions) {
    for (const side of [r.a, r.b]) {
      if (!addCut(locOf(side), side.startToken) || !addCut(locOf(side), side.endToken)) return null;
    }
  }
  while (queue.length) {
    const [loc, c] = queue.pop();
    for (const { side, other } of sidesAt.get(loc) ?? []) {
      if (side.startToken < c && c < side.endToken && !addCut(locOf(other), c - side.startToken + other.startToken)) return null;
    }
  }
  const sorted = new Map([...cuts].map(([loc, set]) => [loc, [...set].sort((a, b) => a - b)]));

  // Elementary segments, joined through the regions that align them.
  const segments = new Map(); // key → {loc, start, end, side}
  const parent = new Map();
  const find = (k) => {
    while (parent.get(k) !== k) {
      parent.set(k, parent.get(parent.get(k)));
      k = parent.get(k);
    }
    return k;
  };
  const segmentKey = (loc, start) => `${loc}\0${start}`;
  const regionSegments = regions.map(() => []);
  for (const [index, r] of regions.entries()) {
    const points = sorted.get(locOf(r.a));
    let lo = 0;
    let hi = points.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid] < r.a.startToken) lo = mid + 1;
      else hi = mid;
    }
    const d = r.b.startToken - r.a.startToken;
    for (let i = lo; i + 1 < points.length && points[i + 1] <= r.a.endToken; i++) {
      const [s, e] = [points[i], points[i + 1]];
      const ka = segmentKey(locOf(r.a), s);
      const kb = segmentKey(locOf(r.b), s + d);
      for (const [k, side, start] of [[ka, r.a, s], [kb, r.b, s + d]]) {
        if (!segments.has(k)) {
          segments.set(k, { key: k, loc: locOf(side), start, end: start + e - s, side });
          parent.set(k, k);
        }
      }
      const [ra, rb] = [find(ka), find(kb)];
      if (ra !== rb) parent.set(ra < rb ? rb : ra, ra < rb ? ra : rb);
      regionSegments[index].push(ka);
    }
  }

  // Components, then coalesce consecutive components with identical membership.
  const components = new Map();
  for (const k of [...segments.keys()].sort()) {
    const root = find(k);
    if (!components.has(root)) components.set(root, []);
    components.get(root).push(segments.get(k));
  }
  const successor = new Map(); // root → root of the component that continues every member
  for (const [root, members] of components) {
    let next = null;
    for (const m of members) {
      const k = segmentKey(m.loc, m.end);
      const r = segments.has(k) ? find(k) : null;
      if (r === null || r === root || (next !== null && r !== next)) { next = null; break; }
      next = r;
    }
    if (next !== null && components.get(next).length === members.length) successor.set(root, next);
  }
  const continued = new Set(successor.values());
  const groups = [];
  const kept = new Map(); // component root → index into groups
  for (const root of [...components.keys()].sort()) {
    if (continued.has(root)) continue;
    const chain = [root];
    for (let r = successor.get(root); r !== undefined; r = successor.get(r)) chain.push(r);
    const instances = components.get(root).map((m) => {
      let end = m.end;
      for (let i = 1; i < chain.length; i++) end = segments.get(segmentKey(m.loc, end)).end;
      return { first: m, end };
    });
    if (instances[0].end - instances[0].first.start < minTokens) continue;
    for (const r of chain) kept.set(r, groups.length);
    groups.push({ members: instances.map(({ first, end }) => instanceOf(first, end, segments)), support: 0 });
    grouping.coreGroupCount++;
  }
  // Supporting pairs: the verified pair regions that contributed to each core.
  const represented = regionSegments.map((keys) => {
    for (const g of new Set(keys.map((k) => kept.get(find(k))).filter((g) => g !== undefined))) groups[g].support++;
    return keys.every((k) => kept.has(find(k)));
  });
  return { groups, represented };
}

/** The instance [first.start, end) with its tokens, gathered from the segments' source regions. */
function instanceOf(first, end, segments) {
  let tokens = [];
  for (let s = first.start; s < end;) {
    const seg = segments.get(`${first.loc}\0${s}`);
    tokens = tokens.concat(slice(seg.side, seg.start, seg.end).tokens);
    s = seg.end;
  }
  return { ...first.side, startToken: first.start, endToken: end, tokens };
}
