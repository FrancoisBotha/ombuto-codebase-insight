// Code chunker for the "Embed code" stage (SEMRET-003, FR-101): one chunk per
// function/class from raw_symbol / raw_function ranges, line windows (the
// SEMRET-001 sizes) for files and regions without symbols, every chunk with
// path, blob and line range, and only included, non-generated text blobs.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  CHUNK_PARAMS,
  lineWindows,
  chunkSource,
  chunkCommit,
  loadChunkSources,
  embedText,
} from '../../../../src/worker/embed/chunker.js';
import { createPathMatcher } from '../../../../src/shared/files/pathExclusions.js';
import { encodeVector } from '../../../../src/shared/vectorBlob.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const lines = (n, make = (i) => `line ${i}`) => Array.from({ length: n }, (_, i) => make(i + 1)).join('\n') + '\n';

// A JS file with two functions and a class (with a method) plus top-level code.
const WITH_SYMBOLS = [
  "import { x } from './x.js';", // 1
  "import { y } from './y.js';", // 2
  'const LIMIT = 3;', // 3
  '', // 4
  'export function retryCharge(id) {', // 5
  '  if (!id) return null;', // 6
  '  return x(id);', // 7
  '}', // 8
  '', // 9
  'function backoff(n) {', // 10
  '  return 2 ** n;', // 11
  '}', // 12
  '', // 13
  'export class Ledger {', // 14
  '  add(entry) {', // 15
  '    this.items.push(entry);', // 16
  '  }', // 17
  '}', // 18
  '',
].join('\n');

// Symbols as stored: raw_symbol rows (+ raw_function for functions/methods).
const SYMBOLS = [
  { key: 'retry', kind: 'function', name: 'retryCharge', start: 5, end: 8, fn: true },
  { key: 'backoff', kind: 'function', name: 'backoff', start: 10, end: 12, fn: true },
  { key: 'ledger', kind: 'class', name: 'Ledger', start: 14, end: 18 },
  { key: 'add', kind: 'method', name: 'add', start: 15, end: 17, fn: true, parent: 'ledger' },
  { key: 'limit', kind: 'variable', name: 'LIMIT', start: 3, end: 3 },
];

function insertSymbols(db, blobSha, symbols) {
  const ids = {};
  const ins = db.prepare(
    'INSERT INTO raw_symbol (blob_sha, parent_id, kind, name, qualified_name, start_line, end_line) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  const insFn = db.prepare(
    `INSERT INTO raw_function (symbol_id, blob_sha, param_count, line_count, decision_points, max_nesting, nesting_weight, cognitive)
     VALUES (?, ?, 0, ?, 0, 0, 0, 0)`,
  );
  for (const s of symbols) {
    const parentId = s.parent ? ids[s.parent] : null;
    ids[s.key] = Number(ins.run(blobSha, parentId, s.kind, s.name, s.name, s.start, s.end).lastInsertRowid);
    if (s.fn) insFn.run(ids[s.key], blobSha, s.end - s.start + 1);
  }
  return ids;
}

describe('CHUNK_PARAMS', () => {
  it('uses the SEMRET-001 sizes', () => {
    expect(CHUNK_PARAMS).toMatchObject({ maxSymbolLines: 80, windowLines: 40, windowOverlap: 10, minGapLines: 3, maxChunkTokens: 512 });
    expect(Object.isFrozen(CHUNK_PARAMS)).toBe(true);
  });
});

describe('lineWindows', () => {
  it('cuts a range into overlapping windows that cover it exactly', () => {
    expect(lineWindows(1, 100, 40, 10)).toEqual([
      [1, 40],
      [31, 70],
      [61, 100],
    ]);
    expect(lineWindows(5, 9, 40, 10)).toEqual([[5, 9]]);
  });
});

describe('chunkSource', () => {
  it('gives one chunk per outermost function/class and windows for the uncovered lines', () => {
    const symbols = SYMBOLS.filter((s) => s.kind !== 'variable').map((s, i, arr) => ({
      kind: s.kind,
      name: s.name,
      startLine: s.start,
      endLine: s.end,
      parentIndex: s.parent ? arr.findIndex((p) => p.key === s.parent) : null,
    }));
    const chunks = chunkSource({ path: 'src/billing.js', blobSha: 'b1', text: WITH_SYMBOLS, symbols });
    expect(chunks.map((c) => [c.chunkKind, c.symbolName, c.startLine, c.endLine])).toEqual([
      ['window', null, 1, 3],
      ['function', 'retryCharge', 5, 8],
      ['function', 'backoff', 10, 12],
      ['class', 'Ledger', 14, 18],
    ]);
    for (const c of chunks) {
      expect(c.path).toBe('src/billing.js');
      expect(c.blobSha).toBe('b1');
    }
    expect(chunks[1].text).toBe(WITH_SYMBOLS.split('\n').slice(4, 8).join('\n'));
  });

  it('uses 40-line windows overlapping by 10 for a file without symbols', () => {
    const text = lines(100);
    const chunks = chunkSource({ path: 'notes.txt', blobSha: 'b2', text, symbols: [] });
    expect(chunks.map((c) => [c.chunkKind, c.symbolName, c.startLine, c.endLine])).toEqual([
      ['window', null, 1, 40],
      ['window', null, 31, 70],
      ['window', null, 61, 100],
    ]);
    expect(chunks[0].text.split('\n')).toHaveLength(40);
    expect(chunks[0].text.startsWith('line 1\n')).toBe(true);
  });

  it('skips gaps with fewer than 3 non-blank lines and trims blank edges', () => {
    const text = ['', 'a', 'b', '', 'function f() {', '}', '', '', 'c', 'd', 'e', '', ''].join('\n');
    const chunks = chunkSource({
      path: 'f.js',
      blobSha: 'b3',
      text,
      symbols: [{ kind: 'function', name: 'f', startLine: 5, endLine: 6, parentIndex: null }],
    });
    expect(chunks.map((c) => [c.chunkKind, c.startLine, c.endLine])).toEqual([
      ['function', 5, 6],
      ['window', 9, 11],
    ]);
  });

  it('descends into the children of a symbol longer than 80 lines, and windows a long leaf symbol', () => {
    const text = lines(200);
    const symbols = [
      { kind: 'class', name: 'Big', startLine: 1, endLine: 120, parentIndex: null },
      { kind: 'method', name: 'one', startLine: 2, endLine: 20, parentIndex: 0 },
      { kind: 'method', name: 'two', startLine: 22, endLine: 110, parentIndex: 0 },
      { kind: 'function', name: 'tail', startLine: 121, endLine: 200, parentIndex: null },
    ];
    const chunks = chunkSource({ path: 'big.js', blobSha: 'b4', text, symbols });
    expect(chunks.map((c) => [c.chunkKind, c.symbolName, c.startLine, c.endLine])).toEqual([
      ['method', 'one', 2, 20],
      ['method', 'two', 22, 101],
      ['method', 'two', 92, 110],
      ['window', null, 111, 120],
      ['function', 'tail', 121, 200],
    ]);
  });

  it('returns no chunks for empty or blank text', () => {
    expect(chunkSource({ path: 'e.js', blobSha: 'b5', text: '', symbols: [] })).toEqual([]);
    expect(chunkSource({ path: 'e.js', blobSha: 'b5', text: '\n\n  \n', symbols: [] })).toEqual([]);
  });
});

describe('embedText', () => {
  it('puts the path and symbol on the first line, then the code', () => {
    expect(embedText({ path: 'a.js', chunkKind: 'function', symbolName: 'f', text: 'code' })).toBe('a.js (function f)\ncode');
    expect(embedText({ path: 'a.js', chunkKind: 'window', symbolName: null, text: 'code' })).toBe('a.js\ncode');
  });
});

describe('chunkCommit (seeded insight.db)', () => {
  let t;
  let db;
  const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'src/billing.js', content: WITH_SYMBOLS },
        { path: 'docs/notes.md', content: lines(50) },
        { path: 'tools/legacy/old.js', content: lines(30) },
        { path: 'dist/bundle.min.js', content: lines(30), generated: true },
        { path: 'vendor/lib.js', content: lines(30) },
        { path: 'assets/logo.png', binary: true, bytes: 100 },
        { path: 'empty.txt', content: '' },
      ],
    });
    insertSymbols(db, sha('src/billing.js'), SYMBOLS);
  });

  afterEach(() => t.cleanup());

  it('chunks a file with symbols by function/class from raw_symbol and raw_function, not by variable', () => {
    const chunks = chunkCommit(db, { commitSha: COMMIT_A }).filter((c) => c.path === 'src/billing.js');
    expect(chunks.map((c) => [c.chunkKind, c.symbolName, c.startLine, c.endLine])).toEqual([
      ['window', null, 1, 3],
      ['function', 'retryCharge', 5, 8],
      ['function', 'backoff', 10, 12],
      ['class', 'Ledger', 14, 18],
    ]);
  });

  it('chunks a file without symbols into line windows', () => {
    const chunks = chunkCommit(db, { commitSha: COMMIT_A }).filter((c) => c.path === 'docs/notes.md');
    expect(chunks.map((c) => [c.chunkKind, c.startLine, c.endLine])).toEqual([
      ['window', 1, 40],
      ['window', 31, 50],
    ]);
  });

  it('records path, blob and line range on every chunk, matching the stored content', () => {
    const chunks = chunkCommit(db, { commitSha: COMMIT_A });
    expect(chunks.length).toBeGreaterThan(0);
    const contentOf = db.prepare('SELECT content FROM raw_blob_content WHERE blob_sha = ?');
    const pathOf = db.prepare('SELECT path FROM raw_tree_entry WHERE commit_sha = ? AND blob_sha = ?');
    for (const c of chunks) {
      expect(c.blobSha).toBe(sha(c.path));
      expect(pathOf.all(COMMIT_A, c.blobSha).map((r) => r.path)).toContain(c.path);
      expect(c.startLine).toBeGreaterThanOrEqual(1);
      expect(c.endLine).toBeGreaterThanOrEqual(c.startLine);
      const src = contentOf.get(c.blobSha).content.split('\n');
      expect(c.text).toBe(src.slice(c.startLine - 1, c.endLine).join('\n'));
    }
  });

  it('covers only included, non-generated text blobs', () => {
    const isExcluded = createPathMatcher(['tools/legacy/']);
    const paths = new Set(chunkCommit(db, { commitSha: COMMIT_A, isExcluded }).map((c) => c.path));
    expect([...paths].sort()).toEqual(['docs/notes.md', 'src/billing.js']);
  });

  it('chunks a blob shared by several paths once, under its first path', () => {
    const shared = sha('src/billing.js');
    db.prepare('INSERT INTO raw_tree_entry (commit_sha, path, blob_sha) VALUES (?, ?, ?)').run(COMMIT_A, 'copy/billing.js', shared);
    const chunks = chunkCommit(db, { commitSha: COMMIT_A }).filter((c) => c.blobSha === shared);
    expect(new Set(chunks.map((c) => c.path))).toEqual(new Set(['copy/billing.js']));
    expect(chunks).toHaveLength(4);
  });

  it('skips the blob when its only path is excluded, but keeps it under another included path', () => {
    const shared = sha('src/billing.js');
    db.prepare('INSERT INTO raw_tree_entry (commit_sha, path, blob_sha) VALUES (?, ?, ?)').run(COMMIT_A, 'copy/billing.js', shared);
    const isExcluded = createPathMatcher(['copy/']);
    const chunks = chunkCommit(db, { commitSha: COMMIT_A, isExcluded }).filter((c) => c.blobSha === shared);
    expect(new Set(chunks.map((c) => c.path))).toEqual(new Set(['src/billing.js']));
  });

  it('skips blobs already embedded with the given model', () => {
    const blob = sha('docs/notes.md');
    db.prepare(
      `INSERT INTO raw_code_chunk (blob_sha, path, start_line, end_line, symbol_name, chunk_kind, model_id, dimensions, vector)
       VALUES (?, 'docs/notes.md', 1, 40, NULL, 'window', 'jina-embeddings-v2-base-code', 2, ?)`,
    ).run(blob, encodeVector(new Float32Array([1, 0])));
    const sameModel = loadChunkSources(db, { commitSha: COMMIT_A, modelId: 'jina-embeddings-v2-base-code' }).map((s) => s.path);
    expect(sameModel).not.toContain('docs/notes.md');
    expect(sameModel).toContain('src/billing.js');
    const otherModel = loadChunkSources(db, { commitSha: COMMIT_A, modelId: 'other-model' }).map((s) => s.path);
    expect(otherModel).toContain('docs/notes.md');
  });
});
