// Score and size consistency help (SCORE-008, epic 50 closeout): the
// glossary, the assumptions register and the Ask screen context describe
// what epic 50 changed — file complexity over non-nested functions
// (FR-243), churn concentration as information only (FR-245), lines of
// code over source and test files (FR-247) and the hotspot ranking of
// source files with a score above zero, with an "Include test files"
// toggle (FR-248).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildScreenContext } from '../../../../src/main/help/screenContext.js';
import { helpDescriptor } from '../../../../src/renderer/lib/helpChatModel.js';
import { makeTempDb, seedCommit, seedHistory, seedSymbol, seedBlame, seedMetrics, seedReport, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const metric = (id) => JSON.parse(read('src/shared/help/metrics.json')).find((m) => m.id === id);
const assumption = (file, id) => JSON.parse(read(file)).entries.find((a) => a.id === id);
const REGISTERS = ['src/shared/help/assumptions.manual.json', 'src/shared/help/assumptions.json'];

describe('score and size consistency help (SCORE-008)', () => {
  it('"Lines of code" counts source and test files only and names the split', () => {
    const m = metric('lines_of_code');
    expect(m.long).toMatch(/source and test files/);
    expect(m.long).toMatch(/lockfiles/);
    expect(m.long).toMatch(/source and test figures/);
    expect(m.long).toMatch(/language list/i);
    expect(m.computedFrom).toContain('src/shared/files/codeSize.js');
  });

  it('a file\'s complexity sums its non-nested functions; Max CC still sees nested ones', () => {
    const c = metric('complexity');
    expect(c.short).toMatch(/not nested/);
    expect(c.long).toMatch(/already includes the decisions/);
    expect(c.formula).toMatch(/not nested/);
    expect(metric('complexity_max').long).toMatch(/nested functions included/);
  });

  it('the hotspot score ranks source files above zero and names the Include test files toggle', () => {
    const h = metric('churn_x_complexity');
    expect(h.long).toMatch(/source files/);
    expect(h.long).toMatch(/score of 0 is not ranked/);
    expect(h.long).toContain('Include test files');
    expect(h.long).not.toMatch(/Files without known churn rank last/);
  });

  it('the assumptions register states the code-size and hotspot-scope rules, in the manual and generated files', () => {
    for (const file of REGISTERS) {
      const loc = assumption(file, 'health.lines-of-code');
      expect(loc, file).toBeDefined();
      expect(loc.statement).toMatch(/source and test files/);
      expect(loc.source).toBe('src/shared/files/codeSize.js#codeSizeOf');
      const hot = assumption(file, 'risks.hotspots.scope');
      expect(hot, file).toBeDefined();
      expect(hot.area).toBe('key risks');
      expect(hot.statement).toMatch(/score above 0/);
      expect(hot.effect).toContain('Include test files');
      expect(hot.source).toBe('src/worker/report/providers.js#HOTSPOT_PROVIDER');
      const fileTotal = assumption(file, 'health.complexity.file-total');
      expect(fileTotal, file).toBeDefined();
      expect(fileTotal.statement).toMatch(/not nested/);
    }
  });

  it('the Hotspots screen help describes the source-only scope and the Include test files toggle', () => {
    // overview.md is left as it is: the Overview help prompt has almost no
    // room under the 2,048-token budget (tests/unit/main/ai/helpBudget.test.js);
    // its glossary entries (Lines of code, Churn concentration, Churn ×
    // Complexity) carry the epic 50 wording instead.
    const hotspots = read('src/shared/help/screens/hotspots.md');
    expect(hotspots).toContain('**Include test files.**');
    expect(hotspots).not.toMatch(/treemap of every analysed file/);
  });

  it('the Hotspots help descriptor sends the Include test files toggle', () => {
    expect(helpDescriptor('hotspots', { hsTests: true }).filters.includeTests).toBe(true);
    expect(helpDescriptor('hotspots', {}).filters.includeTests).toBeUndefined();
  });

  describe('screen context', () => {
    let t;
    const T = 1_700_000_000;
    const H1 = '1'.repeat(40);
    const FILES = [
      { path: 'src/app.js', lines: 10 },
      { path: 'src/app.test.js', lines: 6 },
      { path: 'package-lock.json', lines: 40 },
    ];
    const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
    const build = (descriptor) => buildScreenContext(t.db, descriptor, { commitSha: COMMIT_A });

    beforeAll(async () => {
      t = makeTempDb();
      const db = t.db;
      const { runId } = seedCommit(db, {
        commitSha: COMMIT_A,
        committedAt: T,
        analysedAt: T + 100,
        files: FILES,
        stages: { extract_history: { status: 'done' }, load_reporting: { status: 'done' } },
      });
      seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'run', fn: { decisionPoints: 3 } });
      seedSymbol(db, { blobSha: blob('src/app.test.js'), kind: 'function', name: 'check', fn: { decisionPoints: 2 } });
      seedHistory(db, [
        {
          sha: H1,
          committedAt: T - 1000,
          author: 'Ann',
          subject: 'add',
          files: FILES.map((f) => ({ path: f.path, changeType: 'A', added: f.lines })),
        },
        { sha: COMMIT_A, parents: [H1], committedAt: T, author: 'Ann', subject: 'edit', files: [{ path: 'src/app.js', added: 1 }, { path: 'src/app.test.js', added: 1 }] },
      ]);
      seedBlame(db, COMMIT_A, 'src/app.js', [{ start: 1, count: 10, sha: H1 }]);
      seedBlame(db, COMMIT_A, 'src/app.test.js', [{ start: 1, count: 6, sha: H1 }]);
      await seedMetrics(db, COMMIT_A, { runId });
      await seedReport(db, COMMIT_A);
    });
    afterAll(() => t.cleanup());

    it('Overview: churn concentration is information only, not a scored sub-score', () => {
      const c = build({ screen: 'overview' });
      const list = c.text.split('## Sub-scores')[1].split('\n## ')[0];
      expect(list).not.toMatch(/^- Churn concentration:/m);
      expect(list).toMatch(/Information only \(not part of the health score\): Churn concentration \d+\/100/);
    });

    it('Overview: lines of code gives the source and test split', () => {
      const c = build({ screen: 'overview' });
      expect(c.text).toMatch(/lines of code \d+ \(source \d+, test \d+\)/);
    });

    it('Overview: the top hotspots are ranked source files', () => {
      const c = build({ screen: 'overview' });
      expect(c.text).toMatch(/\d+ ranked source files \(score above 0\)/);
    });

    it('Hotspots: source files by default, test files too with includeTests', () => {
      const off = build({ screen: 'hotspots' });
      expect(off.facts.includeTests).toBe(false);
      expect(off.text).toMatch(/source files ranked/);
      expect(off.text).not.toContain('src/app.test.js');
      const on = build({ screen: 'hotspots', filters: { includeTests: true } });
      expect(on.facts.includeTests).toBe(true);
      expect(on.text).toMatch(/source and test files ranked/);
      expect(on.text).toContain('src/app.test.js');
    });
  });
});
