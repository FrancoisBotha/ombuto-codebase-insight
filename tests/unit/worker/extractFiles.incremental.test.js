// TREND-001 (epic 14 FR-087, epic 15 FR-095): Extract files is incremental.
// A blob whose sha is already in raw_blob is neither read nor parsed again;
// its stored rows are reused for the new commit. When the run's exclusions
// differ from the previous run's, the pipeline rebuilds from an empty
// database, so excluded paths stay out of every raw_* row.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runGitSync } from '../../../src/shared/git/gitRunner.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';

const fn = (name, body = 'return 1;') => `// ${name}\nexport function ${name}(x) {\n  if (x > 1) {\n    ${body}\n  }\n  return x;\n}\n`;

const COMMIT_1 = {
  'src/a.js': fn('alpha'),
  'src/b.js': `import { gamma } from '../lib/c.js';\n${fn('beta', 'return gamma(x); // TODO tidy')}`,
  'lib/c.js': fn('gamma'),
  'lib/d.js': fn('delta'),
};
// a changed, e added, d renamed (same blob), b and c unchanged.
const COMMIT_2 = {
  'src/a.js': fn('alpha', 'return 2;'),
  'src/b.js': COMMIT_1['src/b.js'],
  'src/e.js': fn('epsilon'),
  'lib/c.js': COMMIT_1['lib/c.js'],
  'lib/d2.js': COMMIT_1['lib/d.js'],
};

function writeTree(dir, files) {
  for (const entry of fs.readdirSync(dir)) if (entry !== '.git') fs.rmSync(path.join(dir, entry), { recursive: true, force: true });
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
}

async function treeOf(git, sha) {
  const out = await git.raw(['ls-tree', '-r', '-z', sha]);
  const map = new Map();
  for (const rec of out.split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    map.set(p, meta.split(' ')[2]);
  }
  return map;
}

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-incremental-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  writeTree(dir, COMMIT_1);
  await git.raw(['add', '-A', '-f', '--', '.']);
  await git.commit('one');
  const sha1 = (await git.revparse(['HEAD'])).trim();
  writeTree(dir, COMMIT_2);
  await git.raw(['add', '-A', '-f', '--', '.']);
  await git.commit('two');
  const sha2 = (await git.revparse(['HEAD'])).trim();
  return { dir, sha1, sha2, tree1: await treeOf(git, sha1), tree2: await treeOf(git, sha2) };
}

describe('extractFiles · incremental extraction (TREND-001)', () => {
  let fx;
  let grammars;
  let db;
  const dbs = [];

  beforeAll(async () => {
    fx = await makeFixtureRepo();
    grammars = await loadGrammars({ languages: ['javascript'] });
  });
  afterAll(() => fs.rmSync(fx.dir, { recursive: true, force: true }));

  const freshDb = () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    const handle = openInsightDb(fx.dir, { userDataPath: dir });
    dbs.push({ dir, handle });
    return handle;
  };

  beforeEach(() => {
    db = freshDb();
  });
  afterEach(() => {
    for (const { dir, handle } of dbs.splice(0)) {
      if (handle.open) handle.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  /** Runs extract_files for `sha`, counting the blobs git was asked for and the blobs parsed. */
  function run(sha, { exclusions, target = db } = {}) {
    const counts = { read: [], parsed: 0 };
    const deps = {
      grammars: {
        get: (language) => grammars.get(language),
        parse: (language, text) => {
          counts.parsed++;
          return grammars.parse(language, text);
        },
      },
      runGitSync: (args, opts) => {
        if (args[0] === 'cat-file') counts.read.push(...String(opts.input).split('\n').filter(Boolean));
        return runGitSync(args, opts);
      },
    };
    const result = runPipeline({
      db: target,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, deps) }],
      post: () => {},
      startRun: { repoPath: fx.dir, repoId: repoId(fx.dir), headSha: sha, branch: 'main', ...(exclusions ? { exclusions } : {}) },
    });
    return { result, ...counts };
  }

  const distinct = (tree, keep = () => true) => new Set([...tree].filter(([p]) => keep(p)).map(([, s]) => s));
  const changedBlobs = () => [...distinct(fx.tree2)].filter((s) => !distinct(fx.tree1).has(s));

  /** Raw rows of commit `sha`'s blobs, without surrogate ids. */
  function rawRowsFor(handle, sha) {
    const shas = handle.prepare('SELECT DISTINCT blob_sha FROM raw_tree_entry WHERE commit_sha = ? ORDER BY blob_sha').all(sha).map((r) => r.blob_sha);
    const per = (sql) => shas.flatMap((s) => handle.prepare(sql).all(s));
    return {
      tree: handle.prepare('SELECT path, blob_sha FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path').all(sha),
      blobs: per('SELECT * FROM raw_blob WHERE blob_sha = ?'),
      content: per('SELECT blob_sha, content FROM raw_blob_content WHERE blob_sha = ?'),
      symbols: per('SELECT blob_sha, kind, name, qualified_name, is_exported, has_doc, start_line, end_line FROM raw_symbol WHERE blob_sha = ? ORDER BY start_line, name'),
      functions: per('SELECT f.blob_sha, s.qualified_name, f.param_count, f.line_count, f.decision_points, f.max_nesting, f.nesting_weight, f.cognitive FROM raw_function f JOIN raw_symbol s ON s.id = f.symbol_id WHERE f.blob_sha = ? ORDER BY s.qualified_name'),
      imports: per('SELECT blob_sha, specifier, kind, imported_names, line FROM raw_import WHERE blob_sha = ? ORDER BY line, specifier'),
      fingerprints: per('SELECT blob_sha, hash, start_line, end_line FROM raw_fingerprint WHERE blob_sha = ? ORDER BY start_line, hash'),
      todos: per('SELECT blob_sha, line, tag, text FROM raw_todo WHERE blob_sha = ? ORDER BY line'),
    };
  }

  it('a first run on an empty database reads and parses every distinct blob, as before', () => {
    const first = run(fx.sha1);
    expect(first.result.status).toBe('done');
    const all = distinct(fx.tree1);
    expect(new Set(first.read)).toEqual(all);
    expect(first.read.length).toBe(all.size);
    expect(first.parsed).toBe(all.size);
    expect(db.prepare('SELECT count(*) AS n FROM raw_blob').get().n).toBe(all.size);
  });

  it('a second commit parses only its new or changed blobs (parse count = changed blobs)', () => {
    run(fx.sha1);
    const second = run(fx.sha2);
    expect(second.result.status).toBe('done');
    const changed = changedBlobs();
    expect(changed.length).toBe(2); // src/a.js changed, src/e.js added
    expect(second.parsed).toBe(changed.length);
    expect(new Set(second.read)).toEqual(new Set(changed));
  });

  it('known blobs are not re-parsed: their stored rows are reused for the new commit', () => {
    run(fx.sha1);
    const reused = fx.tree2.get('src/b.js');
    // Tamper with a stored row: a re-parse would overwrite it.
    db.prepare("UPDATE raw_symbol SET name = 'marker' WHERE blob_sha = ? AND kind = 'function'").run(reused);
    run(fx.sha2);
    expect(db.prepare('SELECT name FROM raw_symbol WHERE blob_sha = ? AND kind = ?').get(reused, 'function').name).toBe('marker');
    // The new commit's tree points at the reused blobs, renamed paths included.
    expect(db.prepare('SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = ?').get(fx.sha2, 'lib/d2.js').blob_sha).toBe(fx.tree1.get('lib/d.js'));
    expect(db.prepare('SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = ?').get(fx.sha2, 'src/b.js').blob_sha).toBe(reused);
  });

  it('the incremental run leaves the same raw rows and rows_written for the new commit as a full run', () => {
    run(fx.sha1);
    const incremental = run(fx.sha2);
    const fullDb = freshDb();
    const full = run(fx.sha2, { target: fullDb });
    expect(full.parsed).toBe(distinct(fx.tree2).size);
    expect(rawRowsFor(db, fx.sha2)).toEqual(rawRowsFor(fullDb, fx.sha2));
    expect(incremental.result.stages[0].rowsWritten).toBe(full.result.stages[0].rowsWritten);
  });

  it('records the exclusion set used by each run on pipeline_run', () => {
    run(fx.sha1, { exclusions: ['lib/'] });
    run(fx.sha2, { exclusions: ['lib/'] });
    const runs = db.prepare('SELECT commit_sha, exclusions FROM pipeline_run ORDER BY id').all();
    expect(runs).toEqual([
      { commit_sha: fx.sha1, exclusions: '["lib/"]' },
      { commit_sha: fx.sha2, exclusions: '["lib/"]' },
    ]);
  });

  it('with unchanged exclusions the previous commit is kept and only changed blobs are parsed', () => {
    run(fx.sha1, { exclusions: ['lib/'] });
    const second = run(fx.sha2, { exclusions: ['lib/'] });
    expect(db.prepare('SELECT count(*) AS n FROM raw_tree_entry WHERE commit_sha = ?').get(fx.sha1).n).toBeGreaterThan(0);
    expect(second.parsed).toBe(2);
  });

  it('when exclusions differ from the previous run, it rebuilds from empty and excluded paths stay out of raw_*', () => {
    run(fx.sha1); // nothing excluded: lib/ blobs are stored
    expect(db.prepare("SELECT count(*) AS n FROM raw_tree_entry WHERE path LIKE 'lib/%'").get().n).toBeGreaterThan(0);

    const second = run(fx.sha2, { exclusions: ['lib/'] });
    expect(second.result.status).toBe('done');
    // Rebuilt from empty: everything included at the new commit is parsed again.
    const included = distinct(fx.tree2, (p) => !p.startsWith('lib/'));
    expect(second.parsed).toBe(included.size);
    expect(new Set(second.read)).toEqual(included);

    // Only the new run and its commit remain.
    expect(db.prepare('SELECT commit_sha FROM raw_snapshot').all()).toEqual([{ commit_sha: fx.sha2 }]);
    expect(db.prepare('SELECT count(*) AS n FROM pipeline_run').get().n).toBe(1);
    expect(db.prepare('SELECT count(*) AS n FROM raw_tree_entry WHERE commit_sha = ?').get(fx.sha1).n).toBe(0);

    // No raw_* row refers to an excluded path or a blob only excluded paths use.
    const excludedBlobs = [...distinct(fx.tree1, (p) => p.startsWith('lib/')), ...distinct(fx.tree2, (p) => p.startsWith('lib/'))].filter(
      (s) => !included.has(s),
    );
    expect(excludedBlobs.length).toBeGreaterThan(0);
    expect(db.prepare("SELECT count(*) AS n FROM raw_tree_entry WHERE path LIKE 'lib/%'").get().n).toBe(0);
    const rawTables = db
      .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'raw\\_%' ESCAPE '\\' AND name NOT LIKE 'raw_content_fts%'")
      .all()
      .map((r) => r.name);
    for (const table of rawTables) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
      if (!cols.includes('blob_sha')) continue;
      for (const s of excludedBlobs) {
        expect(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE blob_sha = ?`).get(s).n, `${table} ${s}`).toBe(0);
      }
    }
    expect(db.prepare("SELECT count(*) AS n FROM raw_content_fts WHERE raw_content_fts MATCH 'delta'").get().n).toBe(0);
  });

  it('removing an exclusion also rebuilds, so the previously excluded files are extracted', () => {
    run(fx.sha2, { exclusions: ['lib/'] });
    const second = run(fx.sha2, { exclusions: [] });
    expect(second.parsed).toBe(distinct(fx.tree2).size);
    expect(db.prepare("SELECT count(*) AS n FROM raw_tree_entry WHERE path LIKE 'lib/%'").get().n).toBe(2);
    expect(db.prepare('SELECT count(*) AS n FROM pipeline_run').get().n).toBe(1);
  });
});
