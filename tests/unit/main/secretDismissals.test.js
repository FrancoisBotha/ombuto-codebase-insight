// QFP-007 (epic 51 FR-255, NFR-020): a secret finding can be dismissed
// (not_a_problem / intended) and restored. Dismissals live in
// user_finding_dismissal, keyed by a fingerprint of rule id, path and masked
// preview (never the value, never the line). Dismissed findings stay listed
// (flagged) on the Secrets tab, and are left out of the Secrets sub-score, the
// secret risks and the report counts.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { secretFingerprint } from '../../../src/shared/secretFingerprint.js';
import { dismissSecretFinding, restoreSecretFinding } from '../../../src/main/queries/secretDismissals.js';
import { getSecretFindings } from '../../../src/main/queries/secretQueries.js';
import { DISMISSAL_REASONS } from '../../../src/main/queries/antipatternDismissals.js';
import { runDepsSecrets } from '../../../src/worker/stages/depsSecrets.js';
import { runLoadReporting, loadReportingStage } from '../../../src/worker/stages/loadReporting.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage } from '../../../src/worker/stages/transform.js';
import { buildReportModel } from '../../../src/main/report/reportModel.js';
import { renderReportMarkdown } from '../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml } from '../../../src/shared/report/reportHtml.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from './queries/seedInsightDb.js';
import { buildReportFixture, CURRENT } from './report/reportFixture.js';
import { AWS_ACCESS_KEY, GENERIC_API_KEY } from '../../fixtures/secrets/secretCases.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const FILES = [
  { path: 'config/app.env', content: `# config\nAWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY}\n`, language: null },
  { path: 'src/settings.py', content: `api_key = ${GENERIC_API_KEY}\n` },
];

describe('secretFingerprint (QFP-007)', () => {
  const f = { ruleId: 'aws-access-key-id', path: 'config/app.env', maskedPreview: 'AKIA************WXYZ' };

  it('is the SHA-256 hex of rule id, path and masked preview', () => {
    const fp = secretFingerprint(f);
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    expect(fp).toBe(crypto.createHash('sha256').update([f.ruleId, f.path, f.maskedPreview].join('\u0000')).digest('hex'));
  });

  it('ignores the line and the commit, and changes with rule, path or preview', () => {
    const fp = secretFingerprint(f);
    expect(secretFingerprint({ ...f, line: 2, commitSha: COMMIT_A })).toBe(fp);
    expect(secretFingerprint({ ...f, line: 40, commitSha: COMMIT_B })).toBe(fp);
    expect(secretFingerprint({ ...f, ruleId: 'github-token' })).not.toBe(fp);
    expect(secretFingerprint({ ...f, path: 'config/other.env' })).not.toBe(fp);
    expect(secretFingerprint({ ...f, maskedPreview: 'AKIA************ABCD' })).not.toBe(fp);
  });
});

describe('secret finding dismissal (QFP-007)', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });
  afterEach(() => t.cleanup());

  const scan = (commitSha) =>
    db.transaction(() => runDepsSecrets({ db, commitSha, isExcluded: () => false, progress: () => {}, onlineLookups: false }))();
  const dismissals = () => db.prepare('SELECT * FROM user_finding_dismissal ORDER BY fingerprint').all();
  const aws = (commitSha = COMMIT_A) => getSecretFindings(db, commitSha).findings.find((x) => x.ruleId === 'aws-access-key-id');

  function seedScanned(commitSha = COMMIT_A, files = FILES, analysedAt = 1_700_000_100) {
    seedCommit(db, { commitSha, files, analysedAt });
    scan(commitSha);
  }

  it('getSecretFindings gives every finding its fingerprint, dismissed: false and reason: null by default', () => {
    seedScanned();
    const res = getSecretFindings(db, COMMIT_A);
    expect(res.findings.length).toBe(2);
    for (const f of res.findings) {
      expect(f.fingerprint).toBe(secretFingerprint(f));
      expect(f).toMatchObject({ dismissed: false, reason: null });
    }
    expect(res).toMatchObject({ total: 2, active: 2, dismissed: 0, counts: { critical: 1, warning: 1 } });
  });

  it('dismisses with a reason, writing one user_finding_dismissal row as the anti-pattern dismissals do', () => {
    seedScanned();
    const f = aws();
    const rec = dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: f.fingerprint, reason: 'not_a_problem', now: 123 });
    expect(rec).toEqual({
      fingerprint: f.fingerprint,
      ruleId: 'aws-access-key-id',
      reason: 'not_a_problem',
      pathAtDismissal: 'config/app.env',
      dismissedAt: 123,
      commitShaAtDismissal: COMMIT_A,
    });
    expect(dismissals()).toEqual([
      {
        fingerprint: f.fingerprint,
        rule_id: 'aws-access-key-id',
        reason: 'not_a_problem',
        path_at_dismissal: 'config/app.env',
        dismissed_at: 123,
        commit_sha_at_dismissal: COMMIT_A,
      },
    ]);
    // A second dismissal replaces the first (new reason).
    dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: f.fingerprint, reason: 'intended', now: 124 });
    expect(dismissals()).toHaveLength(1);
    expect(dismissals()[0]).toMatchObject({ reason: 'intended', dismissed_at: 124 });
  });

  it('accepts only not_a_problem or intended, and returns null (nothing written) for an unknown fingerprint', () => {
    seedScanned();
    expect(DISMISSAL_REASONS).toEqual(['not_a_problem', 'intended']);
    const fp = aws().fingerprint;
    expect(() => dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: fp, reason: 'meh' })).toThrow(TypeError);
    expect(() => dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: '', reason: 'intended' })).toThrow(TypeError);
    expect(dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: 'f'.repeat(64), reason: 'intended' })).toBeNull();
    expect(dismissals()).toEqual([]);
  });

  it('getSecretFindings marks a dismissed finding with its reason and counts active and dismissed separately', () => {
    seedScanned();
    dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: aws().fingerprint, reason: 'intended' });
    const res = getSecretFindings(db, COMMIT_A);
    expect(res).toMatchObject({ total: 2, active: 1, dismissed: 1, counts: { critical: 0, warning: 1 } });
    expect(aws()).toMatchObject({ dismissed: true, reason: 'intended' });
    // Active findings first.
    expect(res.findings.map((f) => f.dismissed)).toEqual([false, true]);
  });

  it('restores a dismissed finding: deletes its row and the finding is active again', () => {
    seedScanned();
    const fp = aws().fingerprint;
    dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: fp, reason: 'intended' });
    expect(restoreSecretFinding(db, fp)).toEqual({ fingerprint: fp, restored: true });
    expect(dismissals()).toEqual([]);
    expect(aws()).toMatchObject({ dismissed: false, reason: null });
    expect(restoreSecretFinding(db, fp)).toEqual({ fingerprint: fp, restored: false });
  });

  it('survives re-analysis and a new commit where the line moved, while the fingerprint matches', () => {
    seedScanned();
    const fp = aws().fingerprint;
    dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: fp, reason: 'not_a_problem' });
    // Re-analysis of the same commit.
    scan(COMMIT_A);
    expect(aws()).toMatchObject({ fingerprint: fp, dismissed: true });
    // A new commit with the key three lines lower.
    const moved = [{ ...FILES[0], content: `# config\n\n\n\nAWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY}\n` }, FILES[1]];
    seedScanned(COMMIT_B, moved, 1_700_000_200);
    const b = aws(COMMIT_B);
    expect(b.line).toBe(5);
    expect(b).toMatchObject({ fingerprint: fp, dismissed: true, reason: 'not_a_problem' });
    // A different path is a different finding: not dismissed.
    const renamed = [{ ...FILES[0], path: 'config/prod.env' }, FILES[1]];
    seedCommit(db, { commitSha: 'c'.repeat(40), files: renamed, analysedAt: 1_700_000_300 });
    scan('c'.repeat(40));
    expect(aws('c'.repeat(40))).toMatchObject({ dismissed: false });
  });

  it('leaves dismissed findings out of the Secrets sub-score and the secret risks', () => {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const run = runPipeline({
      db,
      stages: [transformStage, loadReportingStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', committedAt: 1_700_000_000 },
    });
    expect(run.status).toBe('done');
    scan(COMMIT_A);
    const load = () => db.transaction(() => runLoadReporting({ db, commitSha: COMMIT_A, secretScan: true }))();
    const sub = () =>
      db.prepare("SELECT score, detail FROM report_subscore WHERE commit_sha = ? AND score_key = 'secrets'").get(COMMIT_A);
    const risks = () => db.prepare("SELECT target_ref FROM report_risk WHERE commit_sha = ? AND category = 'secret'").all(COMMIT_A);
    load();
    expect(JSON.parse(sub().detail)).toMatchObject({ findings: 2, provider: 1, entropy: 1 });
    expect(risks()).toHaveLength(2);

    const f = aws();
    dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: f.fingerprint, reason: 'not_a_problem' });
    const generic = getSecretFindings(db, COMMIT_A).findings.find((x) => x.ruleId === 'generic-high-entropy');
    dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: generic.fingerprint, reason: 'intended' });
    load();
    expect(sub().score).toBe(100);
    expect(JSON.parse(sub().detail)).toMatchObject({ findings: 0 });
    expect(risks()).toEqual([]);
  });

  it('user_finding_dismissal is still named only by the dismissal helper module', () => {
    for (const rel of ['src/main/queries/secretDismissals.js', 'src/main/queries/secretQueries.js', 'src/worker/report/providers.js']) {
      expect(read(rel), rel).not.toContain('user_finding_dismissal');
    }
  });
});

describe('report counts cover active secret findings only (QFP-007)', () => {
  let fx;
  afterEach(() => fx?.cleanup());

  it('drops a dismissed finding from the secrets section and says "N dismissed"', async () => {
    fx = await buildReportFixture();
    const model = () => buildReportModel(fx.db, CURRENT, { sections: ['secrets', 'health'], repoName: 'fixture-repo' });
    const before = model().sections.secrets;
    expect(before).toMatchObject({ total: 1, dismissed: 0 });
    expect(renderReportMarkdown(model())).not.toMatch(/\bdismissed\b/);

    const [f] = getSecretFindings(fx.db, CURRENT).findings;
    dismissSecretFinding(fx.db, { commitSha: CURRENT, fingerprint: f.fingerprint, reason: 'not_a_problem' });
    fx.db.transaction(() => runLoadReporting({ db: fx.db, commitSha: CURRENT, secretScan: true }))();

    const m = model();
    expect(m.sections.secrets).toMatchObject({ total: 0, dismissed: 1, bySeverity: { critical: 0, warning: 0 }, byRule: [], paths: [] });
    expect(m.sections.health.subscores.find((s) => s.key === 'secrets')).toMatchObject({ status: 'analysed', score: 100 });
    expect(renderReportMarkdown(m)).toContain('1 dismissed');
    expect(renderReportHtml(m)).toContain('1 dismissed');
  });
});

describe('secret dismissal IPC and schema (QFP-007)', () => {
  it('defines dismiss and restore channels, documented in the header, with main handlers and preload bridge', async () => {
    const { IPC } = await import('../../../src/shared/ipcChannels.js');
    expect(IPC.SECRET_DISMISS).toBe('secrets:dismiss');
    expect(IPC.SECRET_RESTORE).toBe('secrets:restore');
    const text = read('src/shared/ipcChannels.js');
    const header = text.slice(0, text.indexOf('export const IPC'));
    for (const key of ['SECRET_DISMISS', 'SECRET_RESTORE']) expect(header).toMatch(new RegExp(`^//\\s+${key}\\b`, 'm'));

    const main = read('src/main/main.js');
    expect(main).toContain('ipcMain.handle(IPC.SECRET_DISMISS,');
    expect(main).toContain('ipcMain.handle(IPC.SECRET_RESTORE,');
    expect(main).toMatch(/dismissSecretFinding\(db, \{ commitSha: repo\.headSha \?\? null, fingerprint: args\.fingerprint, reason: args\.reason \}\)/);
    const preload = read('src/preload/preload.cjs');
    expect(preload).toContain("SECRET_DISMISS: 'secrets:dismiss'");
    expect(preload).toContain("SECRET_RESTORE: 'secrets:restore'");
    expect(preload).toMatch(/dismiss: \(fingerprint, reason\) => ipcRenderer\.invoke\(IPC\.SECRET_DISMISS, \{ fingerprint, reason \}\)/);
    expect(preload).toMatch(/restore: \(fingerprint\) => ipcRenderer\.invoke\(IPC\.SECRET_RESTORE, fingerprint\)/);
  });

  it("Schema.ddl's user_finding_dismissal comment covers secret findings and the table has no new column", () => {
    const ddl = read('docs/Data Model/Schema.ddl');
    const end = ddl.indexOf('CREATE TABLE user_finding_dismissal');
    const comment = ddl.slice(ddl.lastIndexOf('\n\n', end), end);
    expect(comment).toMatch(/secret finding/i);
    expect(comment).toMatch(/metric_secret_finding/);
    const body = ddl.slice(end, ddl.indexOf(');', end));
    const cols = body.split('\n').slice(1).map((l) => l.trim().split(/\s+/)[0]).filter(Boolean);
    expect(cols).toEqual(['fingerprint', 'rule_id', 'reason', 'path_at_dismissal', 'dismissed_at', 'commit_sha_at_dismissal']);
  });
});
