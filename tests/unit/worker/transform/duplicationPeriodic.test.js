// DUPHL-001 (epic 49 FR-239): periodic same-file self-matches are not
// duplication. A repeating table matches itself at every multiple of its row
// length; those same-file pairs are discarded before clustering, while
// hand-written code pasted twice, or pasted four times far apart, stays
// reported and cross-file pairs are never touched. Parsed fixtures run the
// real token pipeline; synthetic token streams pin the threshold.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { clusterFingerprints } from '../../../../src/worker/transform/duplication.js';
import { groupVerifiedCandidates, PERIODIC_MIN_DISPLACEMENTS } from '../../../../src/worker/transform/groupDuplication.js';
import { DUPLICATION_VERSION } from '../../../../src/shared/duplication/contract.js';
import { EXTRACT_VERSION } from '../../../../src/worker/extractVersion.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { getDuplication, invalidateDuplicationCaches } from '../../../../src/main/queries/duplicationQueries.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../main/queries/seedInsightDb.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript'] });
});

/** Candidate rows carrying their own token evidence, as the evidence store would supply. */
function rowsOf(files) {
  return files.flatMap(({ path: p, text }) => {
    const r = parseSource({ language: 'javascript', text, grammars });
    expect(r.status, r.error ?? '').toBe('parsed');
    return r.evidenceFingerprints.map(f => ({ path: p, blobSha: p, language: 'javascript', hash: f.hash,
      algorithmVersion: f.algorithmVersion, startToken: f.startToken, endToken: f.endToken, startLine: f.startLine,
      endLine: f.endLine, tokens: r.duplicationTokens.slice(f.startToken, f.endToken) }));
  });
}

/** An object literal of `rows` rows with the same shape. */
const table = (rows, name = 'PAGE_SIZES') => `export const ${name} = {\n${Array.from({ length: rows }, (_, i) =>
  `  size${i}: { width: ${100 + i * 7}, height: ${300 - i * 3}, unit: 'pt' },`).join('\n')}\n};\n`;

/** A 12-line hand-written function body (no internal repetition). */
const fn = (name) => `function ${name}(input, options) {
  const items = input.filter((item) => item.enabled && item.size > options.min);
  const total = items.reduce((sum, item) => sum + item.size, 0);
  if (total === 0) {
    throw new Error('nothing to process');
  }
  const average = total / items.length;
  const report = { count: items.length, total, average };
  for (const key of Object.keys(report)) {
    console.log(\`\${key}: \${report[key]}\`);
  }
  return report;
}
`;

/** Unrelated code of distinct shapes, separating copies of the function. */
const FILLERS = [
  `class Queue {\n  constructor() { this.head = null; }\n  peek() { return this.head?.value; }\n}\n`,
  `export async function load(url) {\n  const res = await fetch(url, { method: 'GET' });\n  if (!res.ok) return null;\n  return res.json();\n}\n`,
  `const flags = new Set(['a', 'b']);\nwhile (flags.size) {\n  const [first] = flags;\n  flags.delete(first);\n}\n`,
];

/** Same-file instances only, by path and merged line coverage. */
function coverageKey(cluster) {
  const paths = new Set(cluster.instances.map(i => i.path));
  if (paths.size !== 1) return null;
  const spans = cluster.instances.map(i => [i.startLine, i.endLine]).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const merged = [];
  for (const [s, e] of spans) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1] + 1) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  return JSON.stringify([...paths, merged]);
}

describe('AC1: PERIODIC_MIN_DISPLACEMENTS and the periodic-region rule', () => {
  it('exports PERIODIC_MIN_DISPLACEMENTS = 3', () => {
    expect(PERIODIC_MIN_DISPLACEMENTS).toBe(3);
  });

  // A file whose tokens repeat every 10 tokens: it matches itself at any multiple of 10.
  const periodic = (n = 300, perLine = 1, path = 'table.js') => {
    const tokens = Array.from({ length: n }, (_, i) => {
      const line = 1 + Math.floor(i / perLine);
      return { tokenIndex: i, kind: 'syntax', text: `op${i % 10}`, syntaxContext: '[]',
        startOffset: i * 10, endOffset: i * 10 + 3, startLine: line, endLine: line };
    });
    return { path, blobSha: path, language: 'javascript', algorithmVersion: DUPLICATION_VERSION, tokens };
  };
  const win = (f, s, e) => ({ ...f, startToken: s, endToken: e, startLine: f.tokens[s].startLine,
    endLine: f.tokens[e - 1].endLine, tokens: f.tokens.slice(s, e) });
  /** Same-file verified pairs tiling the file at each displacement. */
  const selfPairs = (f, displacements) => displacements.flatMap(d => {
    const out = [];
    for (let s = 0; s + d + 30 <= f.tokens.length; s += 30) out.push({ anchor: win(f, s, s + 30), member: win(f, s + d, s + d + 30) });
    return out;
  });

  it('keeps same-file pairs over a region covered at fewer than 3 displacements', () => {
    const f = periodic();
    expect(groupVerifiedCandidates(selfPairs(f, [60, 120])).clusters.length).toBeGreaterThan(0);
  });

  it('discards every same-file pair inside a region covered at 3 or more distinct displacements', () => {
    const f = periodic();
    const result = groupVerifiedCandidates(selfPairs(f, [60, 120, 180]));
    expect(result.clusters).toEqual([]);
    expect(result.grouping.periodicPairCount).toBeGreaterThan(0);
  });

  it('is independent of candidate order', () => {
    const f = periodic();
    const candidates = [...selfPairs(f, [60, 120, 180]), ...selfPairs(periodic(300, 1000, 'other.js'), [60, 70])];
    expect(groupVerifiedCandidates(candidates.slice().reverse())).toEqual(groupVerifiedCandidates(candidates));
  });

  it('AC5: keeps cross-file pairs that touch a periodic region', () => {
    const f = periodic();
    const other = { ...f, path: 'copy.js', blobSha: 'copy.js' };
    const cross = [0, 30].map(s => ({ anchor: win(f, s, s + 30), member: win(other, s, s + 30) }));
    const result = groupVerifiedCandidates([...selfPairs(f, [60, 120, 180]), ...cross]);
    expect(result.clusters).toHaveLength(1);
    expect(result.clusters[0].instances.map(i => [i.path, i.startToken, i.endToken])).toEqual([['copy.js', 0, 60], ['table.js', 0, 60]]);
  });

  it('AC6: no two clusters consist only of same-file instances with identical line coverage', () => {
    // Every token on one line: each below-threshold self-match covers the same line.
    // Two displacements (below the threshold) that refinement cannot align: several pair groups over line 1.
    const f = periodic(300, 1000);
    const result = groupVerifiedCandidates(selfPairs(f, [60, 70]));
    expect(result.clusters).toHaveLength(1);
    const keys = result.clusters.map(coverageKey).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
    expect(result.clusters.map(c => c.clusterId)).toEqual(result.clusters.map((_, i) => i + 1));
  });
});

describe('parsed fixtures (javascript)', () => {
  it('AC2: an object literal with 48 rows of the same shape: no cluster', () => {
    const clusters = clusterFingerprints(rowsOf([{ path: 'src/sizes.js', text: table(48) }]));
    expect(clusters).toEqual([]);
  });

  it('AC3: the same 12-line function body pasted twice in one file: one cluster with two instances', () => {
    const clusters = clusterFingerprints(rowsOf([{ path: 'src/twice.js', text: fn('first') + '\n' + fn('second') }]));
    expect(clusters).toHaveLength(1);
    expect(clusters[0].instanceCount).toBe(2);
    expect(clusters[0].instances.map(i => i.path)).toEqual(['src/twice.js', 'src/twice.js']);
  });

  it('AC4: the same 12-line block pasted four times far apart in one file: still reported', () => {
    const text = [fn('one'), FILLERS[0], fn('two'), FILLERS[1], fn('three'), FILLERS[2], fn('four')].join('\n');
    const clusters = clusterFingerprints(rowsOf([{ path: 'src/four.js', text }]));
    expect(clusters.length).toBeGreaterThan(0);
    expect(Math.max(...clusters.map(c => c.instanceCount))).toBe(4);
    const lines = new Set(clusters.flatMap(c => c.instances.map(i => i.startLine)));
    expect(lines.size).toBeGreaterThanOrEqual(4);
  });

  it('AC5: a table copied into another file is still reported across the files', () => {
    const clusters = clusterFingerprints(rowsOf([
      { path: 'src/sizes.js', text: table(48) },
      { path: 'src/copy.js', text: `import x from './x.js';\n\n${table(48, 'COPIED_SIZES')}` },
    ]));
    expect(clusters.length).toBeGreaterThan(0);
    expect(clusters.some(c => new Set(c.instances.map(i => i.path)).size === 2)).toBe(true);
    expect(clusters.every(c => new Set(c.instances.map(i => i.path)).size === 2)).toBe(true);
  });

  it('AC6: the table and twice-pasted fixtures produce no duplicate same-file coverage', () => {
    const clusters = clusterFingerprints(rowsOf([
      { path: 'src/sizes.js', text: table(48) + '\n' + fn('first') + '\n' + table(30, 'OTHER') + '\n' + fn('second') },
    ]));
    const keys = clusters.map(coverageKey).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('AC7: duplication-v2', () => {
  let t;
  afterEach(() => t?.cleanup());

  it('DUPLICATION_VERSION is duplication-v2 and the extractor re-parses so fingerprints carry it', () => {
    expect(DUPLICATION_VERSION).toBe('duplication-v2');
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(37);
  });

  it('a stored duplication-v1 analysis reads as reanalysis_required', () => {
    t = makeTempDb();
    invalidateDuplicationCaches();
    seedCommit(t.db, { commitSha: COMMIT_A, runStatus: null, files: [{ path: 'src/a.js', content: 'const a = 1;\n' }] });
    t.db.prepare(`INSERT INTO metric_duplication_analysis
      (commit_sha, algorithm_version, status, candidate_count, verified_count, skipped_count, eligible_files, eligible_lines, reason)
      VALUES (?, 'duplication-v1', 'complete', 1, 1, 0, 1, 1, NULL)`).run(COMMIT_A);
    expect(getDuplication(t.db, COMMIT_A)).toMatchObject({ available: false, reason: 'reanalysis_required', clusters: [] });
  });
});
