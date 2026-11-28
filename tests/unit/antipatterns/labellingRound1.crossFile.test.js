// XLAP-018 (epic 41 §3.5): the round-1 false-positive idioms that need more
// than one file, run through Extract files and Transform with the shipped
// catalogue.
//
// callee-never-rejects: a dropped call starts a same-file async helper that
// awaits only exports of another repo file that never reject (the repo's own
// data seam catches and returns a fallback). Extract files records, per JS
// blob, the exports that never reject (raw_antipattern_never_rejects) and,
// in the match's evidence, the relative imports the helper awaits
// (`awaitedImports`); Transform resolves those against the commit's files
// and gives no finding when every one never rejects. The fixtures are
// tests/fixtures/antipatterns/floating-promise-cross-file/.
//
// vendored-pip-install: a folder holding a `*.dist-info` (or `*.egg-info`)
// folder is a `pip install --target` copy of third-party packages, not the
// repo's code (longcli-bench's task `libs/`).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId, SCHEMA_VERSION } from '../../../src/shared/db/insightDb.js';
import { EXTRACT_VERSION } from '../../../src/worker/extractVersion.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue } from '../../../src/shared/antipatterns/catalogue.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const FIXTURES = path.join(root, 'tests/fixtures/antipatterns/floating-promise-cross-file');
const FLOATING = 'async/floating-promise';
const SWALLOWED = 'error-handling/swallowed-exception';
const APP = 'src/app';

const SWALLOW = (tag) => ['import db', '', '', `def save_${tag}(record):`, '    try:', '        db.insert(record)', '    except Exception:', '        pass', ''].join('\n');

const FILES = {
  ...Object.fromEntries(
    fs.readdirSync(FIXTURES).filter((f) => f !== 'expected.json').map((f) => [`${APP}/${f}`, fs.readFileSync(path.join(FIXTURES, f), 'utf8')]),
  ),
  'tasks/ants/libs/foo-1.0.dist-info/METADATA': 'Metadata-Version: 2.1\nName: foo\nVersion: 1.0\n',
  'tasks/ants/libs/foo/core.py': SWALLOW('vendored'),
  'tasks/ants/libs/bar/core.py': SWALLOW('bar'),
  'src/mypkg.egg-info/PKG-INFO': 'Name: mypkg\n',
  'src/mypkg/core.py': SWALLOW('own'),
  'app/core.py': SWALLOW('app'),
  'app/libs/core.py': SWALLOW('applibs'),
};

const h = {};

beforeAll(async () => {
  h.catalogue = loadAntipatternCatalogue({ includeRemoved: true }); // XLAP-019 removed this rule from some languages; its fixtures stay the record
  h.grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'ruby'] });
  h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-xlap018-'));
  h.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-xlap018-ud-'));
  const git = simpleGit(h.dir);
  await git.init();
  await git.addConfig('user.email', 'fx@example.com');
  await git.addConfig('user.name', 'fx');
  await git.addConfig('core.autocrlf', 'false');
  for (const [p, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(h.dir, p)), { recursive: true });
    fs.writeFileSync(path.join(h.dir, p), text);
  }
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  h.head = (await git.revparse(['HEAD'])).trim();
  h.db = openInsightDb(h.dir, { userDataPath: h.userData });
  const out = runPipeline({
    db: h.db,
    stages: [
      { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars: h.grammars, antipatternCatalogue: h.catalogue }) },
      { id: 'transform', label: 'Transform', run: (ctx) => (h.result = transformCommit({ ...ctx, antipatternCatalogue: h.catalogue })) },
    ],
    post: () => {},
    startRun: { repoPath: h.dir, repoId: repoId(h.dir), headSha: h.head, branch: 'main' },
    retention: false,
  });
  expect(out.status, out.error).toBe('done');
  h.findings = h.db
    .prepare('SELECT path, start_line AS line, rule_id AS rule, evidence FROM metric_antipattern_finding WHERE commit_sha = ? ORDER BY path, start_line')
    .all(h.head);
  h.raw = h.db
    .prepare(
      `SELECT t.path, m.start_line AS line, m.rule_id AS rule, m.evidence FROM raw_antipattern_match m
         JOIN raw_tree_entry t ON t.blob_sha = m.blob_sha AND t.commit_sha = ? ORDER BY t.path, m.start_line`,
    )
    .all(h.head);
}, 120_000);

afterAll(() => {
  h.db?.close();
  for (const d of [h.dir, h.userData]) if (d) fs.rmSync(d, { recursive: true, force: true });
});

const linesOf = (rows, file, rule = FLOATING) => rows.filter((r) => r.path === file && r.rule === rule).map((r) => r.line);

describe('callee-never-rejects (cross-file)', () => {
  it('raw_antipattern_never_rejects lists the exports of a blob that never reject, and no others', () => {
    const names = h.db
      .prepare(
        `SELECT n.name FROM raw_antipattern_never_rejects n JOIN raw_tree_entry t ON t.blob_sha = n.blob_sha
          WHERE t.commit_sha = ? AND t.path = ? ORDER BY n.name`,
      )
      .pluck()
      .all(h.head, `${APP}/wrappers.js`);
    expect(names).toEqual(['getPrefs', 'getScore', 'saveSettings', 'setKey']);
  });

  it('Extract files still matches the dropped calls: the excuse is Transform\'s, across files', () => {
    expect(linesOf(h.raw, `${APP}/regression.js`)).toEqual([46, 47, 48, 49, 50, 51]);
    expect(linesOf(h.raw, `${APP}/regression.ts`)).toEqual([14]);
    const ev = JSON.parse(h.raw.find((r) => r.path === `${APP}/regression.js` && r.line === 46).evidence);
    expect(ev[0].awaitedImports).toEqual([{ module: './wrappers.js', name: 'getScore' }]);
  });

  it.each(Object.entries(JSON.parse(fs.readFileSync(path.join(FIXTURES, 'expected.json'), 'utf8'))))(
    '%s: the findings after Transform are as expected.json says',
    (file, want) => {
      expect(linesOf(h.findings, `${APP}/${file}`)).toEqual(want);
    },
  );

  it('the regression fixtures expect no finding; the positive one keeps every finding', () => {
    const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'expected.json'), 'utf8'));
    expect(expected['regression.js']).toEqual([]);
    expect(expected['regression.ts']).toEqual([]);
    expect(linesOf(h.raw, `${APP}/positive.js`)).toEqual(expected['positive.js']);
  });

  it('counts the excused matches in the Transform stats', () => {
    expect(h.result.stats.antipatterns.neverRejects).toBe(7);
  });
});

describe('raw_antipattern_never_rejects schema (Schema.ddl)', () => {
  it('is keyed by blob and name, and cascades with the blob', () => {
    const cols = h.db.prepare("SELECT name, pk FROM pragma_table_info('raw_antipattern_never_rejects') ORDER BY cid").all();
    expect(cols).toEqual([{ name: 'blob_sha', pk: 1 }, { name: 'name', pk: 2 }]);
    const fks = h.db.prepare("SELECT \"table\", \"from\", on_delete FROM pragma_foreign_key_list('raw_antipattern_never_rejects')").all();
    expect(fks).toEqual([{ table: 'raw_blob', from: 'blob_sha', on_delete: 'CASCADE' }]);
  });

  it('is added in place to a version-46 database (the migration matches Schema.ddl)', () => {
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-xlap018-mig-'));
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-xlap018-mig-ud-'));
    try {
      let db = openInsightDb(repoPath, { userDataPath });
      db.prepare("INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, parse_status) VALUES (?, 'javascript', 1, 1, 'parsed')").run('d'.repeat(40));
      const reference = db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'raw_antipattern_never_rejects'").pluck().get();
      db.exec('DROP TABLE raw_antipattern_never_rejects');
      db.prepare("UPDATE schema_meta SET value = '46' WHERE key = 'schema_version'").run();
      db.close();
      db = openInsightDb(repoPath, { userDataPath });
      expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(47);
      expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value).toBe(String(SCHEMA_VERSION));
      expect(db.prepare('SELECT count(*) AS n FROM raw_blob').get().n).toBe(1); // migrated, not rebuilt
      expect(db.prepare("SELECT sql FROM sqlite_schema WHERE name = 'raw_antipattern_never_rejects'").pluck().get()).toBe(reference);
      db.close();
    } finally {
      fs.rmSync(repoPath, { recursive: true, force: true });
      fs.rmSync(userDataPath, { recursive: true, force: true });
    }
  });

  it('bumps EXTRACT_VERSION, so every blob is parsed again for its export facts', () => {
    expect(EXTRACT_VERSION).toBeGreaterThanOrEqual(36);
  });

  it('stores names only, never source text (NFR-076)', () => {
    const all = h.db.prepare('SELECT name FROM raw_antipattern_never_rejects').pluck().all();
    for (const n of all) expect(n).toMatch(/^[A-Za-z_$][\w$]*$/);
  });
});

describe('vendored-pip-install: a folder holding a *.dist-info folder is not production code', () => {
  it('Extract files matches every file; Transform reports only the repo\'s own', () => {
    expect(h.raw.filter((r) => r.rule === SWALLOWED).map((r) => r.path).sort()).toEqual(
      ['app/core.py', 'app/libs/core.py', 'src/mypkg/core.py', 'tasks/ants/libs/bar/core.py', 'tasks/ants/libs/foo/core.py'],
    );
    expect(h.findings.filter((r) => r.rule === SWALLOWED).map((r) => r.path)).toEqual(['app/core.py', 'app/libs/core.py', 'src/mypkg/core.py']);
  });
});
