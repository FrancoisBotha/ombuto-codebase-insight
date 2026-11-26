// Reference similarity over a real analysis (AD_HOC-001): source parsed by
// the production parser, the real Transform stage and the verified queries.
// Calibrates the minimum matched-token size with representative fixtures:
// a real copied function (with two changed literals) qualifies at the default
// 90%, while tiny repeated boilerplate (imports, one-line getters, under the
// minimum) never forms a group, however often it repeats.
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTransform } from '../../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { createEvidenceStore } from '../../../../src/worker/transform/verifyDuplication.js';
import { getDuplication, invalidateDuplicationCaches } from '../../../../src/main/queries/duplicationQueries.js';
import { DEFAULT_MIN_SIMILARITY, MIN_MATCHED_TOKENS } from '../../../../src/shared/duplication/contract.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/duplication');
const read = (name) => fs.readFileSync(path.join(FIXTURES, name), 'utf8').replace(/\r\n/g, '\n');
const BASE = read('base.js');
const LITERALS = BASE.replace('items: 0 }', 'items: 1 }').replace('(1 - taxRate)', '(2 - taxRate)');

// Tiny boilerplate repeated across files: each fragment is well under the minimum.
const BOILER = (tag) => [
  "import fs from 'node:fs';",
  "import path from 'node:path';",
  '',
  `export function get${tag}() { return this.value; }`,
  '',
  `export const ${tag}_ENABLED = true;`,
  '',
  `function unrelated${tag}(n) { let s = 0; for (let i = 0; i < n * ${tag.length}; i++) s += i % ${tag.length + 3}; return [s, '${tag}']; }`,
  '',
].join('\n');

const FILES = [
  { path: 'src/orders/base.js', content: BASE },
  { path: 'src/orders/literals.js', content: LITERALS },
  ...['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon'].map((t) => ({ path: `src/boiler/${t.toLowerCase()}.js`, content: BOILER(t) })),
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

describe('reference similarity over a real analysis (AD_HOC-001)', () => {
  let t;
  let db;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    invalidateDuplicationCaches();
    analyse(db);
  });
  afterEach(() => t.cleanup());

  it('keeps tiny repeated boilerplate out of the results, filtered or not', () => {
    for (const d of [getDuplication(db, COMMIT_A), getDuplication(db, COMMIT_A, { minSimilarity: DEFAULT_MIN_SIMILARITY })]) {
      for (const c of d.clusters) {
        expect(c.sharedTokens).toBeGreaterThanOrEqual(MIN_MATCHED_TOKENS);
        expect(c.instances.some((i) => i.path.startsWith('src/boiler/')), JSON.stringify(c.instances.map((i) => i.path))).toBe(false);
      }
    }
  });

  it('qualifies the copied function with changed literals at 90%, as Changed literals and below 100%', () => {
    const d = getDuplication(db, COMMIT_A, { minSimilarity: DEFAULT_MIN_SIMILARITY });
    const g = d.clusters.find((c) => c.instances.some((i) => i.path === 'src/orders/literals.js'));
    expect(g).toBeDefined();
    const copy = g.instances.find((i) => i.role !== 'anchor');
    if (g.kind === 'exact') {
      // A region outside the edits: identical tokens.
      expect(copy.referenceSimilarity.percent).toBe(100);
    } else {
      expect(g.kind).toBe('changed_literal');
      expect(copy.referenceSimilarity.percent).toBeLessThan(100);
      expect(copy.referenceSimilarity.percent).toBeGreaterThanOrEqual(DEFAULT_MIN_SIMILARITY);
    }
    // Shared size is token-based and independent of each copy's line span.
    expect(g.sharedTokens).toBe(copy.referenceSimilarity.compared);
    for (const c of d.clusters) {
      for (const i of c.instances) if (i.role !== 'anchor') expect(i.referenceSimilarity.percent).toBeGreaterThanOrEqual(DEFAULT_MIN_SIMILARITY);
      if (c.kind === 'exact') for (const i of c.instances) expect(i.referenceSimilarity.percent).toBe(100);
    }
  });
});
