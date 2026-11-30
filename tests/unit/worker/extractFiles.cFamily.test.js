// Extract files with C and C++ (CCPP-001, epic 53 decision D1 and §3
// Vendored code):
// - a .h file is cpp when the analysed commit has any C++ source file, and c
//   otherwise. The choice is made once per commit and stored as the blob's
//   raw_blob.language, so every screen agrees;
// - git submodules are gitlinks, not blobs, and stay out of the analysis.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { GrammarRegistry } from '../../../src/worker/parse/grammarLoader.js';

const HEADER = '#ifndef POINT_H\n#define POINT_H\nstruct point { int x, y; };\nint point_len(const struct point *p);\n#endif\n';

const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

async function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-cfamily-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  const repo = { dir, git };
  await commitFiles(repo, files);
  return repo;
}

async function commitFiles(repo, files, gitlinks = {}) {
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.join(repo.dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(repo.dir, rel), content);
  }
  await repo.git.raw(['add', '-f', '--', '.']);
  // A submodule is a gitlink (mode 160000) pointing at a commit of another repo.
  for (const [rel, sha] of Object.entries(gitlinks)) {
    await repo.git.raw(['update-index', '--add', '--cacheinfo', `160000,${sha},${rel}`]);
  }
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

// No grammars are needed: the stored language is decided before parsing.
const grammars = new GrammarRegistry(new Map());

function run(db, repo, headSha) {
  return runPipeline({
    db,
    stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }],
    startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha, branch: 'main' },
  });
}

const languageOf = (db, sha) => db.prepare('SELECT language FROM raw_blob WHERE blob_sha = ?').get(sha)?.language;

describe('extractFiles · .h language (D1)', () => {
  it('stores .h as c in a pure-C repo', async () => {
    const repo = await makeRepo({ 'include/point.h': HEADER, 'src/point.c': '#include "point.h"\nint point_len(const struct point *p) { return p->x; }\n' });
    const db = openDb(repo);
    expect(run(db, repo, (await repo.git.revparse(['HEAD'])).trim()).status).toBe('done');
    const blobs = await blobShas(repo);
    expect(languageOf(db, blobs.get('include/point.h'))).toBe('c');
    expect(languageOf(db, blobs.get('src/point.c'))).toBe('c');
  });

  it('stores .h as cpp in a C++ repo', async () => {
    const repo = await makeRepo({ 'include/point.h': HEADER, 'src/point.cpp': '#include "point.h"\nint point_len(const point *p) { return p->x; }\n' });
    const db = openDb(repo);
    expect(run(db, repo, (await repo.git.revparse(['HEAD'])).trim()).status).toBe('done');
    const blobs = await blobShas(repo);
    expect(languageOf(db, blobs.get('include/point.h'))).toBe('cpp');
    expect(languageOf(db, blobs.get('src/point.cpp'))).toBe('cpp');
  });

  it('stores .h as cpp in a mixed repo, and .c stays c', async () => {
    const repo = await makeRepo({
      'lib/point.h': HEADER,
      'lib/point.c': '#include "point.h"\nint point_len(const struct point *p) { return p->x; }\n',
      'app/main.cc': '#include "../lib/point.h"\nint main() { return 0; }\n',
      'app/util.hxx': 'inline int one() { return 1; }\n',
    });
    const db = openDb(repo);
    expect(run(db, repo, (await repo.git.revparse(['HEAD'])).trim()).status).toBe('done');
    const blobs = await blobShas(repo);
    expect(languageOf(db, blobs.get('lib/point.h'))).toBe('cpp');
    expect(languageOf(db, blobs.get('lib/point.c'))).toBe('c');
    expect(languageOf(db, blobs.get('app/main.cc'))).toBe('cpp');
    expect(languageOf(db, blobs.get('app/util.hxx'))).toBe('cpp');
  });

  it('re-decides an unchanged .h blob when a later commit adds C++ source', async () => {
    const repo = await makeRepo({ 'include/point.h': HEADER, 'src/point.c': 'int f(void) { return 0; }\n' });
    const db = openDb(repo);
    expect(run(db, repo, (await repo.git.revparse(['HEAD'])).trim()).status).toBe('done');
    const headerSha = (await blobShas(repo)).get('include/point.h');
    expect(languageOf(db, headerSha)).toBe('c');

    const second = await commitFiles(repo, { 'src/app.cpp': 'int main() { return 0; }\n' });
    expect((await blobShas(repo)).get('include/point.h')).toBe(headerSha);
    expect(run(db, repo, second).status).toBe('done');
    expect(languageOf(db, headerSha)).toBe('cpp');
  });
});

describe('extractFiles · git submodules', () => {
  it('does not analyse gitlinks (submodules are commits, not blobs)', async () => {
    const repo = await makeRepo({ 'src/main.c': 'int main(void) { return 0; }\n' });
    const gitlinkSha = 'a'.repeat(40);
    const head = await commitFiles(repo, { '.gitmodules': '[submodule "extern/zlib"]\n\tpath = extern/zlib\n\turl = https://example.com/zlib.git\n' }, { 'third/zlib': gitlinkSha });
    expect(await repo.git.raw(['ls-tree', '-r', 'HEAD'])).toMatch(/^160000 commit a{40}\tthird\/zlib$/m);

    const db = openDb(repo);
    expect(run(db, repo, head).status).toBe('done');
    const paths = db.prepare('SELECT path FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path').all(head).map((r) => r.path);
    expect(paths).toEqual(['.gitmodules', 'src/main.c']);
    expect(db.prepare('SELECT count(*) AS n FROM raw_blob WHERE blob_sha = ?').get(gitlinkSha).n).toBe(0);
  });
});
