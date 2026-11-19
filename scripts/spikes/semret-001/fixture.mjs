// SEMRET-001 fixture loading, chunking of a corpus, and the lexical (Epic 10)
// baseline. The lexical leg seeds a temporary insight.db with the corpus
// (raw_blob_content feeds raw_content_fts through the Schema.ddl triggers;
// raw_symbol from the real tree-sitter parse) and calls the real retrieve()
// from src/main/ai/retrieval.js, so its recall is exactly what Ask does today.
//
// Callers must `await ensureGrammarsLoaded()` first (parseSource is sync).
import fs from 'node:fs';
import path from 'node:path';
import { parseSource } from '../../../src/worker/parse/extractSymbols.js';
import { languageForPath } from '../../../src/shared/files/languageByExtension.js';
import { retrieve } from '../../../src/main/ai/retrieval.js';
import { makeTempDb, seedCommit, seedSymbol, fakeBlobSha } from '../../../tests/unit/main/queries/seedInsightDb.js';
import { chunkSource } from './chunker.mjs';
import { hitRank } from './vectorMath.mjs';

const COMMIT = 'c'.repeat(40);
const TEXT_EXT = /\.(js|mjs|cjs|ts|tsx|py|go|java|cs|rs|vue|sql|md|json)$/i;

function walk(dir, base = dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, base));
    else if (TEXT_EXT.test(e.name)) out.push(path.relative(base, full).replaceAll('\\', '/'));
  }
  return out;
}

/** Reads text files under `dir` as `{path, content, language, symbols}`, paths prefixed with `prefix`. */
export function loadCorpus(dir, prefix = '') {
  return walk(dir).map((rel) => {
    const content = fs.readFileSync(path.join(dir, rel), 'utf8').replaceAll('\r\n', '\n');
    const p = prefix + rel;
    const language = languageForPath(p);
    const parsed = parseSource({ language, text: content, quality: false });
    return { path: p, content, language, symbols: parsed.symbols };
  });
}

/** The fixture: repo/ files and questions.json, with each target's line range. */
export function loadFixture(fixtureDir) {
  const files = loadCorpus(path.join(fixtureDir, 'repo'));
  const { questions } = JSON.parse(fs.readFileSync(path.join(fixtureDir, 'questions.json'), 'utf8'));
  const byPath = new Map(files.map((f) => [f.path, f]));
  const targetRange = (q) => {
    const sym = byPath.get(q.target.path)?.symbols.find((s) => s.name === q.target.name);
    return sym ? { path: q.target.path, startLine: sym.startLine, endLine: sym.endLine } : null;
  };
  return { files, questions, targetRange };
}

/** Chunks every file of a corpus with the spike chunker. */
export function chunkCorpus(files) {
  return files.flatMap((f) => chunkSource({ path: f.path, text: f.content, symbols: f.symbols }));
}

/**
 * Runs the Epic 10 lexical retrieve() for every fixture question.
 *
 * @param {ReturnType<typeof loadFixture>} fixture
 * @param {{k?: number, extraFiles?: Array<{path: string, content: string, language: string|null, symbols: object[]}>}} [opts]
 * @returns {{ranks: Array<number|null>, ms: number[], lists: Array<Array<{path: string, startLine: number, endLine: number}>>}}
 */
export function runLexicalLeg(fixture, { k = 10, extraFiles = [] } = {}) {
  const t = makeTempDb();
  try {
    const files = [...fixture.files, ...extraFiles];
    seedCommit(t.db, { commitSha: COMMIT, files: files.map((f) => ({ path: f.path, content: f.content, language: f.language })) });
    t.db.transaction(() => {
      for (const f of files) {
        const blobSha = fakeBlobSha(`${COMMIT}:${f.path}`);
        const ids = [];
        f.symbols.forEach((s, i) => {
          ids[i] = seedSymbol(t.db, {
            blobSha,
            kind: s.kind,
            name: s.name,
            qualifiedName: s.qualifiedName,
            parentId: s.parentIndex == null ? null : ids[s.parentIndex],
            startLine: s.startLine,
            endLine: s.endLine,
          });
        });
      }
    })();
    const ranks = [];
    const ms = [];
    const lists = [];
    for (const q of fixture.questions) {
      const t0 = performance.now();
      const r = retrieve(t.db, { question: q.question, commitSha: COMMIT, tokenBudget: 1_000_000 });
      ms.push(performance.now() - t0);
      const top = r.snippets.slice(0, k).map((s) => ({ path: s.path, startLine: s.startLine, endLine: s.endLine }));
      lists.push(top);
      ranks.push(hitRank(top, fixture.targetRange(q)));
    }
    return { ranks, ms, lists };
  } finally {
    t.cleanup();
  }
}
