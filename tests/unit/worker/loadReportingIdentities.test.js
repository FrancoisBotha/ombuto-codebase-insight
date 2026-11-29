// AUTHID-007 (epic 46 FR-225 / FR-227): the report uses human identities.
// report_snapshot.author_count / active_author_count and the 'auto'
// single-owner setting count distinct human identities (raw_commit.author_id
// joined to metric_author); the ownership sub-score covers source files with a
// known bus factor (bus factor 0 = no credit, a "0" bucket in the detail);
// ownership risks name the identity's display name, and a source file with bus
// factor 0 raises "No human owner for <path>".
import { describe, it, expect, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { loadReportingStage } from '../../../src/worker/stages/loadReporting.js';
import { RISK_PROVIDERS, SUBSCORE_PROVIDERS, historyWindowAuthorCount, ownershipSeverity } from '../../../src/worker/report/providers.js';
import { ownershipBusFactorScore, WEIGHTS_VERSION } from '../../../src/shared/report/healthScore.js';
import { makeTempDb, seedCommit, seedHistory, seedSymbol, seedBlame, fakeBlobSha, COMMIT_A } from '../main/queries/seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000;
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);

const FILES = [
  { path: 'src/app.js', lines: 10 },
  { path: 'src/b.js', lines: 5 },
  { path: 'README.md', lines: 4 },
];

const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

/** Four commits (H1, H2, H3, COMMIT_A) by the given `{author, email?}`; blame on every file. */
function seedRepo(db, authors) {
  seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'hard', fn: { decisionPoints: 25 } });
  seedSymbol(db, { blobSha: blob('src/b.js'), kind: 'function', name: 'tiny', fn: { decisionPoints: 1 } });
  const [a1, a2, a3, a4] = authors;
  seedHistory(db, [
    {
      sha: H1,
      committedAt: T - 200 * DAY,
      ...a1,
      subject: 'add',
      files: [
        { path: 'src/app.js', changeType: 'A', added: 10 },
        { path: 'src/b.js', changeType: 'A', added: 5 },
        { path: 'README.md', changeType: 'A', added: 4 },
      ],
    },
    { sha: H2, parents: [H1], committedAt: T - 100 * DAY, ...a2, subject: 'docs', files: [{ path: 'README.md', added: 1 }] },
    { sha: H3, parents: [H2], committedAt: T - 30 * DAY, ...a3, subject: 'edit', files: [{ path: 'src/app.js', added: 4 }] },
    { sha: COMMIT_A, parents: [H3], committedAt: T, ...a4, subject: 'edit', files: [{ path: 'src/app.js', added: 1 }] },
  ]);
  seedBlame(db, COMMIT_A, 'src/app.js', [
    { start: 1, count: 6, sha: H1 },
    { start: 7, count: 4, sha: H3 },
  ]);
  seedBlame(db, COMMIT_A, 'src/b.js', [{ start: 1, count: 5, sha: H1 }]);
  seedBlame(db, COMMIT_A, 'README.md', [{ start: 1, count: 4, sha: H2 }]);
}

const ANN = { author: 'Ann', email: 'ann@example.com' };
const ANN_FULL = { author: 'Ann Smith', email: 'ann@example.com' }; // same person, merged by email
const BOB = { author: 'Bob', email: 'bob@example.com' };
const DEPENDABOT = { author: 'dependabot[bot]', email: '49699333+dependabot[bot]@users.noreply.github.com' };
const RENOVATE = { author: 'renovate[bot]', email: '29139614+renovate[bot]@users.noreply.github.com' };

describe('load_reporting · human identities (AUTHID-007)', () => {
  let t;
  let db;
  afterEach(() => t?.cleanup());

  const startRun = (extra = {}) => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: T, ...extra });
  const fakeHistoryStage = { id: 'extract_history', label: 'Extract history', run: () => 0 };
  const runAll = (extra) => runPipeline({ db, stages: [fakeHistoryStage, transformStage, loadReportingStage], startRun: startRun(extra) });
  const snapshot = () => db.prepare('SELECT * FROM report_snapshot WHERE commit_sha = ?').get(COMMIT_A);
  const subscore = (key) => db.prepare('SELECT * FROM report_subscore WHERE commit_sha = ? AND score_key = ?').get(COMMIT_A, key);

  it('author_count and active_author_count count distinct human identities', () => {
    t = makeTempDb();
    db = t.db;
    // Records: Ann, Bob, dependabot, Ann Smith (= Ann by email). Humans: Ann, Bob.
    // In the last 90 days: dependabot (H3) and Ann Smith (COMMIT_A): one human.
    seedRepo(db, [ANN, BOB, DEPENDABOT, ANN_FULL]);
    expect(runAll({ ownershipRisks: true }).status).toBe('done');
    expect(snapshot().commit_count).toBe(4);
    expect(snapshot().author_count).toBe(2);
    expect(snapshot().active_author_count).toBe(1);
  });

  it("historyWindowAuthorCount counts human identities: one human and bots is a solo repo for 'auto'", () => {
    t = makeTempDb();
    db = t.db;
    seedRepo(db, [ANN, DEPENDABOT, RENOVATE, ANN_FULL]);
    expect(runAll().status).toBe('done');
    expect(historyWindowAuthorCount(db, COMMIT_A)).toBe(1);
    expect(snapshot().ownership_risks).toBe(0);
    expect(subscore('ownership')).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) FROM report_risk WHERE commit_sha = ? AND category = 'ownership'").pluck().get(COMMIT_A)).toBe(0);
  });

  it('historyWindowAuthorCount still counts two humans as several', () => {
    t = makeTempDb();
    db = t.db;
    seedRepo(db, [ANN, DEPENDABOT, BOB, ANN_FULL]);
    runAll();
    expect(historyWindowAuthorCount(db, COMMIT_A)).toBe(2);
    expect(snapshot().ownership_risks).toBe(1);
  });

  it('the ownership sub-score detail lists a "0" bucket in files_by_bus_factor', () => {
    t = makeTempDb();
    db = t.db;
    seedRepo(db, [ANN, BOB, BOB, ANN]);
    runAll({ ownershipRisks: true });
    const detail = JSON.parse(subscore('ownership').detail);
    expect(detail.files_by_bus_factor).toHaveProperty('0');
  });

  it('WEIGHTS_VERSION is unchanged (input correction, not a formula change)', () => {
    expect(WEIGHTS_VERSION).toBe('provisional-11');
  });
});

describe('ownershipBusFactorScore · bus factor 0 (AUTHID-007)', () => {
  it('a bus-factor-0 file scores no credit and is listed in the "0" bucket', () => {
    const r = ownershipBusFactorScore([
      { busFactor: 0, loc: 100 },
      { busFactor: 3, loc: 100 },
    ]);
    expect(r.score).toBe(50);
    expect(r.detail.files_by_bus_factor['0']).toBe(1);
  });

  it('always lists the "0" bucket, even when empty', () => {
    const r = ownershipBusFactorScore([{ busFactor: 2, loc: 10 }]);
    expect(r.detail.files_by_bus_factor).toEqual({ 0: 0, 1: 0, 2: 1, '3+': 0 });
  });
});

describe('ownership providers over source files and identities (AUTHID-007)', () => {
  let t;
  let db;
  afterEach(() => t?.cleanup());

  const sub = SUBSCORE_PROVIDERS.find((p) => p.key === 'ownership');
  const risk = RISK_PROVIDERS.find((p) => p.id === 'ownership');

  const file = (over) => ({
    path: 'src/x.js',
    loc: 100,
    isTest: false,
    hasTest: 0,
    churnCommits: 3,
    busFactor: 1,
    topOwnerId: null,
    topOwnerShare: null,
    authorCount: 1,
    ...over,
  });

  /** raw_author rows plus metric_author identities; returns Ann's identity id. */
  function seedIdentities() {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, committedAt: T, analysedAt: T + 100, files: FILES, runStatus: null });
    const ins = db.prepare('INSERT INTO raw_author (name, email) VALUES (?, ?) RETURNING id');
    const annId = ins.get('ann', 'ann@example.com').id;
    const annFullId = ins.get('Ann Smith', 'ann@example.com').id;
    const m = db.prepare('INSERT INTO metric_author (author_id, identity_id, kind, merge_rule, display_name) VALUES (?, ?, ?, ?, ?)');
    m.run(annId, annId, 'human', 'none', 'Ann Smith');
    m.run(annFullId, annId, 'human', 'email', 'Ann Smith');
    return annId;
  }

  it('the sub-score covers source files (has_test not NULL) with a known bus factor only', () => {
    const files = [
      file({ path: 'src/a.js', busFactor: 3, loc: 100 }),
      file({ path: 'src/a.test.js', isTest: true, hasTest: null, busFactor: 1, loc: 100 }),
      file({ path: 'README.md', hasTest: null, busFactor: 1, loc: 100 }),
      file({ path: 'src/unblamed.js', busFactor: null, loc: 100 }),
    ];
    const r = sub.compute({ files, ownershipRisks: true });
    expect(r.score).toBe(100);
    expect(r.detail.files).toBe(1);
  });

  it('a source file with bus factor 0 scores 0 credit in the sub-score', () => {
    const files = [file({ path: 'src/a.js', busFactor: 3, loc: 100 }), file({ path: 'src/gen.js', busFactor: 0, loc: 100 })];
    const r = sub.compute({ files, ownershipRisks: true });
    expect(r.score).toBe(50);
    expect(r.detail.files_by_bus_factor['0']).toBe(1);
  });

  it("names the top owner identity's display name", () => {
    const annId = seedIdentities();
    const out = risk.collect({ db, commitSha: COMMIT_A, files: [file({ topOwnerId: annId, topOwnerShare: 0.95, loc: 300 })], ownershipRisks: true });
    expect(out).toHaveLength(1);
    expect(out[0].title).toBe('Single owner for src/x.js');
    expect(out[0].detail).toMatch(/^Ann Smith wrote 95%/);
  });

  it('a source file with bus factor 0 raises "No human owner for <path>" (category ownership)', () => {
    seedIdentities();
    const files = [
      file({ path: 'src/gen.js', busFactor: 0, authorCount: 0, loc: 300 }),
      file({ path: 'README.md', hasTest: null, busFactor: 0, authorCount: 0, loc: 300 }),
      file({ path: 'src/gen.test.js', isTest: true, hasTest: null, busFactor: 0, authorCount: 0, loc: 300 }),
    ];
    const out = risk.collect({ db, commitSha: COMMIT_A, files, ownershipRisks: true });
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      category: 'ownership',
      title: 'No human owner for src/gen.js',
      targetKind: 'file',
      targetRef: 'src/gen.js',
      severity: ownershipSeverity(1, 300, null),
    });
    expect(out[0].detail).toMatch(/bus factor 0/);
  });

  it('the "No human owner" severity follows the single-owner rules (size and hotspot rank)', () => {
    seedIdentities();
    const big = file({ path: 'src/big.js', busFactor: 0, authorCount: 0, loc: 1500 });
    const small = file({ path: 'src/small.js', busFactor: 0, authorCount: 0, loc: 50 });
    const ctx = { db, commitSha: COMMIT_A, files: [big, small], ownershipRisks: true };
    const sev = (out, p) => out.find((r) => r.targetRef === p).severity;
    const plain = risk.collect(ctx);
    expect(sev(plain, 'src/big.js')).toBe('high');
    expect(sev(plain, 'src/small.js')).toBe('medium');
    const ranked = risk.collect({ ...ctx, hotspots: [{ path: 'src/big.js', rank: 1 }] });
    expect(sev(ranked, 'src/big.js')).toBe('critical');
  });

  it('raises no ownership risk when single-owner risks are off', () => {
    seedIdentities();
    expect(risk.collect({ db, commitSha: COMMIT_A, files: [file({ busFactor: 0 })], ownershipRisks: false })).toEqual([]);
  });
});
