// Extract files with the C++ spec (CCPP-003, epic 53 FR-258):
// - a class declared in its header and defined out of line in its source file
//   is one class in Size & Inventory (getInventorySymbols): the source's
//   `void Client::send() {…}` definitions are methods qualified by the class
//   (net::Client::send) with no second class row, and a namespace opened in
//   both files counts once;
// - the source's methods take the doc comment of their declaration in the
//   paired header.
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { getInventorySymbols } from '../../../src/main/queries/symbolQueries.js';

const cleanups = [];
afterEach(() => {
  while (cleanups.length) cleanups.pop()();
});

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['c', 'cpp'] });
});

async function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-cpp-'));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  return { dir, git, head: (await git.revparse(['HEAD'])).trim() };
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

function run(db, repo) {
  return runPipeline({
    db,
    stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }],
    startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha: repo.head, branch: 'main' },
  });
}

const HEADER = [
  '#pragma once',
  'namespace net {',
  'class Client {',
  ' public:',
  '  /** Sends. */',
  '  void send(int x);',
  '  void close();',
  '  int fd() const { return fd_; }',
  ' private:',
  '  int fd_ = 0;',
  '};',
  '}',
  '',
].join('\n');

const SOURCE = ['#include "client.h"', 'namespace net {', 'void Client::send(int x) { if (x) { close(); } }', 'void Client::close() {}', '}', ''].join('\n');

describe('extractFiles · C++ class split across header and source (AC 7)', () => {
  it('counts the class once, with members from both files', async () => {
    const repo = await makeRepo({ 'src/client.h': HEADER, 'src/client.cpp': SOURCE });
    const db = openDb(repo);
    expect(run(db, repo).status).toBe('done');

    const rows = db
      .prepare(
        `SELECT b.language, s.kind, s.qualified_name, s.has_doc, s.visibility
           FROM raw_symbol s JOIN raw_blob b ON b.blob_sha = s.blob_sha
          ORDER BY s.qualified_name, s.kind`,
      )
      .all();
    expect(rows.filter((r) => r.kind === 'class').map((r) => r.qualified_name)).toEqual(['net::Client']);
    expect(rows.filter((r) => r.kind === 'method').map((r) => `${r.qualified_name}:${r.has_doc}`)).toEqual(['net::Client::close:0', 'net::Client::fd:0', 'net::Client::send:1']);
    expect(new Set(rows.map((r) => r.language))).toEqual(new Set(['cpp']));

    const inv = getInventorySymbols(db, repo.head);
    expect(inv.symbols.classes).toBe(1);
    expect(inv.symbols.methods).toBe(3);
    expect(inv.symbols.kinds.namespace).toBe(1);
    const cpp = inv.languageUnits.find((u) => u.language === 'cpp');
    expect(cpp.kinds).toEqual({ namespace: 1, class: 1, method: 3, field: 1 }); // fd_ (CCPP-006)
  });
});
