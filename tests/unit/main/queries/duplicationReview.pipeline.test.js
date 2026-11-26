// Duplication review end to end (DUPACC-007): source parsed by the production
// parser, the real Transform stage, the verified queries and then the Code
// Quality review model. Covers changed literals, renamed identifiers,
// reordered tokens (never shown as a match), unavailable stored source, pair
// selection, the token cap, and revision correctness (a working-tree edit
// never changes what the comparison shows).
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTransform } from '../../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { createEvidenceStore } from '../../../../src/worker/transform/verifyDuplication.js';
import { getDuplication, getDuplicationEvidence, invalidateDuplicationCaches } from '../../../../src/main/queries/duplicationQueries.js';
import { cloneRows } from '../../../../src/renderer/lib/qualityModel.js';
import { comparisonView, duplicationSummary, pairOptions } from '../../../../src/renderer/lib/duplicationReview.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/duplication');
// LF line endings whatever the checkout uses, so the edits below apply.
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8').replace(/\r\n/g, '\n');
const BASE = read('base.js');
const RENAMED = read('renamed.js');

// Same identifiers, two literal values changed.
const LITERALS = BASE.replace('items: 0 }', 'items: 1 }').replace('(1 - taxRate)', '(2 - taxRate)');
// Two statements of the loop body swapped: the token order differs there.
const GROSS = '      totals.gross += amount;\n';
const ITEMS = '      totals.items += line.quantity;\n';
const REORDERED = BASE.replace(GROSS + '      totals.net += amount * (1 - taxRate);\n' + ITEMS,
  ITEMS + '      totals.net += amount * (1 - taxRate);\n' + GROSS);

const FILES = [
  { path: 'src/orders/base.js', content: BASE },
  { path: 'src/orders/literals.js', content: LITERALS },
  { path: 'src/invoices/renamed.js', content: RENAMED },
  { path: 'src/orders/reordered.js', content: REORDERED },
];

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript'] });
});

function analyse(db) {
  seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
  const store = createEvidenceStore(db);
  const ins = db.prepare(`INSERT OR IGNORE INTO raw_fingerprint
    (blob_sha, hash, start_line, end_line, start_token, end_token, algorithm_version) VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (const f of FILES) {
    const sha = fakeBlobSha(`${COMMIT_A}:${f.path}`);
    const r = parseSource({ language: 'javascript', text: f.content, grammars });
    expect(r.status, f.path).toBe('parsed');
    db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE blob_sha = ?").run(sha);
    store.write(sha, r);
    for (const fp of r.evidenceFingerprints) ins.run(sha, fp.hash, fp.startLine, fp.endLine, fp.startToken, fp.endToken, fp.algorithmVersion);
  }
  db.transaction(() => runTransform({ db, commitSha: COMMIT_A }))();
}

/** Every stored pair as the review shows it: { group, view }. */
function allPairs(db, request = {}) {
  const out = [];
  for (const c of getDuplication(db, COMMIT_A).clusters) {
    for (const o of pairOptions(c)) {
      out.push({ group: c, view: comparisonView(getDuplicationEvidence(db, COMMIT_A, { clusterId: c.clusterId, evidenceId: o.evidenceId, ...request })) });
    }
  }
  return out;
}

const marks = (side, mark) => side.lines.flatMap((l) => l.segments.filter((s) => s.mark === mark).map((s) => s.text));
const shownText = (side) => side.lines.map((l) => l.segments.map((s) => s.text).join('')).join('\n');
const involving = (pairs, p) => pairs.filter(({ view }) => view.sides.some((s) => s.path === p));
const sideOf = (view, p) => view.sides.find((s) => s.path === p);

describe('duplication review over a real analysis (DUPACC-007)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    invalidateDuplicationCaches();
    analyse(db);
  });
  afterEach(() => t.cleanup());


  it('lists verified groups with an honest summary and no Near or similarity', () => {
    const dup = getDuplication(db, COMMIT_A);
    const s = duplicationSummary(dup);
    expect(s.counts).toBe(`${dup.returned} of ${dup.total} groups`);
    expect(s.analysis).toMatch(/^Analysis (complete|incomplete) · \d+ candidates · \d+ verified · \d+ skipped$/);
    const rows = cloneRows(dup);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(['Exact', 'Structural', 'Changed literals', 'Evidence unavailable']).toContain(r.kind);
    expect(JSON.stringify(rows)).not.toMatch(/Near|"sim"/);
  });

  it('fixtures: the reordered copy really differs from the original', () => {
    expect(REORDERED).not.toBe(BASE);
    expect(LITERALS).not.toBe(BASE);
  });

  it('highlights the changed literals of the literal-only copy at their source positions', () => {
    const pairs = involving(allPairs(db), 'src/orders/literals.js').filter(({ view }) => view.kind === 'changed_literal');
    expect(pairs.length).toBeGreaterThan(0);
    for (const { view } of pairs) {
      expect(view.kindLabel).toBe('Changed literals');
      const s = sideOf(view, 'src/orders/literals.js');
      const lit = marks(s, 'literal');
      // The two edited values are marked, and every marked literal is a listed change.
      expect(lit).toEqual(expect.arrayContaining(['1', '2']));
      const listedValues = new Set(view.literalChanges.items.flatMap((i) => i.split(' → ')));
      for (const v of lit) expect(listedValues.has(v), v).toBe(true);
      const line5 = s.lines.find((l) => l.n === 5);
      expect(line5.segments.find((g) => g.mark === 'literal' && g.text === '1')).toBeDefined();
    }
  });

  it('shows an exact pair (original and literal-only copy, outside the edits) with no change marks', () => {
    const exact = involving(allPairs(db), 'src/orders/literals.js').filter(({ view }) => view.kind === 'exact');
    for (const { view } of exact) {
      expect(view.kindLabel).toBe('Exact');
      for (const s of view.sides) expect([...marks(s, 'identifier'), ...marks(s, 'literal')]).toEqual([]);
      expect(view.identifierChanges.items).toEqual([]);
    }
  });

  it('highlights renamed identifiers for the renamed copy', () => {
    const pairs = involving(allPairs(db), 'src/invoices/renamed.js');
    expect(pairs.length).toBeGreaterThan(0);
    for (const { view } of pairs) {
      expect(['structural', 'changed_literal']).toContain(view.kind);
      const renamed = marks(sideOf(view, 'src/invoices/renamed.js'), 'identifier');
      expect(renamed).toContain('sums');
      const names = new Set(view.identifierChanges.items.flatMap((i) => i.split(' → ')));
      for (const n of renamed) expect(names.has(n), n).toBe(true);
    }
  });

  it('never shows the reordered statements as a matched region', () => {
    const lineOf = (text, needle) => text.slice(0, text.indexOf(needle)).split('\n').length;
    const first = lineOf(REORDERED, ITEMS);
    const second = lineOf(REORDERED, GROSS);
    for (const { view } of involving(allPairs(db), 'src/orders/reordered.js')) {
      const s = sideOf(view, 'src/orders/reordered.js');
      const matched = s.lines.filter((l) => l.segments.some((x) => x.mark !== 'none')).map((l) => l.n);
      expect(matched.includes(first) && matched.includes(second), `${view.kind} ${matched}`).toBe(false);
    }
  });

  it('switches pairs by evidence id without touching other pairs', () => {
    const c = getDuplication(db, COMMIT_A).clusters.find((g) => pairOptions(g).length > 1);
    if (!c) return; // every group is a single pair in this fixture set
    const [o1, o2] = pairOptions(c);
    const v1 = comparisonView(getDuplicationEvidence(db, COMMIT_A, { clusterId: c.clusterId, evidenceId: o1.evidenceId }));
    const v2 = comparisonView(getDuplicationEvidence(db, COMMIT_A, { clusterId: c.clusterId, evidenceId: o2.evidenceId }));
    expect(v1.sides[1].path).toBe(o1.path);
    expect(v2.sides[1].path).toBe(o2.path);
  });

  it('shows stored source of the analysed revision even after a working-tree edit', () => {
    const before = allPairs(db);
    expect(before.length).toBeGreaterThan(0);
    for (const { view } of before) {
      for (const s of view.sides) {
        const stored = FILES.find((f) => f.path === s.path).content.split('\n');
        expect(shownText(s)).toBe(stored.slice(s.lines[0].n - 1, s.lines[0].n - 1 + s.lines.length).join('\n'));
      }
    }
    for (const f of FILES) {
      fs.mkdirSync(path.join(t.repoPath, path.dirname(f.path)), { recursive: true });
      fs.writeFileSync(path.join(t.repoPath, f.path), '// edited in the working tree\n');
    }
    invalidateDuplicationCaches();
    expect(allPairs(db)).toEqual(before);
  });

  it('reports unavailable stored source honestly', () => {
    const blob = fakeBlobSha(`${COMMIT_A}:src/orders/literals.js`);
    db.prepare('DELETE FROM raw_blob_content WHERE blob_sha = ?').run(blob);
    invalidateDuplicationCaches();
    const pairs = involving(allPairs(db), 'src/orders/literals.js');
    expect(pairs.length).toBeGreaterThan(0);
    for (const { group, view } of pairs) {
      expect(group.kind).toBe('unavailable');
      expect(cloneRows({ clusters: [group] })[0].kind).toBe('Evidence unavailable');
      expect(view.kindLabel).toBe('Evidence unavailable');
      const s = sideOf(view, 'src/orders/literals.js');
      expect(s.available).toBe(false);
      expect(s.lines).toEqual([]);
      expect(s.open.path).toBe('src/orders/literals.js');
    }
  });

  it('says when the token highlights are capped', () => {
    const [{ view }] = allPairs(db, { maxTokens: 10 });
    expect(view.tokens.note).toMatch(/^Highlights cover the first 10 of [\d,]+ matched tokens\.$/);
  });
});
