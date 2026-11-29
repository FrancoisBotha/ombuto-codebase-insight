// Quality signal false positives help (QFP-010, epic 51 closeout): the
// glossary, the assumptions register, the screen help and the Ask screen
// context describe what epic 51 changed — no export-level dead code in
// convention-loaded files (FR-249), dead code grouped by file in the list
// (FR-250), the inferred state machine precision rule (FR-253), known public
// client keys (FR-254) and secret dismissal (FR-255).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScreenContext } from '../../../../src/main/help/screenContext.js';
import { getSecretFindings } from '../../../../src/main/queries/secretQueries.js';
import { dismissSecretFinding } from '../../../../src/main/queries/secretDismissals.js';
import { runDepsSecrets } from '../../../../src/worker/stages/depsSecrets.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../main/queries/seedInsightDb.js';
import { AWS_ACCESS_KEY, GENERIC_API_KEY } from '../../../fixtures/secrets/secretCases.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const metric = (id) => JSON.parse(read('src/shared/help/metrics.json')).find((m) => m.id === id);
const assumption = (file, id) => JSON.parse(read(file)).entries.find((a) => a.id === id);
const REGISTERS = ['src/shared/help/assumptions.manual.json', 'src/shared/help/assumptions.json'];

describe('quality false positives help (QFP-010)', () => {
  it('"Dead code" says convention-loaded files have no export-level findings and that a file\'s findings group in the list', () => {
    const m = metric('dead_code');
    expect(m.long).toContain('__mocks__');
    expect(m.long).toMatch(/no unreferenced-export or used-only-by-tests findings/);
    expect(m.long).toMatch(/5 or more findings with the same file and reason/);
    expect(m.long).toMatch(/one expandable row/);
  });

  it('the Secrets sub-score and the Secrets glossary entry leave dismissed findings out', () => {
    const sub = metric('subscore_secrets');
    expect(sub.long).toMatch(/[Dd]ismissed findings are not counted/);
    expect(sub.long).toMatch(/public by design/);
    const s = metric('secret_findings');
    expect(s.long).toMatch(/Not a problem/);
    expect(s.long).toMatch(/Intended/);
    expect(s.long).toMatch(/Dismissed filter/);
  });

  it('the assumptions register states the convention-loaded and dismissal rules, in the manual and generated files', () => {
    for (const file of REGISTERS) {
      const dead = assumption(file, 'quality.dead_code');
      expect(dead, file).toBeDefined();
      expect(dead.effect).toContain('__mocks__');
      expect(dead.effect).toMatch(/no export-level findings/);
      const sec = assumption(file, 'health.secrets');
      expect(sec, file).toBeDefined();
      expect(sec.statement).toMatch(/dismissed/i);
      expect(sec.effect).toMatch(/public by design/);
      expect(sec.effect).toMatch(/[Dd]ismissed findings/);
    }
  });

  it('the screen help names the group row, the state machine rule and secret dismissal', () => {
    expect(read('src/shared/help/screens/quality.md')).toMatch(/5 or more findings of one reason in one file/);
    const diagrams = read('src/shared/help/screens/diagrams.md');
    expect(diagrams).toMatch(/at least three states/);
    expect(diagrams).toMatch(/single-character/);
    const deps = read('src/shared/help/screens/deps.md');
    expect(deps).toContain('**Dismiss**');
    expect(deps).toContain('**Restore**');
    expect(deps).toContain('**Dismissed**');
  });

  describe('screen context: Secrets tab', () => {
    let t;
    const FILES = [
      { path: 'config/app.env', content: `# config\nAWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY}\n`, language: null },
      { path: 'src/settings.py', content: `api_key = ${GENERIC_API_KEY}\n` },
    ];

    beforeAll(() => {
      t = makeTempDb();
      const db = t.db;
      seedCommit(db, { commitSha: COMMIT_A, files: FILES, analysedAt: 1_700_000_100 });
      db.transaction(() => runDepsSecrets({ db, commitSha: COMMIT_A, isExcluded: () => false, progress: () => {}, onlineLookups: false }))();
      const aws = getSecretFindings(db, COMMIT_A).findings.find((f) => f.ruleId === 'aws-access-key-id');
      dismissSecretFinding(db, { commitSha: COMMIT_A, fingerprint: aws.fingerprint, reason: 'not_a_problem' });
    });
    afterAll(() => t.cleanup());

    it('counts active findings and states the dismissed ones apart', () => {
      const c = buildScreenContext(t.db, { screen: 'deps', tab: 'secrets' }, { commitSha: COMMIT_A });
      expect(c.facts.active).toBe(1);
      expect(c.facts.dismissed).toBe(1);
      expect(c.text).toMatch(/1 active possible secrets \(0 critical, 1 warning\); 1 dismissed/);
      expect(c.text).toMatch(/config\/app\.env:2 .*dismissed: Not a problem/);
      expect(c.text).not.toContain(AWS_ACCESS_KEY);
    });
  });
});

describe('epic 51 closeout (QFP-010)', () => {
  const epic = read('docs/Epics/epic_51_QUALITY_SIGNAL_FALSE_POSITIVES.md');

  it('the Status line is DONE with the closeout ticket and date', () => {
    expect(epic).toMatch(/^Status: DONE \(closeout QFP-010, \d{4}-\d{2}-\d{2}/m);
  });

  it('has a Closeout section with the method and the before and after figures', () => {
    const closeout = epic.split(/^## \d+\. Closeout/m)[1];
    expect(closeout).toBeDefined();
    expect(closeout).toMatch(/### [\d.]+ Method/);
    expect(closeout).toMatch(/Before/);
    expect(closeout).toMatch(/After/);
    expect(closeout).toContain('scripts/deadcode-baseline.mjs');
  });
});
