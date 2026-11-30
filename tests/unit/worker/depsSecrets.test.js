// The deps_secrets stage, lockfile half (DEPHL-001, FR-049): finds supported
// lockfiles at HEAD (respecting exclusions), parses them into raw_lockfile and
// raw_lockfile_entry without running a package manager, skips blobs already
// parsed, and turns a malformed lockfile into a warning instead of a failure.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import childProcess from 'node:child_process';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { STAGES } from '../../../src/worker/stages/index.js';
import { depsSecretsStage, runDepsSecrets } from '../../../src/worker/stages/depsSecrets.js';
import {
  LOCKFILE_FORMATS,
  createLockfileRegistry,
  defaultLockfileRegistry,
} from '../../../src/worker/deps/lockfiles/index.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';

const FIX = path.resolve(__dirname, '../../fixtures/lockfiles');
const read = (rel) => fs.readFileSync(path.join(FIX, rel), 'utf8');

const FILES = [
  { path: 'package.json', content: read('npm/package.json') },
  { path: 'package-lock.json', content: read('npm/package-lock.json') },
  { path: 'web/package.json', content: read('npm/package.json') },
  { path: 'web/yarn.lock', content: read('yarn/yarn.lock') },
  { path: 'tools/pnpm-lock.yaml', content: read('pnpm/pnpm-lock.yaml') },
  { path: 'py/pyproject.toml', content: read('poetry/pyproject.toml') },
  { path: 'py/poetry.lock', content: read('poetry/poetry.lock') },
  { path: 'api/requirements-dev.txt', content: 'pytest==7.4.3\n' },
  { path: 'crates/demo/Cargo.toml', content: read('cargo/Cargo.toml') },
  { path: 'crates/demo/Cargo.lock', content: read('cargo/Cargo.lock') },
  // Not lockfiles, or in a vendored folder.
  { path: 'src/index.js', content: 'export const x = 1;\n' },
  { path: 'node_modules/left-pad/package-lock.json', content: read('npm/package-lock.json').replace('demo-app', 'left-pad') },
  // Excluded by the run's exclusions.
  { path: 'legacy/Cargo.lock', content: read('cargo/Cargo.lock').replace('version = 3', 'version = 3 # legacy') },
];

describe('deps_secrets stage: lockfile extraction', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    t.cleanup();
  });

  const run = (commitSha = COMMIT_A, exclusions = ['legacy/']) =>
    runPipeline({
      db,
      stages: [depsSecretsStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: commitSha, branch: 'main', exclusions },
    });
  const shaOf = (p, commit = COMMIT_A) => fakeBlobSha(`${commit}:${p}`);
  const lockfiles = () => db.prepare('SELECT blob_sha, ecosystem, format FROM raw_lockfile ORDER BY format').all();
  const entries = (blobSha) =>
    db
      .prepare('SELECT package, version, is_direct, is_dev FROM raw_lockfile_entry WHERE blob_sha = ? ORDER BY package, version')
      .all(blobSha)
      .map((r) => [r.package, r.version, r.is_direct, r.is_dev]);
  const stageRow = (runId) => db.prepare("SELECT status, rows_written, error FROM pipeline_stage WHERE run_id = ? AND stage = 'deps_secrets'").get(runId);

  it('replaces the run:null entry in the stage registry', () => {
    const entry = STAGES.find((s) => s.id === 'deps_secrets');
    expect(entry).toBe(depsSecretsStage);
    expect(typeof entry.run).toBe('function');
    expect(entry.label).toBe('Dependencies & secrets');
  });

  it('detects every supported lockfile at HEAD and writes raw_lockfile with ecosystem and format', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const result = run();
    expect(result.status).toBe('done');
    expect(lockfiles()).toEqual(
      [
        { blob_sha: shaOf('crates/demo/Cargo.lock'), ecosystem: 'crates', format: 'cargo' },
        { blob_sha: shaOf('package-lock.json'), ecosystem: 'npm', format: 'package-lock' },
        { blob_sha: shaOf('tools/pnpm-lock.yaml'), ecosystem: 'npm', format: 'pnpm' },
        { blob_sha: shaOf('py/poetry.lock'), ecosystem: 'pypi', format: 'poetry' },
        { blob_sha: shaOf('api/requirements-dev.txt'), ecosystem: 'pypi', format: 'requirements' },
        { blob_sha: shaOf('web/yarn.lock'), ecosystem: 'npm', format: 'yarn' },
      ].sort((a, b) => a.format.localeCompare(b.format)),
    );
    const total = db.prepare('SELECT count(*) AS n FROM raw_lockfile_entry').get().n;
    const metricRows = db.prepare('SELECT count(*) AS n FROM metric_dependency').get().n; // DEPHL-006: one per entry
    expect(metricRows).toBe(total);
    expect(stageRow(result.runId)).toEqual({ status: 'done', rows_written: 6 + total + metricRows, error: null });
  });

  it('writes raw_lockfile_entry with direct and dev flags from the sibling manifest', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    run();
    const npmRows = [
      ['@types/node', '20.10.0', 1, 1],
      ['debug', '4.3.4', 1, 0],
      ['ms', '2.1.2', 0, 0],
      ['ms', '2.1.3', 1, 0],
      ['undici-types', '5.26.5', 0, 1],
    ];
    expect(entries(shaOf('package-lock.json'))).toEqual(npmRows);
    expect(entries(shaOf('web/yarn.lock'))).toEqual(npmRows);
    expect(entries(shaOf('api/requirements-dev.txt'))).toEqual([['pytest', '7.4.3', 1, 1]]);
    const cargo = entries(shaOf('crates/demo/Cargo.lock'));
    expect(cargo.find((r) => r[0] === 'tempfile')).toEqual(['tempfile', '3.8.1', 1, 1]);
    expect(cargo.find((r) => r[0] === 'serde')).toEqual(['serde', '1.0.193', 1, 0]);
    const poetry = entries(shaOf('py/poetry.lock'));
    expect(poetry.find((r) => r[0] === 'pytest')).toEqual(['pytest', '7.4.3', 1, 1]);
    expect(poetry.find((r) => r[0] === 'requests')).toEqual(['requests', '2.31.0', 1, 0]);
  });

  it('ignores excluded paths and lockfiles inside vendored folders', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    run();
    const shas = lockfiles().map((r) => r.blob_sha);
    expect(shas).not.toContain(shaOf('legacy/Cargo.lock'));
    expect(shas).not.toContain(shaOf('node_modules/left-pad/package-lock.json'));
    expect(shas).not.toContain(shaOf('src/index.js'));
  });

  it('never executes a package manager', () => {
    const spies = ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync'].map((fn) => vi.spyOn(childProcess, fn));
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    run();
    for (const s of spies) expect(s).not.toHaveBeenCalled();
  });

  it('does not re-parse a lockfile blob already in raw_lockfile, and rows written stay stable', () => {
    const parse = vi.fn(() => [{ package: 'left-pad', version: '1.3.0', isDirect: true, isDev: false }]);
    const registry = createLockfileRegistry([
      { format: 'package-lock', ecosystem: 'npm', match: (name) => name === 'package-lock.json', manifest: null, parse },
    ]);
    const lock = { path: 'package-lock.json', content: '{"lockfileVersion":3,"packages":{}}', sha: fakeBlobSha('shared-lock') };
    seedCommit(db, { commitSha: COMMIT_A, files: [lock], runStatus: null });
    seedCommit(db, { commitSha: COMMIT_B, files: [{ ...lock, path: 'app/package-lock.json' }], runStatus: null });

    const ctx = (commitSha) => ({ db, commitSha, isExcluded: () => false, progress: () => {} });
    const first = db.transaction(() => runDepsSecrets(ctx(COMMIT_A), { registry }))();
    const second = db.transaction(() => runDepsSecrets(ctx(COMMIT_B), { registry }))();
    expect(parse).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ rowsWritten: 3 }); // lockfile + entry + metric_dependency (DEPHL-006)
    expect(second).toEqual({ rowsWritten: 3 });
    expect(entries(lock.sha)).toEqual([['left-pad', '1.3.0', 1, 0]]);
  });

  it('logs a warning for a malformed lockfile and returns {rowsWritten, warning} without failing the run', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    seedCommit(db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'package-lock.json', content: '{ "lockfileVersion": 3, "packages": {' },
        { path: 'api/requirements.txt', content: 'flask==3.0.0\n' },
      ],
      runStatus: null,
    });
    const ctx = { db, commitSha: COMMIT_A, isExcluded: () => false, progress: () => {} };
    const result = db.transaction(() => runDepsSecrets(ctx))();
    expect(result.rowsWritten).toBe(3); // lockfile + entry + metric_dependency (DEPHL-006)
    expect(result.warning).toMatch(/package-lock\.json/);
    expect(warn).toHaveBeenCalled();
    expect(lockfiles().map((r) => r.format)).toEqual(['requirements']);

    const piped = run(COMMIT_A, []);
    expect(piped.status).toBe('done');
    expect(stageRow(piped.runId)).toMatchObject({ status: 'done', rows_written: 3 });
    expect(stageRow(piped.runId).error).toMatch(/malformed|package-lock\.json/i);
  });

  it('exposes a format registry the stage uses, so new formats need no stage change', () => {
    expect(LOCKFILE_FORMATS.map((f) => f.format)).toEqual([
      'package-lock',
      'yarn',
      'pnpm',
      'poetry',
      'requirements',
      'cargo',
      // DEPHL-002
      'go.sum',
      'nuget-lock',
      'gradle',
      'maven',
      // RUBY-008
      'gemfile-lock',
      // CCPP-009
      'conan-lock',
      'vcpkg-manifest',
    ]);
    expect(defaultLockfileRegistry.formatForPath('a/b/Cargo.lock').format).toBe('cargo');
    expect(defaultLockfileRegistry.formatForPath('requirements-prod.txt').format).toBe('requirements');
    expect(defaultLockfileRegistry.formatForPath('docs/requirements.md')).toBeNull();

    const goSum = {
      format: 'go.sum',
      ecosystem: 'go',
      match: (name) => name === 'go.sum',
      manifest: 'go.mod',
      parse: (text, { manifestText }) => [
        { package: 'github.com/pkg/errors', version: text.trim(), isDirect: manifestText.includes('pkg/errors'), isDev: false },
      ],
    };
    // Swap the built-in go.sum parser (DEPHL-002) for the stub.
    const registry = createLockfileRegistry([...LOCKFILE_FORMATS.filter((f) => f.format !== 'go.sum'), goSum]);
    seedCommit(db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'go.mod', content: 'module x\nrequire github.com/pkg/errors v0.9.1\n' },
        { path: 'go.sum', content: 'v0.9.1\n' },
      ],
      runStatus: null,
    });
    const ctx = { db, commitSha: COMMIT_A, isExcluded: () => false, progress: () => {} };
    db.transaction(() => runDepsSecrets(ctx, { registry }))();
    expect(lockfiles()).toEqual([{ blob_sha: shaOf('go.sum'), ecosystem: 'go', format: 'go.sum' }]);
    expect(entries(shaOf('go.sum'))).toEqual([['github.com/pkg/errors', 'v0.9.1', 1, 0]]);
  });
});
