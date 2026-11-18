// The deps_secrets stage, secrets half (SECRT-003, FR-057, NFR-015): scans the
// commit's text blobs from raw_blob_content with the shared secret-rules
// module into metric_secret_finding, skipping lockfiles, generated, binary and
// excluded files, with first_seen_sha from raw_blame_range. The full secret
// value must never reach the database, warnings, progress, logs or the
// stage's return value.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { depsSecretsStage, runDepsSecrets } from '../../../src/worker/stages/depsSecrets.js';
// The real detector, wrapped in the error-path tests.
import { detect as realDetect } from '../../../src/shared/secretRules.js';
import { makeTempDb, seedCommit, seedHistory, seedBlame, COMMIT_A, COMMIT_B } from '../main/queries/seedInsightDb.js';
import {
  AWS_ACCESS_KEY,
  AWS_SECRET_KEY,
  GITHUB_PAT,
  STRIPE_SECRET,
  SLACK_BOT_TOKEN,
  JWT,
  GENERIC_API_KEY,
  DB_PASSWORD,
  PEM_RSA,
  PEM_BODY,
} from '../../fixtures/secrets/secretCases.js';

const INTRO_SHA = 'c'.repeat(40);
const LATER_SHA = 'd'.repeat(40);

const CONFIG = [
  '# app config',
  `AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY}`,
  `aws_secret_access_key = ${AWS_SECRET_KEY}`,
  'region = eu-west-1',
  `github_token: ${GITHUB_PAT}`,
].join('\n');

const FILES = [
  { path: 'config/app.env', content: CONFIG, language: null },
  { path: 'src/pay.js', content: `export const stripe = "${STRIPE_SECRET}";\nexport const jwt = "${JWT}";\n` },
  { path: 'src/clean.js', content: 'export const x = 1;\n' },
  // Skipped: lockfile, generated, binary, excluded.
  { path: 'package-lock.json', content: `{"lockfileVersion":3,"packages":{},"x":"${SLACK_BOT_TOKEN}"}` },
  { path: 'dist/bundle.min.js', content: `var k="${GITHUB_PAT}";\n`, generated: true },
  { path: 'assets/logo.png', binary: true, bytes: 100 },
  { path: 'legacy/old.env', content: `api_key = ${GENERIC_API_KEY}\n` },
];

describe('deps_secrets stage: secret scan', () => {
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

  const ctxFor = (extra = {}) => ({
    db,
    commitSha: COMMIT_A,
    isExcluded: (p) => p.startsWith('legacy/'),
    progress: () => {},
    ...extra,
  });
  const scan = (extra = {}, deps = {}) => db.transaction(() => runDepsSecrets(ctxFor(extra), deps))();
  const findings = (commit = COMMIT_A) =>
    db
      .prepare(
        'SELECT commit_sha, path, line, rule_id, masked_preview, entropy, first_seen_sha FROM metric_secret_finding WHERE commit_sha = ? ORDER BY path, line, rule_id',
      )
      .all(commit);

  it('writes metric_secret_finding rows for every text blob at the commit', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const result = scan();
    const rows = findings();
    expect(rows.map((r) => [r.path, r.line, r.rule_id])).toEqual([
      ['config/app.env', 2, 'aws-access-key-id'],
      ['config/app.env', 3, 'aws-secret-access-key'],
      ['config/app.env', 5, 'github-token'],
      ['src/pay.js', 1, 'stripe-key'],
      ['src/pay.js', 2, 'jwt'],
    ]);
    for (const r of rows) {
      expect(r.commit_sha).toBe(COMMIT_A);
      expect(r.masked_preview).toMatch(/\*/);
      expect(typeof r.entropy).toBe('number');
      expect(r.entropy).toBeGreaterThan(0);
    }
    expect(rows[0].masked_preview).toBe(`${AWS_ACCESS_KEY.slice(0, 4)}${'*'.repeat(12)}${AWS_ACCESS_KEY.slice(-4)}`);
    expect(result.rowsWritten).toBeGreaterThanOrEqual(rows.length);
  });

  it('skips lockfiles, generated files, binary blobs and excluded paths', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    scan();
    const paths = new Set(findings().map((r) => r.path));
    expect(paths.has('package-lock.json')).toBe(false);
    expect(paths.has('dist/bundle.min.js')).toBe(false);
    expect(paths.has('assets/logo.png')).toBe(false);
    expect(paths.has('legacy/old.env')).toBe(false);

    // The same content outside those categories is found.
    seedCommit(db, {
      commitSha: COMMIT_B,
      files: [
        { path: 'notes.txt', content: `{"x":"${SLACK_BOT_TOKEN}"}` },
        { path: 'src/bundle.js', content: `var k="${GITHUB_PAT}";\n` },
        { path: 'legacy/old.env', content: `api_key = ${GENERIC_API_KEY}\n` },
      ],
      runStatus: null,
    });
    db.transaction(() => runDepsSecrets({ db, commitSha: COMMIT_B, isExcluded: () => false, progress: () => {} }))();
    expect(findings(COMMIT_B).map((r) => r.path)).toEqual(['legacy/old.env', 'notes.txt', 'src/bundle.js']);
  });

  it('sets first_seen_sha from raw_blame_range when blame is available, null otherwise', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    seedHistory(db, [
      { sha: INTRO_SHA, committedAt: 1_600_000_000, subject: 'add config' },
      { sha: LATER_SHA, parents: [INTRO_SHA], committedAt: 1_650_000_000, subject: 'add token' },
    ]);
    seedBlame(db, COMMIT_A, 'config/app.env', [
      { start: 1, count: 4, sha: INTRO_SHA },
      { start: 5, count: 1, sha: LATER_SHA },
    ]);
    scan();
    const byLine = Object.fromEntries(
      findings()
        .filter((r) => r.path === 'config/app.env')
        .map((r) => [r.line, r.first_seen_sha]),
    );
    expect(byLine).toEqual({ 2: INTRO_SHA, 3: INTRO_SHA, 5: LATER_SHA });
    for (const r of findings().filter((r) => r.path === 'src/pay.js')) expect(r.first_seen_sha).toBeNull();
  });

  it('skips the scan when ctx.secretScan is false and removes stale rows for that commit', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'b.env', content: `AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY}\n` }], runStatus: null });
    const on = scan();
    db.transaction(() => runDepsSecrets({ db, commitSha: COMMIT_B, progress: () => {} }))();
    expect(findings()).toHaveLength(5);
    expect(findings(COMMIT_B)).toHaveLength(1);

    const result = scan({ secretScan: false });
    expect(findings()).toEqual([]);
    expect(findings(COMMIT_B)).toHaveLength(1); // other commits untouched
    expect(result.rowsWritten).toBe(on.rowsWritten - 5); // only the dependency half's rows
  });

  it('replaces rather than duplicates findings when re-run for the same commit', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const first = scan();
    const before = findings();
    expect(before).toHaveLength(5);
    const second = scan();
    expect(findings()).toEqual(before);
    expect(second.rowsWritten).toBe(first.rowsWritten);
    expect(db.prepare('SELECT count(*) AS n FROM metric_secret_finding').get().n).toBe(before.length);
  });

  it('turns a scan error on one blob into a warning and still scans the rest', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const detect = vi.fn((text, opts) => {
      if (text.includes('stripe')) throw new Error('boom');
      return realDetect(text, opts);
    });
    const result = scan({}, { detectSecrets: detect });
    expect(result.warning).toMatch(/src\/pay\.js/);
    expect(warn).toHaveBeenCalled();
    expect(findings().map((r) => r.path)).toEqual(['config/app.env', 'config/app.env', 'config/app.env']);

    const piped = runPipeline({
      db,
      stages: [{ ...depsSecretsStage, run: (ctx) => runDepsSecrets(ctx, { detectSecrets: detect }) }],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
    expect(piped.status).toBe('done');
  });

  it('NFR-015: full secret values appear nowhere in the db file, warnings, progress, logs or return value', () => {
    const secrets = [AWS_ACCESS_KEY, AWS_SECRET_KEY, GITHUB_PAT, STRIPE_SECRET, JWT, DB_PASSWORD, PEM_BODY];
    const files = [
      ...FILES.filter((f) => !f.path.startsWith('legacy/')),
      { path: 'deploy/db.yml', content: `url: postgres://app:${DB_PASSWORD}@db.internal:5432/app\n` },
      { path: 'keys/id_rsa', content: `${PEM_RSA}\n` },
      // A blob whose scan fails: its warning must not leak content either.
      { path: 'src/broken.js', content: `const t = "${GITHUB_PAT}"; // break-me\n` },
    ];
    seedCommit(db, { commitSha: COMMIT_A, files, runStatus: null });
    seedHistory(db, [{ sha: INTRO_SHA, committedAt: 1_600_000_000, subject: 'add config' }]);
    seedBlame(db, COMMIT_A, 'config/app.env', [{ start: 1, count: 5, sha: INTRO_SHA }]);

    const logged = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
      vi.spyOn(console, level).mockImplementation((...args) => logged.push(args.map(String).join(' ')));
    }
    const events = [];
    const detect = (text, opts) => {
      if (text.includes('break-me')) throw new Error(`could not scan ${text}`);
      return realDetect(text, opts);
    };
    const result = runPipeline({
      db,
      stages: [{ ...depsSecretsStage, run: (ctx) => runDepsSecrets(ctx, { detectSecrets: detect }) }],
      post: (e) => events.push(e),
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' },
    });
    expect(result.status).toBe('done');
    expect(db.prepare('SELECT count(*) AS n FROM metric_secret_finding').get().n).toBeGreaterThanOrEqual(7);

    const directReturn = db.transaction(() => runDepsSecrets(ctxFor({ isExcluded: () => false }), { detectSecrets: detect }))();
    const stageRows = db.prepare('SELECT * FROM pipeline_stage').all();
    const findingRows = db.prepare('SELECT * FROM metric_secret_finding').all();

    const surfaces = {
      events: JSON.stringify(events),
      logs: logged.join('\n'),
      result: JSON.stringify(result),
      directReturn: JSON.stringify(directReturn),
      stageRows: JSON.stringify(stageRows),
      findingRows: JSON.stringify(findingRows),
    };
    expect(directReturn.warning).toMatch(/src\/broken\.js/);

    // The checkout's own file content (raw_blob_content and its FTS index) is
    // the only legitimate copy (Epic 9 §10). Drop it, compact the file, and
    // nothing the stage wrote may still hold a secret.
    const dbFile = db.name;
    db.prepare('DELETE FROM raw_blob_content').run();
    db.prepare("INSERT INTO raw_content_fts(raw_content_fts) VALUES ('rebuild')").run();
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.exec('VACUUM');
    db.close();
    const bytes = fs.readFileSync(dbFile).toString('latin1');
    const wal = fs.existsSync(`${dbFile}-wal`) ? fs.readFileSync(`${dbFile}-wal`).toString('latin1') : '';
    surfaces.dbFile = bytes + wal;

    for (const secret of secrets) {
      for (const [name, text] of Object.entries(surfaces)) {
        expect(text.includes(secret), `${name} leaks a secret`).toBe(false);
      }
    }
  });
});
