// scripts/risk-baseline.mjs (KRISK-005, epic 45 closeout): the stored Key
// Risks (report_risk) of an insight.db for the latest analysed commit, opened
// read-only, and the epic 45 checks on them: no .cmap / README.md / test-path
// target, at most RISK_CATEGORY_CAP rows per category, and the risks the list
// must contain.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openInsightDb, insightDbPath, repoId } from '../../../src/shared/db/insightDb.js';
import { riskBaseline, checkKeyRisks, isNoiseTarget, formatRiskBaseline } from '../../../scripts/risk-baseline.mjs';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/risk-baseline.mjs');
const OLD = 'a'.repeat(40);
const NEW = 'b'.repeat(40);
const CANVAS = 'packages/ui/src/components/Designer/Canvas/index.tsx';

const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');

const row = (rank, category, severity, targetRef, title = `${category} ${targetRef}`, targetKind = 'file') => ({ rank, category, severity, title, targetKind, targetRef });

describe('risk-baseline', () => {
  let repoDir;
  let userDataPath;
  let dbFile;

  beforeAll(() => {
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-risk-repo-'));
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-risk-ud-'));
    const db = openInsightDb(repoDir, { userDataPath });
    const snap = db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, ?, ?)');
    snap.run(OLD, 'main', 1, 1);
    snap.run(NEW, 'main', 2, 2);
    const run = db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, ?, ?, ?)');
    run.run(OLD, 1, 2, 'done');
    run.run(NEW, 3, 4, 'done');
    const rs = db.prepare(
      'INSERT INTO report_snapshot (commit_sha, generated_at, health_score, weights_version, file_count, loc, commit_count, author_count, active_author_count, languages, test_file_count, source_file_count, untested_file_count) VALUES (?, 1, 80, ?, 1, 1, 1, 1, 1, ?, 0, 0, 0)',
    );
    rs.run(OLD, 'v', '{}');
    rs.run(NEW, 'v', '{}');
    const risk = db.prepare(
      'INSERT INTO report_risk (commit_sha, rank, category, severity, title, detail, target_kind, target_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    risk.run(NEW, 1, 'secret', 'critical', 'Committed AWS access key: packages/a/src/keys.ts:12', 'd', 'secret', '7');
    risk.run(NEW, 2, 'quality', 'critical', `Untested hotspot: ${CANVAS}`, 'd', 'file', CANVAS);
    risk.run(NEW, 3, 'dependency', 'high', 'Vulnerable dependency: joi', 'd', 'package', 'joi@17.0.0');
    risk.run(OLD, 1, 'ownership', 'critical', 'Single owner for a.cmap', 'd', 'file', 'packages/x/data/a.cmap');
    risk.run(OLD, 2, 'ownership', 'critical', 'Single owner for README.md', 'd', 'file', 'packages/pdf-lib/README.md');
    db.pragma('wal_checkpoint(TRUNCATE)');
    db.close();
    dbFile = insightDbPath(repoId(repoDir), { userDataPath });
  });
  afterAll(() => {
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  const open = async () => {
    const { default: Database } = await import('better-sqlite3');
    return new Database(dbFile, { readonly: true });
  };

  it('treats .cmap, README.md and test-path targets as noise, and nothing else', () => {
    expect(isNoiseTarget('packages/pdf-lib/src/core/embedders/data/UniJIS-UTF16-H.cmap')).toBe(true);
    expect(isNoiseTarget('packages/pdf-lib/README.md')).toBe(true);
    expect(isNoiseTarget('packages/jsx/src/__tests__/render.test.tsx')).toBe(true);
    expect(isNoiseTarget(CANVAS)).toBe(false);
    expect(isNoiseTarget('joi@17.0.0')).toBe(false);
    expect(isNoiseTarget('packages/a/src/x.ts:1-200')).toBe(false);
  });

  it('checks the file a risk points at: the path of a file, a security finding range or a secret title', () => {
    const owned = (ref, kind, title) => checkKeyRisks([row(1, 'x', 'high', ref, title, kind)], { untestedHotspot: CANVAS, requireSecret: false }).noiseTargets;
    expect(owned('packages/a/__tests__/a.test.ts:3-40', 'security_finding', 't')).toEqual(['packages/a/__tests__/a.test.ts']);
    expect(owned('9', 'secret', 'Committed GitHub token: packages/a/README.md:4')).toEqual(['packages/a/README.md']);
    expect(owned('packages/a', 'module', 't')).toEqual([]);
  });

  it('reads the ranked risks of the latest analysed commit', async () => {
    const db = await open();
    try {
      const r = riskBaseline(db);
      expect(r.commitSha).toBe(NEW);
      expect(r.risks.map((x) => x.rank)).toEqual([1, 2, 3]);
      expect(r.risks[1]).toMatchObject({ category: 'quality', severity: 'critical', targetKind: 'file', targetRef: CANVAS });
      expect(r.categoryCounts).toEqual({ secret: 1, quality: 1, dependency: 1 });
    } finally {
      db.close();
    }
  });

  it('reads an earlier commit on request', async () => {
    const db = await open();
    try {
      const r = riskBaseline(db, { commitSha: OLD });
      expect(r.risks.map((x) => x.targetRef)).toEqual(['packages/x/data/a.cmap', 'packages/pdf-lib/README.md']);
    } finally {
      db.close();
    }
  });

  it('passes a list that meets every epic 45 check', () => {
    const risks = [
      row(1, 'secret', 'critical', '7', 'Committed AWS access key: packages/a/src/keys.ts:12', 'secret'),
      row(2, 'quality', 'critical', CANVAS, `Untested hotspot: ${CANVAS}`),
      row(3, 'dependency', 'high', 'joi@17.0.0', 'Vulnerable dependency: joi', 'package'),
    ];
    const c = checkKeyRisks(risks, { untestedHotspot: CANVAS });
    expect(c.pass).toBe(true);
    expect(c.noiseTargets).toEqual([]);
    expect(c.overCap).toEqual([]);
    expect(c).toMatchObject({ hasDependency: true, hasSecret: true, hasUntestedHotspot: true });
  });

  it('fails a list with a noise target, a category above the cap, or a missing required risk', () => {
    const owned = [1, 2, 3, 4].map((i) => row(i, 'ownership', 'critical', `packages/a/src/f${i}.ts`));
    const c = checkKeyRisks([...owned, row(5, 'ownership', 'critical', 'packages/pdf-lib/README.md')], { untestedHotspot: CANVAS });
    expect(c.pass).toBe(false);
    expect(c.noiseTargets).toEqual(['packages/pdf-lib/README.md']);
    expect(c.overCap).toEqual([{ category: 'ownership', count: 5 }]);
    expect(c).toMatchObject({ hasDependency: false, hasSecret: false, hasUntestedHotspot: false });
  });

  it('does not require the secret risk when told the finding no longer exists', () => {
    const risks = [row(1, 'quality', 'critical', CANVAS, `Untested hotspot: ${CANVAS}`), row(2, 'dependency', 'high', 'joi@17.0.0', 'Vulnerable dependency: joi', 'package')];
    expect(checkKeyRisks(risks, { untestedHotspot: CANVAS, requireSecret: false }).pass).toBe(true);
    expect(checkKeyRisks(risks, { untestedHotspot: CANVAS }).pass).toBe(false);
  });

  it('formats a plain-text report with the ranked list and the checks', async () => {
    const db = await open();
    try {
      const text = formatRiskBaseline(riskBaseline(db, { untestedHotspot: CANVAS }));
      expect(text).toContain(`2. [critical] quality  Untested hotspot: ${CANVAS}`);
      expect(text).toContain('checks: pass');
    } finally {
      db.close();
    }
  });

  it('runs from the command line without changing the database', () => {
    const before = sha256(dbFile);
    const out = execFileSync(process.execPath, [SCRIPT, dbFile, '--json', '--untested-hotspot', CANVAS], { encoding: 'utf8' });
    const r = JSON.parse(out);
    expect(r.commitSha).toBe(NEW);
    expect(r.checks.pass).toBe(true);
    expect(sha256(dbFile)).toBe(before);
  });
});
