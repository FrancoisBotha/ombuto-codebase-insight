import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { createHash } from 'node:crypto';
import { computeFingerprints, buildLock, staleModules } from '../../../src/main/ai/codemap/fingerprints.js';

const ddl = readFileSync(new URL('../../../docs/Data Model/Schema.ddl', import.meta.url), 'utf8');
const hash = (text) => createHash('sha256').update(text).digest('hex');

describe('code map snapshot fingerprints', () => {
  let db;
  const fixture = [
    ['src/z.js', 'z'], ['src/a.js', 'a'], ['tests/a.js', 't'], ['README.md', 'r'],
    ['.ombutocode/data/private.json', 'o'], ['vendor/lib.js', 'v'], ['src/a.min.js', 'm'],
  ];
  function snapshot(commit, entries) {
    db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, 1, 2)').run(commit, 'main');
    for (const [path, blob] of entries) {
      db.prepare("INSERT OR IGNORE INTO raw_blob (blob_sha, size_bytes, line_count, parse_status) VALUES (?, 1, 1, 'skipped')").run(blob);
      db.prepare('INSERT INTO raw_tree_entry VALUES (?, ?, ?)').run(commit, path, blob);
    }
  }
  beforeEach(() => { db = new Database(':memory:'); db.exec(ddl); snapshot('c1', fixture); });
  afterEach(() => db.close());

  it('hashes exact path NUL blob LF records in path order, independently of insertion order and commit', () => {
    snapshot('c2', [...fixture].reverse());
    const options = { excluded: ['vendor/', '*.min.js'] };
    const result = computeFingerprints(db, 'c1', options);
    expect(result).toEqual({ src: hash('src/a.js\0a\nsrc/z.js\0z\n'), tests: hash('tests/a.js\0t\n'), 'README.md': hash('README.md\0r\n') });
    expect(computeFingerprints(db, 'c2', options)).toEqual(result);
  });

  it('flags exactly the changed module and leaves the earlier snapshot unchanged', () => {
    snapshot('c2', fixture.map(([p, b]) => [p, p === 'src/a.js' ? 'new' : b]));
    const lock = buildLock(db, 'c1');
    expect(staleModules(lock, computeFingerprints(db, 'c2'))).toEqual({ changed: ['src'], added: [], removed: [] });
    expect(staleModules(lock, computeFingerprints(db, 'c1'))).toEqual({ changed: [], added: [], removed: [] });
  });

  it('fingerprints tracked files from a fixture repository across a one-file edit', async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'codemap-fixture-'));
    try {
      const git = simpleGit(root);
      await git.init();
      await git.addConfig('user.name', 'Fixture');
      await git.addConfig('user.email', 'fixture@example.test');
      await git.addConfig('commit.gpgsign', 'false');
      for (const name of ['src/a.js', 'tests/a.js', '.ombutocode/private.json', 'vendor/lib.js']) {
        mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
        writeFileSync(path.join(root, name), 'original\n');
      }
      const capture = async () => {
        await git.add('.');
        await git.commit('fixture snapshot');
        const commit = (await git.revparse(['HEAD'])).trim();
        const tree = await git.raw(['ls-tree', '-rz', 'HEAD']);
        snapshot(commit, tree.split('\0').filter(Boolean).map((record) => {
          const [meta, name] = record.split('\t');
          return [name, meta.split(' ')[2]];
        }));
        return commit;
      };
      const first = await capture();
      writeFileSync(path.join(root, 'src/a.js'), 'changed\n');
      const second = await capture();
      const options = { excluded: ['vendor/'] };
      const lock = buildLock(db, first, options);
      expect(Object.keys(lock.fingerprints)).toEqual(['src', 'tests']);
      expect(staleModules(lock, computeFingerprints(db, second, options))).toEqual({ changed: ['src'], added: [], removed: [] });
      expect(computeFingerprints(db, first, options)).toEqual(lock.fingerprints);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('records lock metadata and applies scope boundaries plus Epic 15 exclusions', () => {
    const lock = buildLock(db, 'c1', { scope: './src/', excluded: ['*.min.js', 'vendor/'], worktree_dirty: true, generated_at: 123 });
    expect(lock).toEqual({ commit: 'c1', worktree_dirty: true, generated_at: 123, scope: 'src', excluded: ['*.min.js', '.ombutocode/', 'vendor/'], algorithm: 'sha256', fingerprints: { 'src/a.js': hash('src/a.js\0a\n'), 'src/z.js': hash('src/z.js\0z\n') } });
    expect(computeFingerprints(db, 'c1', { scope: 'sr' })).toEqual({});
    expect(computeFingerprints(db, 'c1', { scope: '.ombutocode' })).toEqual({});
  });

  it('returns sorted added and removed modules, including an empty snapshot', () => {
    expect(staleModules({ fingerprints: { old: 'a', same: 'b' } }, { new: 'c', same: 'b' })).toEqual({ changed: [], added: ['new'], removed: ['old'] });
    expect(staleModules(null, { z: 'a', a: 'b' }).added).toEqual(['a', 'z']);
    expect(staleModules({ fingerprints: { old: 'a' } }, {}).removed).toEqual(['old']);
  });
});
