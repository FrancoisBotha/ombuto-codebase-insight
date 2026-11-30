// DEPFX-001 (epic 52 FR-257): lockfiles in test code are left out of the
// dependency check. A lockfile is test code by the rule fileRoles uses for the
// `test` role (isTestPath, or a TEST_SUPPORT_DIRS folder anywhere in the
// path), shared from src/shared/files. Test lockfiles are not parsed, write no
// dependency rows, cause no registry or advisory lookup, and are counted
// (metric_dependency_skipped_lockfile); the count reaches the Dependencies
// screen and the report when it is non-zero.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { isTestCodePath, fileRole } from '../../../../src/shared/files/fileRoles.js';
import { extractLockfiles } from '../../../../src/worker/deps/extractLockfiles.js';
import { runDepsSecrets } from '../../../../src/worker/stages/depsSecrets.js';
import { runLoadReporting } from '../../../../src/worker/stages/loadReporting.js';
import { getDependencySummary } from '../../../../src/main/queries/dependencyQueries.js';
import { testLockfilesText } from '../../../../src/shared/report/dependencyCheckText.js';
import { depTestLockfileNotice } from '../../../../src/renderer/lib/depsModel.js';
import { buildReportModel } from '../../../../src/main/report/reportModel.js';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { makeTempDb, seedCommit, seedMetrics, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const req = (pkg) => `${pkg}==1.0.0\n`;

// One requirements.txt per folder, each naming its own package.
const FILES = [
  { path: 'fixtures/requirements.txt', content: req('fixture-pkg') },
  { path: 'testdata/requirements.txt', content: req('testdata-pkg') },
  { path: 'pkg/__fixtures__/requirements.txt', content: req('dunder-fixture-pkg') },
  { path: 'tests/requirements.txt', content: req('tests-pkg') },
  { path: 'src/requirements.txt', content: req('src-pkg') },
  // Vendored or build folders: skipped as before, not counted as test lockfiles.
  { path: 'vendor/lib/requirements.txt', content: req('vendor-pkg') },
  { path: 'node_modules/left-pad/requirements.txt', content: req('node-modules-pkg') },
  // A vendored folder wins over a test folder inside it.
  { path: 'node_modules/left-pad/test/requirements.txt', content: req('vendored-test-pkg') },
  { path: 'src/index.js', content: 'export const x = 1;\n' },
];

const TEST_LOCKFILES = [
  'fixtures/requirements.txt',
  'pkg/__fixtures__/requirements.txt',
  'testdata/requirements.txt',
  'tests/requirements.txt',
];

describe('isTestCodePath (shared with fileRoles)', () => {
  it('accepts isTestPath paths and TEST_SUPPORT_DIRS folders anywhere in the path', () => {
    for (const p of [...TEST_LOCKFILES, 'a/b/Fixtures/x.json', 'spec/Gemfile.lock', 'Foo.Tests/packages.lock.json']) {
      expect(isTestCodePath(p)).toBe(true);
    }
    for (const p of ['src/requirements.txt', 'package-lock.json', 'fixturesx/a.json', 'latest/Cargo.lock']) {
      expect(isTestCodePath(p)).toBe(false);
    }
  });

  it('is the rule fileRole uses for the test role', () => {
    for (const p of ['fixtures/a.json', 'testdata/b.yaml', 'x/__mocks__/c.js', 'tests/d.txt', 'src/e.test.js']) {
      expect(isTestCodePath(p)).toBe(true);
      expect(fileRole({ path: p })).toBe('test');
    }
  });
});

describe('dependency check: test-fixture lockfiles (DEPFX-001)', () => {
  let t;
  let db;
  let runId;
  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    ({ runId } = seedCommit(db, { commitSha: COMMIT_A, files: FILES }));
  });
  afterEach(() => t.cleanup());

  const shaOf = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
  const metricPackages = () =>
    db.prepare('SELECT DISTINCT package FROM metric_dependency WHERE commit_sha = ? ORDER BY package').pluck().all(COMMIT_A);

  it('yields only the src/ lockfile and a skipped test count of 4; vendored lockfiles are not counted', () => {
    const r = extractLockfiles({ db, commitSha: COMMIT_A });
    expect(r.lockfiles).toBe(1);
    expect(r.blobShas).toEqual([shaOf('src/requirements.txt')]);
    expect(r.testLockfilesSkipped).toBe(4);
    expect(r.testLockfilePaths).toEqual(TEST_LOCKFILES);
    // Not parsed: no raw_lockfile row for any skipped blob.
    const parsed = db.prepare('SELECT blob_sha FROM raw_lockfile').pluck().all();
    expect(parsed).toEqual([shaOf('src/requirements.txt')]);
  });

  it('writes no dependency rows and sends nothing to the registry or advisory lookups', () => {
    const asked = [];
    const lookupAdvisories = (pkgs) => {
      asked.push(...pkgs.map((p) => p.package));
      return { results: [], advisories: [] };
    };
    const lookupRegistries = (pkgs) => {
      asked.push(...pkgs.map((p) => p.package));
      return { packages: [], versions: [] };
    };
    runDepsSecrets({ db, commitSha: COMMIT_A, onlineLookups: true, secretScanSwitch: false }, { lookupAdvisories, lookupRegistries });
    expect([...new Set(asked)]).toEqual(['src-pkg']);
    expect(metricPackages()).toEqual(['src-pkg']);
  });

  it('records the skipped test lockfiles for the commit, replaced on a re-run', () => {
    const rows = () =>
      db
        .prepare('SELECT lockfile_path FROM metric_dependency_skipped_lockfile WHERE commit_sha = ? ORDER BY lockfile_path')
        .pluck()
        .all(COMMIT_A);
    runDepsSecrets({ db, commitSha: COMMIT_A, secretScanSwitch: false });
    expect(rows()).toEqual(TEST_LOCKFILES);
    runDepsSecrets({ db, commitSha: COMMIT_A, secretScanSwitch: false });
    expect(rows()).toEqual(TEST_LOCKFILES);
  });

  it('leaves a test path out even when its blob was parsed before or also sits at a real path', () => {
    // A test lockfile parsed by a run before DEPFX-001.
    const old = shaOf('tests/requirements.txt');
    db.prepare("INSERT INTO raw_lockfile (blob_sha, ecosystem, format) VALUES (?, 'pypi', 'requirements')").run(old);
    db.prepare("INSERT INTO raw_lockfile_entry (blob_sha, package, version, is_direct, is_dev) VALUES (?, 'tests-pkg', '1.0.0', 1, 0)").run(old);
    // Same blob at src/ and tests/: one metric row, for the src/ path only.
    const shared = 'src/requirements.txt';
    db.prepare('INSERT INTO raw_tree_entry (commit_sha, path, blob_sha) VALUES (?, ?, ?)').run(COMMIT_A, 'tests/copy/requirements.txt', shaOf(shared));
    runDepsSecrets({ db, commitSha: COMMIT_A, secretScanSwitch: false });
    const paths = db.prepare('SELECT DISTINCT lockfile_path FROM metric_dependency WHERE commit_sha = ?').pluck().all(COMMIT_A);
    expect(paths).toEqual(['src/requirements.txt']);
  });

  it('the Dependencies summary carries the skipped count', () => {
    runDepsSecrets({ db, commitSha: COMMIT_A, secretScanSwitch: false });
    const s = getDependencySummary(db, COMMIT_A);
    expect(s.counts.total).toBe(1);
    expect(s.counts.testLockfilesSkipped).toBe(4);
  });

  it('the report states the count in its deps section', async () => {
    await seedMetrics(db, COMMIT_A, { runId });
    runDepsSecrets({ db, commitSha: COMMIT_A, secretScanSwitch: false });
    db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A }))();
    const model = buildReportModel(db, COMMIT_A, { sections: ['deps'] });
    expect(model.sections.deps.testLockfilesSkipped).toBe(4);
    expect(renderReportMarkdown(model)).toContain('4 lockfiles under test folders not counted');
    expect(renderReportHtml(model)).toContain('4 lockfiles under test folders not counted');
  });
});

describe('test lockfile wording', () => {
  it('names the count when non-zero; zero shows nothing', () => {
    expect(testLockfilesText(0)).toBe('');
    expect(testLockfilesText(undefined)).toBe('');
    expect(testLockfilesText(1)).toBe('1 lockfile under test folders not counted');
    expect(testLockfilesText(3)).toBe('3 lockfiles under test folders not counted');
  });

  it('the Dependencies screen notice follows the summary count', () => {
    expect(depTestLockfileNotice({ counts: { testLockfilesSkipped: 0 } })).toBe('');
    expect(depTestLockfileNotice(null)).toBe('');
    expect(depTestLockfileNotice({ counts: { testLockfilesSkipped: 3 } })).toBe('3 lockfiles under test folders not counted');
  });
});
