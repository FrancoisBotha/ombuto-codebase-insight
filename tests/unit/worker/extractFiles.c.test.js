// Extract files with the C spec (CCPP-002, epic 53 FR-258, D2):
// - a C file with macro-induced ERROR nodes is stored parse_status = parsed,
//   with a "parsed partially (macros)" note in parse_error, and keeps its clean
//   definitions; a file with no usable definition is parse_status = error;
// - the Pipeline screen's count of partially parsed C/C++ files
//   (src/main/queries/parseQueries.js) counts the open commit's files;
// - a doc on the header declaration counts for the definition in the source
//   file, and an unchanged source is parsed again when its paired header changes.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { getPartialParseCount } from '../../../src/main/queries/parseQueries.js';

const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c'] });
});

async function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-c-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  const repo = { dir, git };
  repo.head = await commitFiles(repo, files);
  return repo;
}

async function commitFiles(repo, files) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.join(repo.dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(repo.dir, rel), content);
  }
  await repo.git.raw(['add', '-f', '--', '.']);
  await repo.git.commit('fixture');
  return (await repo.git.revparse(['HEAD'])).trim();
}

async function blobShas(repo) {
  const blobs = new Map();
  for (const rec of (await repo.git.raw(['ls-tree', '-r', '-z', 'HEAD'])).split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    blobs.set(p, meta.split(' ')[2]);
  }
  return blobs;
}

function openDb(repo) {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
  const db = openInsightDb(repo.dir, { userDataPath });
  cleanups.push(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });
  return db;
}

function run(db, repo, headSha) {
  return runPipeline({
    db,
    stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }],
    startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha, branch: 'main' },
  });
}

const blobRow = (db, sha) => db.prepare('SELECT language, parse_status, parse_error FROM raw_blob WHERE blob_sha = ?').get(sha);
const symbolsOf = (db, sha) => db.prepare('SELECT kind, name, has_doc FROM raw_symbol WHERE blob_sha = ? ORDER BY start_line').all(sha);

const PARTIAL = '#ifdef _WIN32\nint init(int a) {\n#else\nint init(int a, int b) {\n#endif\n  return a;\n}\nint after(void) { return 0; }\n';

describe('extractFiles · C partial parses (D2)', () => {
  it('stores a file with ERROR nodes as parsed, with its clean definitions and a partial note', async () => {
    const repo = await makeRepo({
      'src/partial.c': PARTIAL,
      'src/clean.c': 'int clean(void) { return 0; }\n',
      'src/hopeless.c': '#ifdef X\n))) ((( }}} {{{\n#endif\n',
    });
    const db = openDb(repo);
    expect(run(db, repo, repo.head).status).toBe('done');
    const blobs = await blobShas(repo);

    const partial = blobRow(db, blobs.get('src/partial.c'));
    expect(partial.language).toBe('c');
    expect(partial.parse_status).toBe('parsed');
    expect(partial.parse_error).toMatch(/^parsed partially \(macros\)/);
    expect(symbolsOf(db, blobs.get('src/partial.c')).map((s) => s.name)).toEqual(['init', 'after']);
    expect(db.prepare('SELECT count(*) AS n FROM raw_function f JOIN raw_symbol s ON s.id = f.symbol_id WHERE s.blob_sha = ?').get(blobs.get('src/partial.c')).n).toBe(2);

    expect(blobRow(db, blobs.get('src/clean.c'))).toEqual({ language: 'c', parse_status: 'parsed', parse_error: null });
    expect(blobRow(db, blobs.get('src/hopeless.c')).parse_status).toBe('error');

    // The Pipeline screen's "n C/C++ files parsed partially (macros)".
    expect(getPartialParseCount(db, repo.head)).toBe(1);
    expect(getPartialParseCount(db, null)).toBe(0);
  });

  it('counts every path of the open commit that is a partially parsed C/C++ blob', async () => {
    const repo = await makeRepo({ 'a/partial.c': PARTIAL, 'b/partial.c': PARTIAL, 'c/ok.c': 'int ok(void) { return 1; }\n' });
    const db = openDb(repo);
    expect(run(db, repo, repo.head).status).toBe('done');
    expect(getPartialParseCount(db, repo.head)).toBe(2);
  });
});

describe('extractFiles · header documentation for C definitions', () => {
  const HEADER_DOC = '#ifndef POINT_H\n#define POINT_H\n/** Length of a point. */\nint point_len(int x);\n#endif\n';
  const HEADER_BARE = '#ifndef POINT_H\n#define POINT_H\nint point_len(int x);\n#endif\n';
  const SOURCE = '#include "point.h"\nint point_len(int x) { return x; }\n';

  it('counts a doc on the paired header declaration for the definition, and follows a header change', async () => {
    const repo = await makeRepo({ 'include/point.h': HEADER_DOC, 'src/point.c': SOURCE });
    const db = openDb(repo);
    expect(run(db, repo, repo.head).status).toBe('done');
    const sourceSha = (await blobShas(repo)).get('src/point.c');
    expect(symbolsOf(db, sourceSha)).toEqual([{ kind: 'function', name: 'point_len', has_doc: 1 }]);

    // Only the header changes: the unchanged source blob is parsed again.
    const second = await commitFiles(repo, { 'include/point.h': HEADER_BARE });
    expect((await blobShas(repo)).get('src/point.c')).toBe(sourceSha);
    expect(run(db, repo, second).status).toBe('done');
    expect(symbolsOf(db, sourceSha)).toEqual([{ kind: 'function', name: 'point_len', has_doc: 0 }]);
  });
});
