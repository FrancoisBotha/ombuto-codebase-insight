// Ask retrieval (ASK-005, FR-062): FTS5 over raw_content_fts plus the
// raw_symbol name index for one commit, ranked, merged per file, optionally
// scoped to one file, and trimmed to a token budget the caller supplies.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { retrieve, buildFtsQuery, extractTerms, estimateTokens } from '../../../../src/main/ai/retrieval.js';
import { makeTempDb, seedCommit, seedSymbol, fakeBlobSha, COMMIT_A, COMMIT_B } from '../queries/seedInsightDb.js';

const lines = (n, fill) => Array.from({ length: n }, (_, i) => fill(i + 1));

// src/auth/session.js: createSession is a 10-line function (lines 3-12) that
// mentions token twice; the rest of the file is filler.
const SESSION_JS = [
  '// session handling',
  '',
  'export function createSession(user) {',
  '  const token = sign(user.id);',
  '  const expires = Date.now() + TTL;',
  '  store.put(token, { user, expires });',
  '  audit("login", user.id);',
  '  metrics.inc("sessions");',
  '  cache.warm(user);',
  '  emit("created");',
  '  return token;',
  '}',
  ...lines(40, (i) => `const filler${i} = ${i};`),
  '',
].join('\n');

// src/auth/login.js: two token mentions far apart (lines 5 and 40), and two
// close together (lines 20 and 22) that must merge into one snippet.
const LOGIN_JS = [
  ...lines(60, (i) => {
    if (i === 5) return 'const token = readToken();';
    if (i === 20) return 'if (!token) fail();';
    if (i === 22) return 'refresh(token);';
    if (i === 40) return 'log(token);';
    return `step${i}();`;
  }),
  '',
].join('\n');

const NOTES_MD = ['# Notes', '', 'Rotate the signing key monthly.', ''].join('\n');

const FILES_A = [
  { path: 'src/auth/session.js', content: SESSION_JS },
  { path: 'src/auth/login.js', content: LOGIN_JS },
  { path: 'docs/notes.md', content: NOTES_MD },
  { path: 'assets/logo.png', binary: true, bytes: 100 },
];

// COMMIT_B is another analysed commit whose unique words must never leak into
// a COMMIT_A answer (and vice versa).
const FILES_B = [{ path: 'old/legacy.js', content: 'function legacyWidget() { return quuxolotl; }\n' }];

const sha = (commit, p) => fakeBlobSha(`${commit}:${p}`);
const BIG = 100_000;

describe('ai/retrieval', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: FILES_A });
    seedSymbol(db, { blobSha: sha(COMMIT_A, 'src/auth/session.js'), kind: 'function', name: 'createSession', isExported: true, startLine: 3, endLine: 12 });
    seedSymbol(db, { blobSha: sha(COMMIT_A, 'src/auth/login.js'), kind: 'function', name: 'readToken', startLine: 5, endLine: 5 });
    seedCommit(db, { commitSha: COMMIT_B, files: FILES_B });
    seedSymbol(db, { blobSha: sha(COMMIT_B, 'old/legacy.js'), kind: 'function', name: 'legacyWidget', startLine: 1, endLine: 1 });
  });
  afterEach(() => t.cleanup());

  describe('safe FTS5 query', () => {
    it('quotes every term and drops FTS operators, punctuation and stop words', () => {
      const q = buildFtsQuery('How does "createSession" AND NEAR(token* ^col:x) work? -- DROP TABLE raw_blob;');
      expect(q).toBeTypeOf('string');
      for (const part of q.split(' OR ')) expect(part).toMatch(/^"[\p{L}\p{N}_]+"$/u);
      expect(q).toContain('"createsession"');
      expect(q).toContain('"token"');
      expect(q).not.toContain('"how"');
      expect(q).not.toMatch(/[*^:();-]/);
    });

    it('returns null when the question has no searchable terms', () => {
      expect(buildFtsQuery('?? "" ** (( ))')).toBeNull();
      expect(buildFtsQuery('')).toBeNull();
      expect(buildFtsQuery(null)).toBeNull();
    });

    it('splits camelCase and snake_case identifiers into extra terms', () => {
      const terms = extractTerms('where is createSession or read_token_now?');
      expect(terms).toEqual(expect.arrayContaining(['createsession', 'create', 'session', 'read_token_now', 'read', 'token']));
    });

    it('never throws on FTS-hostile input and returns an empty result when nothing is searchable', () => {
      const hostile = ['"', '"unterminated', 'NEAR(', 'a AND OR NOT', '*', '^^^', 'col:"x"', ')))', "'; DROP TABLE raw_symbol; --", '\u0000\u0001'];
      for (const question of hostile) {
        expect(() => retrieve(db, { question, commitSha: COMMIT_A, tokenBudget: BIG })).not.toThrow();
      }
      const r = retrieve(db, { question: '?? ** ((', commitSha: COMMIT_A, tokenBudget: BIG });
      expect(r.snippets).toEqual([]);
      expect(r.filesRead).toBe(0);
      expect(r.linesRead).toBe(0);
      // The tables are still there after the "DROP" questions.
      expect(db.prepare('SELECT count(*) AS n FROM raw_symbol').get().n).toBe(3);
    });

    it('still finds code when the term is wrapped in FTS syntax', () => {
      const r = retrieve(db, { question: 'NEAR("createSession"*)', commitSha: COMMIT_A, tokenBudget: BIG });
      expect(r.snippets[0].path).toBe('src/auth/session.js');
    });
  });

  describe('snippets and ranking', () => {
    it('returns snippets with path, blobSha, line range, text, score and source', () => {
      const r = retrieve(db, { question: 'How is createSession implemented?', commitSha: COMMIT_A, tokenBudget: BIG });
      expect(r.snippets.length).toBeGreaterThan(0);
      const s = r.snippets[0];
      expect(Object.keys(s).sort()).toEqual(['blobSha', 'endLine', 'path', 'score', 'source', 'startLine', 'text']);
      expect(s.path).toBe('src/auth/session.js');
      expect(s.blobSha).toBe(sha(COMMIT_A, 'src/auth/session.js'));
      const fileLines = SESSION_JS.split('\n');
      expect(s.text).toBe(fileLines.slice(s.startLine - 1, s.endLine).join('\n'));
      expect(s.score).toBeGreaterThan(0);
      expect(['fts', 'symbol', 'fts+symbol']).toContain(s.source);
    });

    it('a symbol-name hit covers the whole declaration and combines with the FTS hit', () => {
      const r = retrieve(db, { question: 'createSession', commitSha: COMMIT_A, tokenBudget: BIG });
      const s = r.snippets.find((x) => x.path === 'src/auth/session.js');
      expect(s.source).toBe('fts+symbol');
      expect(s.startLine).toBeLessThanOrEqual(3);
      expect(s.endLine).toBeGreaterThanOrEqual(12);
    });

    it('ranks a file with symbol and FTS hits above files with FTS hits alone, highest score first', () => {
      const r = retrieve(db, { question: 'readToken token', commitSha: COMMIT_A, tokenBudget: BIG });
      expect(r.snippets[0].path).toBe('src/auth/login.js');
      expect(r.snippets[0].source).toBe('fts+symbol');
      expect(r.snippets[0].startLine).toBeLessThanOrEqual(5);
      expect(r.snippets[0].endLine).toBeGreaterThanOrEqual(5);
      const scores = r.snippets.map((s) => s.score);
      expect(scores).toEqual([...scores].sort((a, b) => b - a));
      expect(r.snippets.some((s) => s.path === 'src/auth/session.js' && s.source === 'fts')).toBe(true);
    });

    it('FTS-only hits come from every matching file and are sourced fts', () => {
      const r = retrieve(db, { question: 'token', commitSha: COMMIT_A, tokenBudget: BIG });
      // login.js and session.js both mention token; notes.md does not. No symbol is
      // named "token", so every snippet is an FTS (bm25-scored) hit.
      const paths = new Set(r.snippets.map((s) => s.path));
      expect(paths).toEqual(new Set(['src/auth/login.js', 'src/auth/session.js']));
      for (const s of r.snippets) expect(s.source).toBe('fts');
    });

    it('merges overlapping or adjacent ranges within a file', () => {
      const r = retrieve(db, { question: 'token', commitSha: COMMIT_A, tokenBudget: BIG });
      const login = r.snippets.filter((s) => s.path === 'src/auth/login.js').sort((a, b) => a.startLine - b.startLine);
      // Lines 20 and 22 sit in one window; 5 and 40 are separate windows.
      expect(login.filter((s) => s.startLine <= 20 && s.endLine >= 22)).toHaveLength(1);
      expect(login.length).toBeGreaterThanOrEqual(2);
      for (let i = 1; i < login.length; i++) expect(login[i].startLine).toBeGreaterThan(login[i - 1].endLine + 1);
      // No two snippets from any file overlap.
      const byPath = Object.groupBy(r.snippets, (s) => s.path);
      for (const list of Object.values(byPath)) {
        list.sort((a, b) => a.startLine - b.startLine);
        for (let i = 1; i < list.length; i++) expect(list[i].startLine).toBeGreaterThan(list[i - 1].endLine);
      }
    });
  });

  describe('file scope (Ask About File)', () => {
    it('restrict returns snippets from that file only', () => {
      const r = retrieve(db, { question: 'readToken token', commitSha: COMMIT_A, tokenBudget: BIG, scope: { path: 'src/auth/session.js', mode: 'restrict' } });
      expect(r.snippets.length).toBeGreaterThan(0);
      for (const s of r.snippets) expect(s.path).toBe('src/auth/session.js');
    });

    it('restrict falls back to the top of the file when nothing in it matches', () => {
      const r = retrieve(db, { question: 'what does this file do', commitSha: COMMIT_A, tokenBudget: BIG, scope: { path: 'docs/notes.md', mode: 'restrict' } });
      expect(r.snippets).toHaveLength(1);
      expect(r.snippets[0]).toMatchObject({ path: 'docs/notes.md', startLine: 1, source: 'scope' });
    });

    it('boost keeps other files but ranks the scoped file first', () => {
      const plain = retrieve(db, { question: 'readToken token', commitSha: COMMIT_A, tokenBudget: BIG });
      expect(plain.snippets[0].path).toBe('src/auth/login.js');
      const boosted = retrieve(db, { question: 'readToken token', commitSha: COMMIT_A, tokenBudget: BIG, scope: { path: 'src/auth/session.js', mode: 'boost' } });
      expect(boosted.snippets[0].path).toBe('src/auth/session.js');
      expect(boosted.snippets.some((s) => s.path === 'src/auth/login.js')).toBe(true);
    });

    it('defaults to boost when only a path is given', () => {
      const r = retrieve(db, { question: 'readToken token', commitSha: COMMIT_A, tokenBudget: BIG, scope: { path: 'src/auth/session.js' } });
      expect(r.snippets[0].path).toBe('src/auth/session.js');
      expect(r.snippets.some((s) => s.path === 'src/auth/login.js')).toBe(true);
    });
  });

  describe('token budget', () => {
    it('estimates tokens from text length', () => {
      expect(estimateTokens('')).toBe(0);
      expect(estimateTokens('abcd')).toBe(1);
      expect(estimateTokens('abcde')).toBe(2);
      expect(estimateTokens('x'.repeat(400))).toBe(100);
    });

    it('requires a positive token budget from the caller', () => {
      expect(() => retrieve(db, { question: 'token', commitSha: COMMIT_A })).toThrow(/tokenBudget/);
      expect(() => retrieve(db, { question: 'token', commitSha: COMMIT_A, tokenBudget: 0 })).toThrow(/tokenBudget/);
    });

    it('trims snippets to the budget and reports tokens, files and lines read', () => {
      const full = retrieve(db, { question: 'token createSession', commitSha: COMMIT_A, tokenBudget: BIG });
      expect(full.tokensUsed).toBeLessThanOrEqual(BIG);
      const budget = Math.floor(full.tokensUsed / 3);
      const small = retrieve(db, { question: 'token createSession', commitSha: COMMIT_A, tokenBudget: budget });
      expect(small.tokenBudget).toBe(budget);
      expect(small.tokensUsed).toBeLessThanOrEqual(budget);
      expect(small.tokensUsed).toBeGreaterThan(0);
      expect(small.linesRead).toBeLessThan(full.linesRead);
      // The best snippet survives (whole or trimmed from its end).
      expect(small.snippets[0].path).toBe(full.snippets[0].path);
      expect(small.snippets[0].startLine).toBe(full.snippets[0].startLine);
      // Reported totals match the snippets returned.
      const lineSum = small.snippets.reduce((n, s) => n + (s.endLine - s.startLine + 1), 0);
      expect(small.linesRead).toBe(lineSum);
      expect(small.filesRead).toBe(new Set(small.snippets.map((s) => s.path)).size);
      for (const s of small.snippets) expect(s.text.split('\n')).toHaveLength(s.endLine - s.startLine + 1);
    });

    it('trims a snippet that does not fit whole to the lines that do', () => {
      const full = retrieve(db, { question: 'createSession', commitSha: COMMIT_A, tokenBudget: BIG, scope: { path: 'src/auth/session.js', mode: 'restrict' } });
      const top = full.snippets[0];
      const budget = Math.ceil(full.tokensUsed / 2);
      const r = retrieve(db, { question: 'createSession', commitSha: COMMIT_A, tokenBudget: budget, scope: { path: 'src/auth/session.js', mode: 'restrict' } });
      expect(r.snippets).toHaveLength(1);
      expect(r.snippets[0].startLine).toBe(top.startLine);
      expect(r.snippets[0].endLine).toBeLessThan(top.endLine);
      expect(r.tokensUsed).toBeLessThanOrEqual(budget);
    });

    it('returns nothing when the budget is too small for any snippet', () => {
      const r = retrieve(db, { question: 'token', commitSha: COMMIT_A, tokenBudget: 1 });
      expect(r.snippets).toEqual([]);
      expect(r.tokensUsed).toBe(0);
    });
  });

  describe('commit scope', () => {
    it('only searches blobs in the given commit tree', () => {
      const a = retrieve(db, { question: 'quuxolotl legacyWidget', commitSha: COMMIT_A, tokenBudget: BIG });
      expect(a.snippets).toEqual([]);
      const b = retrieve(db, { question: 'quuxolotl legacyWidget', commitSha: COMMIT_B, tokenBudget: BIG });
      expect(b.snippets.map((s) => s.path)).toEqual(['old/legacy.js']);
      expect(b.snippets[0].source).toBe('fts+symbol');
    });

    it('excluded paths (never in raw_tree_entry) are absent even when their content is indexed', () => {
      // Content and symbols exist for a blob that no tree entry of COMMIT_A points to,
      // which is what an excluded path looks like after Extract files (epic 15).
      const orphan = fakeBlobSha('excluded');
      db.prepare("INSERT INTO raw_blob (blob_sha, size_bytes, line_count, parse_status) VALUES (?, 10, 1, 'parsed')").run(orphan);
      db.prepare('INSERT INTO raw_blob_content (blob_sha, content) VALUES (?, ?)').run(orphan, 'function secretSauce() { token }\n');
      seedSymbol(db, { blobSha: orphan, kind: 'function', name: 'secretSauce' });
      const r = retrieve(db, { question: 'secretSauce token', commitSha: COMMIT_A, tokenBudget: BIG });
      for (const s of r.snippets) expect(s.blobSha).not.toBe(orphan);
      expect(r.snippets.length).toBeGreaterThan(0);
    });

    it('requires a commit sha', () => {
      expect(() => retrieve(db, { question: 'token', tokenBudget: BIG })).toThrow(/commitSha/);
    });
  });
});
