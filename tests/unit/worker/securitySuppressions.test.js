// SECF-008 (epic 29 FR-177): repo suppression rules applied in Transform.
// A finding whose rule id (and path glob, when the rule has one) matches a
// repo rule is kept with suppressed = 1 and suppression 'repo'; an inline
// `insight-ignore` comment wins the reason ('inline'). The rules reach the
// worker as START_RUN.securitySuppressions and are not a rebuild key, so
// changing them updates metric_security_finding on the next run without
// re-matching any blob (raw_security_match is left as it was).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { computeSecurityFindings } from '../../../src/worker/transform/securityFindings.js';

const rule = (id, over = {}) => ({
  id,
  language: 'javascript',
  title: id,
  cwe: ['CWE-78'],
  owasp: 'A03',
  severity: 'high',
  baseConfidence: 'low',
  matcher: { kind: 'call', callee: ['exec'], argument: { index: 0, predicate: ['nonliteral', 'interpolated', 'source'] } },
  ...over,
});

describe('computeSecurityFindings with repo suppression rules', () => {
  const rules = new Map([rule('js-child-process-exec'), rule('js-eval')].map((r) => [r.id, r]));
  const match = (over) => ({
    path: 'src/a.js',
    language: 'javascript',
    ruleId: 'js-child-process-exec',
    startLine: 3,
    endLine: 3,
    symbolId: null,
    argKind: 'nonliteral',
    sanitised: 0,
    suppressedInline: 0,
    ...over,
  });
  const run = (matches, suppressions) => computeSecurityFindings({ matches, rules, suppressions });
  const pick = (f) => ({ path: f.path, ruleId: f.ruleId, suppressed: f.suppressed, suppression: f.suppression });

  it('with no repo rules nothing is suppressed but inline ones', () => {
    const { findings, stats } = run([match(), match({ startLine: 9, suppressedInline: 1 })]);
    expect(findings.map(pick)).toEqual([
      { path: 'src/a.js', ruleId: 'js-child-process-exec', suppressed: 0, suppression: null },
      { path: 'src/a.js', ruleId: 'js-child-process-exec', suppressed: 1, suppression: 'inline' },
    ]);
    expect(stats).toMatchObject({ suppressed: 1, suppressedInline: 1, suppressedRepo: 0 });
  });

  it('a repo rule with no path suppresses every finding of that rule, with reason repo, and keeps them', () => {
    const { findings, stats } = run(
      [match(), match({ path: 'lib/b.js' }), match({ ruleId: 'js-eval' })],
      [{ ruleId: 'js-child-process-exec' }],
    );
    expect(findings.map(pick)).toEqual([
      { path: 'src/a.js', ruleId: 'js-child-process-exec', suppressed: 1, suppression: 'repo' },
      { path: 'lib/b.js', ruleId: 'js-child-process-exec', suppressed: 1, suppression: 'repo' },
      { path: 'src/a.js', ruleId: 'js-eval', suppressed: 0, suppression: null },
    ]);
    expect(stats).toMatchObject({ findings: 3, suppressed: 2, suppressedInline: 0, suppressedRepo: 2 });
  });

  it('a repo rule with a path glob only suppresses findings in matching files', () => {
    const { findings } = run(
      [match({ path: 'test/unit/a.test.js' }), match({ path: 'src/a.js' }), match({ path: 'src/test/a.js' })],
      [{ ruleId: 'js-child-process-exec', path: 'test/' }],
    );
    expect(findings.map((f) => [f.path, f.suppression])).toEqual([
      ['test/unit/a.test.js', 'repo'],
      ['src/a.js', null],
      ['src/test/a.js', null],
    ]);
  });

  it('inline wins the reason when a finding is suppressed both ways', () => {
    const { findings, stats } = run([match({ suppressedInline: 1 })], [{ ruleId: 'js-child-process-exec' }]);
    expect(findings.map(pick)).toEqual([{ path: 'src/a.js', ruleId: 'js-child-process-exec', suppressed: 1, suppression: 'inline' }]);
    expect(stats).toMatchObject({ suppressed: 1, suppressedInline: 1, suppressedRepo: 0 });
  });

  it('ignores invalid repo rules', () => {
    const { findings } = run([match()], [{ ruleId: '' }, null, 'js-child-process-exec']);
    expect(findings[0]).toMatchObject({ suppressed: 0, suppression: null });
  });
});

const lines = (...l) => `${l.join('\n')}\n`;

const FILES = {
  'src/shell.js': lines(
    "import { exec } from 'child_process';",
    'export function run(cmd) {',
    '  return exec(cmd);',
    '}',
    'export function quiet(cmd) {',
    '  // insight-ignore: js-child-process-exec',
    '  return exec(cmd);',
    '}',
  ),
  'test/helper.js': lines(
    "import { exec } from 'child_process';",
    'export function sh(cmd) {',
    '  return exec(cmd);',
    '}',
  ),
};

describe('repo suppression rules through the pipeline (SECF-008)', () => {
  const h = {};

  const analyse = (securitySuppressions) => {
    const out = runPipeline({
      db: h.db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars: h.grammars }) },
        { id: 'transform', label: 'Transform', run: (ctx) => transformCommit(ctx) },
      ],
      post: () => {},
      startRun: { repoPath: h.dir, repoId: repoId(h.dir), headSha: h.head, branch: 'main', securitySuppressions },
      retention: false,
    });
    expect(out.status, out.error).toBe('done');
    return h.db
      .prepare('SELECT path, start_line, rule_id, suppressed, suppression FROM metric_security_finding WHERE commit_sha = ? ORDER BY path, start_line')
      .all(h.head);
  };
  const matchRows = () => h.db.prepare('SELECT id, blob_sha, rule_id, start_line, suppressed_inline FROM raw_security_match ORDER BY id').all();

  beforeAll(async () => {
    h.grammars = await loadGrammars();
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-secf008-'));
    h.userData = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-secf008-ud-'));
    const git = simpleGit(h.dir);
    await git.init();
    await git.addConfig('user.email', 'fx@example.com');
    await git.addConfig('user.name', 'fx');
    for (const [p, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(h.dir, p)), { recursive: true });
      fs.writeFileSync(path.join(h.dir, p), text);
    }
    await git.add('.');
    await git.commit('fixture');
    h.head = (await git.revparse(['HEAD'])).trim();
    h.db = openInsightDb(h.dir, { userDataPath: h.userData });
  }, 60_000);

  afterAll(() => {
    h.db?.close();
    fs.rmSync(h.dir, { recursive: true, force: true });
    fs.rmSync(h.userData, { recursive: true, force: true });
  });

  it('marks matching findings suppressed = 1 with suppression repo, keeping inline ones inline', () => {
    const rows = analyse([{ ruleId: 'js-child-process-exec', path: 'test/' }]);
    expect(rows.map((r) => [r.path, r.start_line, r.suppressed, r.suppression])).toEqual([
      ['src/shell.js', 3, 0, null],
      ['src/shell.js', 7, 1, 'inline'],
      ['test/helper.js', 3, 1, 'repo'],
    ]);
    h.matchesBefore = matchRows();
    expect(h.matchesBefore.length).toBeGreaterThanOrEqual(3);
  });

  it('changing the rules updates the findings on the next run without re-matching blobs', () => {
    const rows = analyse([{ ruleId: 'js-child-process-exec' }]);
    expect(rows.map((r) => [r.path, r.start_line, r.suppressed, r.suppression])).toEqual([
      ['src/shell.js', 3, 1, 'repo'],
      ['src/shell.js', 7, 1, 'inline'],
      ['test/helper.js', 3, 1, 'repo'],
    ]);
    // raw_security_match rows are the same rows (same ids): no blob was re-matched.
    expect(matchRows()).toEqual(h.matchesBefore);

    const cleared = analyse([]);
    expect(cleared.map((r) => [r.path, r.start_line, r.suppressed, r.suppression])).toEqual([
      ['src/shell.js', 3, 0, null],
      ['src/shell.js', 7, 1, 'inline'],
      ['test/helper.js', 3, 0, null],
    ]);
    expect(matchRows()).toEqual(h.matchesBefore);
  });
});
