// Read-only secret findings queries (SECRT-005, epic 9 FR-058 / FR-059,
// NFR-015): the Secrets tab list and the Files gutter lines for one path.
// Seeded by running the real deps_secrets scan over the NFR-015 fake-key
// fixture, so the payloads are exactly what main would send over IPC.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getSecretFindings, getFileSecretLines } from '../../../../src/main/queries/secretQueries.js';
import { runDepsSecrets } from '../../../../src/worker/stages/depsSecrets.js';
import { SECRET_RULES } from '../../../../src/shared/secretRules.js';
import { makeTempDb, seedCommit, seedHistory, seedBlame, COMMIT_A, COMMIT_B } from './seedInsightDb.js';
import * as fakes from '../../../fixtures/secrets/secretCases.js';
import {
  AWS_ACCESS_KEY,
  AWS_SECRET_KEY,
  GITHUB_PAT,
  STRIPE_SECRET,
  JWT,
  GENERIC_API_KEY,
  PEM_RSA,
} from '../../../fixtures/secrets/secretCases.js';

const INTRO_SHA = 'c'.repeat(40);
const LONG_SUBJECT = `Add the application configuration ${'and more '.repeat(20)}`.trim();

const FILES = [
  {
    path: 'config/app.env',
    content: ['# app config', `AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY}`, `aws_secret_access_key = ${AWS_SECRET_KEY}`, 'region = eu-west-1', `github_token: ${GITHUB_PAT}`].join('\n'),
    language: null,
  },
  { path: 'src/pay.js', content: `export const stripe = "${STRIPE_SECRET}";\nexport const jwt = "${JWT}";\n` },
  { path: 'src/settings.py', content: `api_key = ${GENERIC_API_KEY}\n` },
  { path: 'keys/id_rsa', content: `${PEM_RSA}\n`, language: null },
  { path: 'src/clean.js', content: 'export const x = 1;\n' },
];

/** Every fake secret value in the NFR-015 fixture (strings of 8+ characters). */
const FAKE_SECRETS = Object.entries(fakes)
  .filter(([name, v]) => name !== 'SECRET_CASES' && typeof v === 'string' && v.length >= 8)
  .map(([, v]) => v);

describe('secret findings queries (SECRT-005)', () => {
  let t;
  let db;

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
  });

  afterEach(() => t.cleanup());

  const scan = (commitSha = COMMIT_A, extra = {}) =>
    db.transaction(() => runDepsSecrets({ db, commitSha, isExcluded: () => false, progress: () => {}, ...extra }))();

  function seedScanned({ blame = true } = {}) {
    seedCommit(db, { commitSha: COMMIT_A, files: FILES });
    if (blame) {
      seedHistory(db, [{ sha: INTRO_SHA, committedAt: 1_600_000_000, subject: LONG_SUBJECT }]);
      seedBlame(db, COMMIT_A, 'config/app.env', [{ start: 1, count: 5, sha: INTRO_SHA }]);
    }
    scan();
  }

  describe('getSecretFindings', () => {
    it('returns rule id, rule label, severity tone, path, line, masked preview, entropy and first-seen commit', () => {
      seedScanned();
      const res = getSecretFindings(db, COMMIT_A);
      expect(res.commitSha).toBe(COMMIT_A);
      expect(res.total).toBe(res.findings.length);
      expect(res.findings.length).toBeGreaterThanOrEqual(7);

      const aws = res.findings.find((f) => f.ruleId === 'aws-access-key-id');
      expect(aws).toMatchObject({
        ruleId: 'aws-access-key-id',
        ruleLabel: SECRET_RULES.find((r) => r.id === 'aws-access-key-id').title,
        severity: 'provider',
        tone: 'critical',
        path: 'config/app.env',
        line: 2,
        maskedPreview: `${AWS_ACCESS_KEY.slice(0, 4)}${'*'.repeat(12)}${AWS_ACCESS_KEY.slice(-4)}`,
      });
      expect(typeof aws.entropy).toBe('number');
      expect(aws.entropy).toBeGreaterThan(0);
      expect(aws.firstSeen).toMatchObject({ sha: INTRO_SHA, shortSha: INTRO_SHA.slice(0, 7), committedAt: 1_600_000_000 });
      expect(typeof aws.firstSeen.subject).toBe('string');
      expect(aws.firstSeen.subject.length).toBeLessThanOrEqual(80);
      expect(LONG_SUBJECT.startsWith(aws.firstSeen.subject.replace(/…$/, ''))).toBe(true);
    });

    it('gives entropy-only hits the warning tone and provider keys the critical tone', () => {
      seedScanned();
      const { findings } = getSecretFindings(db, COMMIT_A);
      const generic = findings.find((f) => f.ruleId === 'generic-high-entropy');
      expect(generic).toMatchObject({ severity: 'entropy', tone: 'warning', path: 'src/settings.py', line: 1 });
      for (const f of findings.filter((x) => x.ruleId !== 'generic-high-entropy')) expect(f.tone).toBe('critical');
      // Critical first, then by path and line.
      const firstWarning = findings.findIndex((f) => f.tone === 'warning');
      expect(findings.slice(firstWarning).every((f) => f.tone === 'warning')).toBe(true);
      expect(res2counts(findings)).toEqual({ critical: findings.length - 1, warning: 1 });
    });

    it('sets firstSeen to null when there is no blame for the line', () => {
      seedScanned();
      const pay = getSecretFindings(db, COMMIT_A).findings.filter((f) => f.path === 'src/pay.js');
      expect(pay.length).toBe(2);
      for (const f of pay) expect(f.firstSeen).toBeNull();
    });

    it('reports counts by tone', () => {
      seedScanned();
      const res = getSecretFindings(db, COMMIT_A);
      expect(res.counts).toEqual(res2counts(res.findings));
    });

    it('is scoped to the given commit and honours a limit', () => {
      seedScanned();
      seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'b.env', content: `AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY}\n` }] });
      scan(COMMIT_B);
      const b = getSecretFindings(db, COMMIT_B);
      expect(b.findings.map((f) => f.path)).toEqual(['b.env']);
      const limited = getSecretFindings(db, COMMIT_A, { limit: 2 });
      expect(limited.findings).toHaveLength(2);
      expect(limited.total).toBe(getSecretFindings(db, COMMIT_A).total);
    });

    it('returns an empty result, not an error, when the scan was off or found nothing', () => {
      seedCommit(db, { commitSha: COMMIT_A, files: FILES });
      scan(COMMIT_A, { secretScan: false });
      expect(getSecretFindings(db, COMMIT_A)).toEqual({
        commitSha: COMMIT_A,
        total: 0,
        active: 0,
        dismissed: 0,
        counts: { critical: 0, warning: 0 },
        findings: [],
      });

      seedCommit(db, { commitSha: COMMIT_B, files: [{ path: 'src/clean.js', content: 'export const x = 1;\n' }] });
      scan(COMMIT_B);
      expect(getSecretFindings(db, COMMIT_B).findings).toEqual([]);

      // A commit never analysed at all.
      expect(getSecretFindings(db, 'f'.repeat(40)).findings).toEqual([]);
    });
  });

  describe('getFileSecretLines', () => {
    it('returns the finding lines (line, rule, severity, masked preview) for a path', () => {
      seedScanned();
      const res = getFileSecretLines(db, COMMIT_A, 'config/app.env');
      expect(res.path).toBe('config/app.env');
      expect(res.lines.map((l) => [l.line, l.ruleId])).toEqual([
        [2, 'aws-access-key-id'],
        [3, 'aws-secret-access-key'],
        [5, 'github-token'],
      ]);
      for (const l of res.lines) {
        expect(l).toEqual({
          line: expect.any(Number),
          ruleId: expect.any(String),
          ruleLabel: SECRET_RULES.find((r) => r.id === l.ruleId).title,
          severity: 'provider',
          tone: 'critical',
          maskedPreview: expect.stringMatching(/\*/),
        });
      }
    });

    it('returns no lines, not an error, for a clean file, an unknown path or when the scan was off', () => {
      seedScanned();
      expect(getFileSecretLines(db, COMMIT_A, 'src/clean.js')).toEqual({ path: 'src/clean.js', lines: [] });
      expect(getFileSecretLines(db, COMMIT_A, 'nope.txt')).toEqual({ path: 'nope.txt', lines: [] });
      scan(COMMIT_A, { secretScan: false });
      expect(getFileSecretLines(db, COMMIT_A, 'config/app.env').lines).toEqual([]);
    });
  });

  it('NFR-015: no payload contains a full secret value from the fixture', () => {
    seedScanned();
    const payloads = [getSecretFindings(db, COMMIT_A), ...FILES.map((f) => getFileSecretLines(db, COMMIT_A, f.path))];
    // The scan really found things, so the check is not vacuous.
    expect(payloads[0].findings.length).toBeGreaterThan(0);
    const json = JSON.stringify(payloads);
    expect(FAKE_SECRETS.length).toBeGreaterThan(10);
    for (const secret of FAKE_SECRETS) expect(json.includes(secret), `leaked ${secret.slice(0, 4)}…`).toBe(false);
  });
});

function res2counts(findings) {
  return {
    critical: findings.filter((f) => f.tone === 'critical').length,
    warning: findings.filter((f) => f.tone === 'warning').length,
  };
}
