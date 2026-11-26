import { beforeAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import fs from 'node:fs';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { verifyCandidate, createEvidenceStore } from '../../../../src/worker/transform/verifyDuplication.js';
import { DUPLICATION_VERSION } from '../../../../src/shared/duplication/contract.js';
import { runExtractFiles } from '../../../../src/worker/stages/extractFiles.js';
import { migrateInPlace, DEFAULT_DDL_PATH } from '../../../../src/shared/db/insightDb.js';

let grammars;
beforeAll(async () => { grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'python', 'ruby'] }); });
const parse = (text, language = 'javascript') => parseSource({ text, language, grammars });
const candidate = (text, language = 'javascript') => {
  const result = parse(text, language);
  return { language, algorithmVersion: DUPLICATION_VERSION, hash: 123, startToken: 0,
    endToken: result.duplicationTokens?.length, tokens: result.duplicationTokens };
};
const compare = (a, b) => verifyCandidate(candidate(a), candidate(b));

describe('ordered duplication evidence', () => {
  it('migrates schema 39 and invalidates extraction lacking grammar evidence', () => {
    const db = new Database(':memory:');
    try {
      db.exec(fs.readFileSync(DEFAULT_DDL_PATH, 'utf8').replace(/^CREATE TABLE raw_duplication_syntax \([\s\S]*?^\);\r?\n/gm, ''));
      db.exec("INSERT INTO schema_meta VALUES ('schema_version', '39'), ('extract_version', '27')");
      expect(migrateInPlace(db, '39', DEFAULT_DDL_PATH)).toBe(true);
      expect(db.prepare("SELECT name FROM sqlite_schema WHERE name = 'raw_duplication_syntax'").get()).toBeTruthy();
      expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'extract_version'").get().value).toBe('duplication_tokens_required');
    } finally { db.close(); }
  });
  it('indexes shared blobs once and reuses persisted tokens on subsequent extraction', () => {
    const db = new Database(':memory:');
    try {
      db.exec(fs.readFileSync('docs/Data Model/Schema.ddl', 'utf8'));
      const sha = 'a'.repeat(40); const commitSha = 'b'.repeat(40);
      db.prepare('INSERT INTO raw_snapshot (commit_sha, committed_at, analysed_at) VALUES (?, 0, 0)').run(commitSha);
      const source = 'send(value, "allow");'.repeat(10);
      let reads = 0;
      const deps = { grammars, runGitSync: args => {
        if (args[0] === 'ls-tree') return { stdout: Buffer.from(['a.js', 'b.js', 'c.ts'].map(p => `100644 blob ${sha} ${Buffer.byteLength(source)}\t${p}\0`).join('')) };
        reads++;
        return { stdout: Buffer.from(`${sha} blob ${Buffer.byteLength(source)}\n${source}\n`) };
      } };
      const ctx = { db, commitSha, repoPath: '.' };
      const count = runExtractFiles(ctx, deps);
      const tokens = db.prepare('SELECT * FROM raw_duplication_token ORDER BY token_index').all();
      expect(tokens.length).toBe(parse(source).duplicationTokens.length);
      const f = db.prepare('SELECT * FROM raw_fingerprint LIMIT 1').get();
      expect(f.algorithm_version).toBe(DUPLICATION_VERSION);
      expect(f.end_token - f.start_token).toBe(30);
      expect(db.prepare('SELECT count(*) AS n FROM raw_fingerprint').get().n).toBe(parse(source).evidenceFingerprints.length);
      expect(runExtractFiles(ctx, deps)).toBe(count);
      expect(reads).toBe(1);
      expect(db.prepare('SELECT * FROM raw_duplication_token ORDER BY token_index').all()).toEqual(tokens);
    } finally { db.close(); }
  });
  it('retains source spelling, punctuation, UTF-16 ranges and indexed windows', () => {
    const source = 'const emoji = "😀";\n' + 'send(value, "allow");\n'.repeat(20);
    const result = parse(source);
    expect(result.duplicationTokens.length).toBeGreaterThan(50);
    result.duplicationTokens.forEach((t, i) => {
      expect(t.tokenIndex).toBe(i);
      expect(source.slice(t.startOffset, t.endOffset)).toBe(t.text);
    });
    expect(result.duplicationTokens.map(t => t.text)).toContain(',');
    expect(result.evidenceFingerprints[0]).toMatchObject({ algorithmVersion: DUPLICATION_VERSION });
    for (const f of result.evidenceFingerprints) expect(f.endToken - f.startToken).toBe(30);
  });
  it('rejects controlled equal-hash different syntax and mixed languages', () => {
    expect(compare('a += b;', 'a -= b;').matchKind).toBe('different');
    expect(verifyCandidate(candidate('a = b;'), candidate('a = b;', 'typescript')).matchKind).toBe('unavailable');
    expect(compare('send(a,b);', 'send(a + b);').matchKind).toBe('different');
    expect(verifyCandidate(candidate('a=b;'), { ...candidate('a=b;'), algorithmVersion: 'legacy' }).matchKind).toBe('unavailable');
  });
  it('does not erase grammar-significant indentation or automatic statement boundaries', () => {
    const a = 'if ready:\n  send(value)\n  finish()\n';
    const b = 'if ready:\n  send(value)\nfinish()\n';
    expect(verifyCandidate(candidate(a, 'python'), candidate(b, 'python')).matchKind).toBe('different');
    expect(compare('function f(){ return value }', 'function f(){ return\nvalue }').matchKind).toBe('different');
    expect(verifyCandidate(candidate(a, 'python'), candidate(a.replaceAll('  ', '    '), 'python')).matchKind).toBe('exact');
  });
  it('verifies formatting and long comments, but never empty, strings or reordered assignments as exact', () => {
    expect(compare('a = b; send("ok");', `a /*${'comment\n'.repeat(1000)}*/ = b;\n send( "ok" );`).matchKind).toBe('exact');
    for (const [a, b] of [['send("allow");', 'send("deny");'], ['a = b;', 'b = a;'], ['a=1;b=2;', 'b=2;a=1;'], ['', '']]) {
      expect(compare(a, b).matchKind).not.toBe('exact');
    }
    expect(verifyCandidate(candidate('a=b;'), { ...candidate('a=b;'), tokens: null }).matchKind).toBe('unavailable');
    const malformed = candidate('a=b;');
    malformed.tokens[0] = null;
    expect(verifyCandidate(malformed, candidate('a=b;')).matchKind).toBe('unavailable');
  });
  it('returns bijective renaming and distinct literal evidence', () => {
    expect(compare('a = a + b;', 'x = x + y;')).toMatchObject({ matchKind: 'structural', identifierMap: { a: 'x', b: 'y' } });
    expect(compare('a = a + b;', 'x = y + y;').matchKind).toBe('different');
    expect(compare('send("allow");', 'send("deny");').literalChanges).toEqual([expect.objectContaining({ before: '"allow"', after: '"deny"' })]);
  });
  it.each([
    ['javascript', 'send(`hello ${a + b}`);', 'send(`hello ${a - b}`);'],
    ['python', 'send(f"hello {a + b}")', 'send(f"hello {a - b}")'],
    ['ruby', 'send("hello #{a + b}")', 'send("hello #{a - b}")'],
  ])('retains executable interpolation in %s', (lang, a, b) => {
    expect(verifyCandidate(candidate(a, lang), candidate(b, lang)).matchKind).toBe('different');
  });
  it('persists reusable blob evidence and resolves separate paths without parsing source', () => {
    const db = new Database(':memory:');
    try {
      db.exec(fs.readFileSync('docs/Data Model/Schema.ddl', 'utf8'));
      db.prepare("INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, is_binary, is_generated, parse_status) VALUES ('sha', 'javascript', 100, 1, 0, 0, 'parsed')").run();
      const source = 'send(value, "allow");'.repeat(20);
      db.prepare('INSERT INTO raw_blob_content (blob_sha, content) VALUES (?, ?)').run('sha', source);
      const store = createEvidenceStore(db);
      store.write('sha', parse(source));
      const f = parse(source).evidenceFingerprints[0];
      const a = store.read({ ...f, blobSha: 'sha', path: 'a.js', language: 'javascript' });
      const b = store.read({ ...f, blobSha: 'sha', path: 'b.js', language: 'javascript' });
      expect(verifyCandidate(a, b)).toMatchObject({ matchKind: 'exact', anchor: { path: 'a.js' }, member: { path: 'b.js' } });
      expect(store.read({ ...f, blobSha: 'sha', path: 'a.ts', language: 'typescript' }).tokens).toBeNull();
      store.write('sha', parse(source));
      expect(db.prepare('SELECT count(*) AS n FROM raw_duplication_token').get().n).toBe(parse(source).duplicationTokens.length);
      db.prepare("DELETE FROM raw_blob_content WHERE blob_sha = 'sha'").run();
      expect(store.read({ ...f, blobSha: 'sha', path: 'a.js', language: 'javascript' }).tokens).toBeNull();
    } finally { db.close(); }
  });
});
