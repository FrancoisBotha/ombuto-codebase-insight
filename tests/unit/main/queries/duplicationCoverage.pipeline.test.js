// Duplication queries over a real analysis (DUPACC-005): source is parsed
// with the production parser, evidence and fingerprints are stored the way
// Extract files stores them, and the real Transform stage writes the groups.
// Fixtures: excluded / generated / vendored paths, an included test file,
// mixed languages (JavaScript and Python), same-file copies, a blob shared by
// two paths and an empty denominator. The query numbers are recomputed here
// from the stored rows and must agree; percentages stay in range.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTransform } from '../../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { createEvidenceStore } from '../../../../src/worker/transform/verifyDuplication.js';
import {
  getDuplication,
  getDuplicationCoverage,
  getDuplicationEvidence,
  invalidateDuplicationCaches,
} from '../../../../src/main/queries/duplicationQueries.js';
import { getQualityStats } from '../../../../src/main/queries/qualityQueries.js';
import { DUPLICATION_VERSION } from '../../../../src/shared/duplication/contract.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/duplication');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8');
const BASE = read('base.js');
const EXACT = read('exact.js');
const RENAMED = read('renamed.js');
const UNIQUE = read('unique.js');

const PY = `def summarise_orders(orders, tax_rate):
    totals = {"gross": 0, "net": 0, "items": 0}
    for order in orders:
        if not order or order.cancelled:
            continue
        for line in order.lines:
            amount = line.price * line.quantity
            totals["gross"] += amount
            totals["net"] += amount * (1 - tax_rate)
            totals["items"] += line.quantity
        if order.discount > 0:
            totals["net"] -= order.discount
    return totals
`;
const PY_OTHER = `import json


${PY}

def load(path):
    with open(path) as fh:
        return json.load(fh)
`;
// The function twice in one file (renamed), so the file holds two same-file copies.
const TWICE = `${BASE}\n${BASE.replace(/summariseOrders/g, 'summariseRefunds').replace(/OrderBook/g, 'RefundBook')}`;

const SHARED = fakeBlobSha('shared-copy');
const FILES = [
  { path: 'src/orders/base.js', content: BASE },
  { path: 'src/orders/exact.js', content: EXACT },
  { path: 'src/invoices/renamed.js', content: RENAMED },
  { path: 'src/settings.js', content: UNIQUE },
  { path: 'src/twice.js', content: TWICE },
  { path: 'tests/orders.test.js', content: `${EXACT}\n// test copy\n` },
  { path: 'src/copy/a.js', content: `// shared copy\n${BASE}`, sha: SHARED },
  { path: 'lib/copy/a.js', content: `// shared copy\n${BASE}`, sha: SHARED },
  { path: 'py/orders.py', content: PY },
  { path: 'py/other.py', content: PY_OTHER },
  { path: 'src/generated/orders.js', content: `${BASE}\n// generated\n`, generated: true },
  { path: 'vendor/orders/base.js', content: `${BASE}\n// vendored\n` },
  { path: 'docs/orders.md', content: `${BASE}\n` },
];
const languageOf = (p) => (p.endsWith('.py') ? 'python' : p.endsWith('.js') ? 'javascript' : null);
const ELIGIBLE = FILES.filter((f) => languageOf(f.path) && !f.generated && !f.path.startsWith('vendor/'));

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'python'] });
});

/** Stores parse output the way Extract files does, then runs the real Transform stage. */
function analyse(db, files = FILES) {
  seedCommit(db, { commitSha: COMMIT_A, files, runStatus: null });
  const store = createEvidenceStore(db);
  const ins = db.prepare(`INSERT OR IGNORE INTO raw_fingerprint
    (blob_sha, hash, start_line, end_line, start_token, end_token, algorithm_version) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const done = new Set();
  for (const f of files) {
    const language = languageOf(f.path);
    const sha = f.sha ?? fakeBlobSha(`${COMMIT_A}:${f.path}`);
    if (!language || done.has(sha)) continue;
    done.add(sha);
    const r = parseSource({ language, text: f.content, grammars });
    expect(r.status, `${f.path}: ${r.error ?? ''}`).toBe('parsed');
    db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE blob_sha = ?").run(sha);
    store.write(sha, r);
    for (const fp of r.evidenceFingerprints) ins.run(sha, fp.hash, fp.startLine, fp.endLine, fp.startToken, fp.endToken, fp.algorithmVersion);
  }
  db.transaction(() => runTransform({ db, commitSha: COMMIT_A }))();
}

/** The coverage numerator recomputed from the stored instance rows. */
function expectedDuplicatedLines(db, eligiblePaths) {
  const lines = new Map();
  for (const r of db.prepare(`SELECT i.path, i.start_line, i.end_line FROM metric_duplication_instance i
      JOIN metric_duplication_cluster c USING (commit_sha, cluster_id)
      WHERE i.commit_sha = ? AND c.algorithm_version = ? AND i.end_token > i.start_token`).all(COMMIT_A, DUPLICATION_VERSION)) {
    if (!eligiblePaths.has(r.path)) continue;
    if (!lines.has(r.path)) lines.set(r.path, new Set());
    for (let n = r.start_line; n <= r.end_line; n++) lines.get(r.path).add(n);
  }
  return [...lines.values()].reduce((n, s) => n + s.size, 0);
}

describe('duplication queries over a real analysis (DUPACC-005)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    invalidateDuplicationCaches();
  });
  afterEach(() => t.cleanup());

  it('returns verified groups for a complete, current analysis', () => {
    analyse(db);
    const d = getDuplication(db, COMMIT_A);
    expect(d).toMatchObject({ available: true, algorithmVersion: DUPLICATION_VERSION, capped: false });
    expect(d.total).toBeGreaterThan(0);
    expect(d.returned).toBe(d.clusters.length);
    for (const c of d.clusters) {
      expect(c.sharedTokens).toBeGreaterThanOrEqual(d.definitions.minMatchedTokens);
      expect(['exact', 'structural', 'changed_literal']).toContain(c.kind);
      for (const i of c.instances) expect(i.endToken - i.startToken).toBe(c.sharedTokens);
    }
    // Ranked by verified duplicated size, ties deterministic.
    const sizes = d.clusters.map((c) => c.duplicatedTokens);
    expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
  });

  it('never groups across languages, and finds the Python copy', () => {
    analyse(db);
    const d = getDuplication(db, COMMIT_A);
    const lang = (p) => languageOf(p);
    for (const c of d.clusters) expect(new Set(c.instances.map((i) => lang(i.path))).size).toBe(1);
    const py = d.clusters.find((c) => c.instances.some((i) => i.path === 'py/orders.py'));
    expect(py).toBeDefined();
    expect(py.instances.map((i) => i.path).sort()).toEqual(['py/orders.py', 'py/other.py']);
    expect(py.kind).toBe('exact');
  });

  it('includes the test file, both paths of a shared blob and same-file copies; never generated, vendored or unsupported paths', () => {
    analyse(db);
    const paths = new Set(getDuplication(db, COMMIT_A).clusters.flatMap((c) => c.instances.map((i) => i.path)));
    for (const p of ['tests/orders.test.js', 'src/copy/a.js', 'lib/copy/a.js', 'src/twice.js']) expect(paths.has(p), p).toBe(true);
    for (const p of ['src/generated/orders.js', 'vendor/orders/base.js', 'docs/orders.md', 'src/settings.js']) expect(paths.has(p), p).toBe(false);
    const sameFile = getDuplication(db, COMMIT_A).clusters.find((c) => c.instances.filter((i) => i.path === 'src/twice.js').length === 2);
    expect(sameFile).toBeDefined();
    const [x, y] = sameFile.instances.filter((i) => i.path === 'src/twice.js');
    expect(x.endToken <= y.startToken || y.endToken <= x.startToken).toBe(true);
  });

  it('measures coverage with the detection eligibility policy, each covered line once per path, in range', () => {
    analyse(db);
    const c = getDuplicationCoverage(db, COMMIT_A);
    const eligiblePaths = new Set(ELIGIBLE.map((f) => f.path));
    const totalLines = db.prepare(`SELECT t.path, b.line_count FROM raw_tree_entry t JOIN raw_blob b USING (blob_sha) WHERE t.commit_sha = ?`)
      .all(COMMIT_A).filter((r) => eligiblePaths.has(r.path)).reduce((n, r) => n + r.line_count, 0);
    expect(c).toMatchObject({ available: true, includesTests: true, eligibleFiles: ELIGIBLE.length, totalLines, outOfScopeInstances: 0 });
    expect(c.duplicatedLines).toBe(expectedDuplicatedLines(db, eligiblePaths));
    expect(c.duplicatedLines).toBeGreaterThan(0);
    expect(c.duplicatedLines).toBeLessThanOrEqual(c.totalLines);
    expect(c.share).toBeGreaterThan(0);
    expect(c.share).toBeLessThanOrEqual(1);
    // Detection recorded the same denominator.
    const a = db.prepare('SELECT eligible_files, eligible_lines FROM metric_duplication_analysis WHERE commit_sha = ?').get(COMMIT_A);
    expect(a).toEqual({ eligible_files: c.eligibleFiles, eligible_lines: c.totalLines });
    expect(getQualityStats(db, COMMIT_A).duplication).toMatchObject({ duplicatedLines: c.duplicatedLines, totalLines: c.totalLines });
  });

  it('answers an empty denominator with a zero share', () => {
    analyse(db, [{ path: 'docs/a.md', content: '# a\n' }, { path: 'src/gen.js', content: BASE, generated: true }]);
    expect(getDuplicationCoverage(db, COMMIT_A)).toMatchObject({ available: true, totalLines: 0, duplicatedLines: 0, share: 0 });
    expect(getDuplication(db, COMMIT_A)).toMatchObject({ available: true, total: 0, clusters: [] });
  });

  it('serves pair evidence for a renamed copy from the stored analysed revision', () => {
    analyse(db);
    const group = getDuplication(db, COMMIT_A).clusters.find((c) => c.instances.some((i) => i.path === 'src/invoices/renamed.js'));
    const member = group.instances.find((i) => i.path === 'src/invoices/renamed.js');
    const e = getDuplicationEvidence(db, COMMIT_A, { clusterId: group.clusterId, evidenceId: member.evidenceId ?? 1 });
    expect(e).toMatchObject({ available: true, found: true, sharedTokens: group.sharedTokens });
    expect(['structural', 'changed_literal']).toContain(e.matchKind);
    const side = e.anchor.path === 'src/invoices/renamed.js' ? e.anchor : e.member;
    expect(side.text.slice(side.matchStart, side.matchEnd)).toBe(RENAMED.slice(side.startOffset, side.endOffset));
    expect(e.identifierChanges.total).toBeGreaterThan(0);
    expect(e.tokens.status).toBe('available');
    expect(e.tokens.pairs.some((p) => p.change === 'identifier')).toBe(true);

    // A working-tree edit does not change the evidence.
    fs.mkdirSync(path.join(t.repoPath, 'src/invoices'), { recursive: true });
    fs.writeFileSync(path.join(t.repoPath, 'src/invoices/renamed.js'), '// edited\n');
    invalidateDuplicationCaches();
    expect(getDuplicationEvidence(db, COMMIT_A, { clusterId: group.clusterId, evidenceId: member.evidenceId ?? 1 })).toEqual(e);
  });

  it('refreshes cached results after a reanalysis', () => {
    analyse(db);
    const before = getDuplication(db, COMMIT_A);
    db.prepare("DELETE FROM raw_tree_entry WHERE commit_sha = ? AND path IN ('tests/orders.test.js', 'src/orders/exact.js')").run(COMMIT_A);
    db.transaction(() => runTransform({ db, commitSha: COMMIT_A }))();
    const after = getDuplication(db, COMMIT_A);
    expect(after).not.toEqual(before);
    const paths = new Set(after.clusters.flatMap((c) => c.instances.map((i) => i.path)));
    expect(paths.has('tests/orders.test.js')).toBe(false);
  });
});
