// HELP-007 (epic 21 NFR-042): screen context builders. For each screen with
// repo data main builds a short, bounded summary of what the screen shows,
// from the same query modules the screen uses, for the help chatbot. Tested
// per builder against a fixture insight.db seeded through the real Transform
// and Load reporting stages, including the 2,000-token cap and whole-row
// truncation.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  buildScreenContext,
  emptyScreenContext,
  normaliseDescriptor,
  SCREEN_CONTEXT_MAX_TOKENS,
  CONTEXT_SCREENS,
} from '../../../../src/main/help/screenContext.js';
import { estimateTokens } from '../../../../src/main/ai/retrieval.js';
import { SCREEN_IDS } from '../../../../src/shared/help/glossary.js';
import { getReportOverview } from '../../../../src/main/queries/reportQueries.js';
import {
  makeTempDb,
  seedCommit,
  seedHistory,
  seedSymbol,
  seedBlame,
  seedMetrics,
  seedReport,
  fakeBlobSha,
  COMMIT_A,
} from '../queries/seedInsightDb.js';

const DAY = 86_400;
const T = 1_700_000_000;
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);
const H3 = '3'.repeat(40);

const FILES = [
  { path: 'src/app.js', lines: 10 },
  { path: 'src/b.js', lines: 5 },
  { path: 'src/c.js', lines: 3 },
  { path: 'README.md', lines: 4 },
];
const blob = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);

async function seedRepo(db) {
  const { runId } = seedCommit(db, {
    commitSha: COMMIT_A,
    committedAt: T,
    analysedAt: T + 100,
    files: FILES,
    stages: { extract_history: { status: 'done' }, load_reporting: { status: 'done' }, deps_secrets: { status: 'done' } },
  });
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'easy', fn: { decisionPoints: 0 } });
  seedSymbol(db, { blobSha: blob('src/app.js'), kind: 'function', name: 'hard', startLine: 3, fn: { decisionPoints: 25 } });
  seedSymbol(db, { blobSha: blob('src/b.js'), kind: 'function', name: 'tiny', fn: { decisionPoints: 1 } });
  seedHistory(db, [
    {
      sha: H1,
      committedAt: T - 200 * DAY,
      author: 'Ann',
      subject: 'add',
      files: [
        { path: 'src/app.js', changeType: 'A', added: 10 },
        { path: 'src/b.js', changeType: 'A', added: 5 },
        { path: 'src/c.js', changeType: 'A', added: 3 },
        { path: 'README.md', changeType: 'A', added: 4 },
      ],
    },
    { sha: H2, parents: [H1], committedAt: T - 100 * DAY, author: 'Cy', subject: 'docs', files: [{ path: 'README.md', added: 1 }] },
    { sha: H3, parents: [H2], committedAt: T - 30 * DAY, author: 'Bob', subject: 'edit', files: [{ path: 'src/app.js', added: 4 }] },
    { sha: COMMIT_A, parents: [H3], committedAt: T, author: 'Ann', subject: 'edit app', files: [{ path: 'src/app.js', added: 1 }] },
  ]);
  seedBlame(db, COMMIT_A, 'src/app.js', [
    { start: 1, count: 6, sha: H1 },
    { start: 7, count: 4, sha: H3 },
  ]);
  seedBlame(db, COMMIT_A, 'src/b.js', [{ start: 1, count: 5, sha: H1 }]);
  seedBlame(db, COMMIT_A, 'README.md', [{ start: 1, count: 4, sha: H2 }]);
  await seedMetrics(db, COMMIT_A, { runId });
  await seedReport(db, COMMIT_A);
  db.prepare(
    `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status,
       latest_version, is_outdated, major_behind, is_deprecated, license, license_flag, advisory_count, max_severity)
     VALUES (?, 'package-lock.json', 'npm', ?, ?, 1, 0, 'checked', 'checked', ?, ?, 0, 0, 'MIT', 'ok', ?, ?)`,
  ).run(COMMIT_A, 'lodash', '4.17.15', '4.17.21', 1, 0, null);
  // DEPCK-004: advisory-checked, but the registry did not answer for it.
  db.prepare(
    `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status, advisory_count)
     VALUES (?, 'package-lock.json', 'npm', 'typescript', '4.9.5', 1, 0, 'checked', 'not_checked', 0)`,
  ).run(COMMIT_A);
}

/** Every line that is a data row ("- …"). */
const rowLines = (text) => text.split('\n').filter((l) => l.startsWith('- '));

describe('screenContext (HELP-007)', () => {
  let t;
  let db;

  beforeAll(async () => {
    t = makeTempDb();
    db = t.db;
    await seedRepo(db);
  });
  afterAll(() => t.cleanup());

  const build = (descriptor, options) => buildScreenContext(db, descriptor, { commitSha: COMMIT_A, ...options });

  describe('contract', () => {
    it('returns { screen, text, facts, truncated } for every screen id', () => {
      for (const screen of SCREEN_IDS) {
        const c = build({ screen });
        expect(Object.keys(c).sort()).toEqual(['facts', 'screen', 'text', 'truncated']);
        expect(c.screen).toBe(screen);
        expect(typeof c.text).toBe('string');
        expect(c.facts).toBeTypeOf('object');
        expect(typeof c.truncated).toBe('boolean');
        expect(estimateTokens(c.text)).toBeLessThanOrEqual(SCREEN_CONTEXT_MAX_TOKENS);
      }
    });

    it('caps summaries at 2,000 estimated tokens', () => {
      expect(SCREEN_CONTEXT_MAX_TOKENS).toBe(2000);
    });

    it('has a builder for every screen with repo data and for Settings (LOCLLM-003), and none for Welcome', () => {
      for (const s of ['overview', 'inventory', 'architecture', 'complexity', 'quality', 'deps', 'hotspots', 'history', 'file', 'report', 'indexing', 'settings']) {
        expect(CONTEXT_SCREENS, s).toContain(s);
      }
      expect(CONTEXT_SCREENS).not.toContain('welcome');
    });

    it('Welcome returns an empty context', () => {
      expect(build({ screen: 'welcome' })).toEqual({ screen: 'welcome', text: '', facts: {}, truncated: false });
      expect(emptyScreenContext('welcome')).toEqual({ screen: 'welcome', text: '', facts: {}, truncated: false });
    });

    it('an unknown screen, a bad descriptor or no database returns an empty context', () => {
      expect(build({ screen: 'nope' })).toEqual(emptyScreenContext('nope'));
      expect(buildScreenContext(db, null)).toEqual(emptyScreenContext(null));
      expect(buildScreenContext(null, { screen: 'overview' })).toEqual(emptyScreenContext('overview'));
    });

    it('normalises the descriptor to plain { screen, selection, tab, filters }', () => {
      expect(normaliseDescriptor({ screen: 'hotspots', selection: 'src/app.js', tab: 7, filters: { metric: 'churn', bad: { x: 1 }, fn: () => 1 } })).toEqual({
        screen: 'hotspots',
        selection: 'src/app.js',
        tab: null,
        filters: { metric: 'churn' },
      });
      expect(normaliseDescriptor({ screen: 'file', selection: { path: 'src/b.js' } }).selection).toBe('src/b.js');
      expect(normaliseDescriptor('overview')).toBeNull();
    });

    it('falls back to the latest analysed snapshot when no commit is given', () => {
      const c = buildScreenContext(db, { screen: 'overview' });
      expect(c.facts.commitSha).toBe(COMMIT_A);
    });
  });

  describe('overview', () => {
    it('gives the health score, sub-scores, top risks and top hotspots', () => {
      const o = getReportOverview(db, COMMIT_A);
      const c = build({ screen: 'overview' });
      expect(c.facts.healthScore).toBe(o.healthScore);
      expect(c.text).toContain(`Health score: ${o.healthScore}`);
      for (const s of o.subscores.filter((x) => x.status === 'analysed')) expect(c.text).toContain(s.label);
      expect(c.text).toMatch(/Key risks/);
      expect(c.text).toMatch(/Top hotspots/);
      expect(c.text).toContain('src/app.js');
      expect(c.truncated).toBe(false);
    });

    it('HELP-014: sends only scored sub-scores; unscored ones are not in the screen data', () => {
      const o = getReportOverview(db, COMMIT_A);
      // SCORE-008: a weight-0 (information only) sub-score is not in the scored list.
      const scored = o.subscores.filter((s) => s.status === 'analysed' && !s.informationOnly);
      const unscored = o.subscores.filter((s) => s.status !== 'analysed');
      expect(scored.length).toBeGreaterThan(0);
      expect(unscored.length).toBeGreaterThan(0);
      const c = build({ screen: 'overview' });
      const list = c.text.split('## Sub-scores')[1].split('\n## ')[0];
      for (const s of scored) expect(list).toMatch(new RegExp(`^- ${s.label.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}: \\d+/100$`, 'm'));
      expect(list).toContain('Each is out of 100; lower is worse.');
      for (const s of unscored) expect(c.text).not.toContain(`${s.label}:`);
      expect(c.text).not.toMatch(/not analysed/i);
    });

    it('AUTHID-012: says contributors are human identities and gives the automation count and machine-authored share', () => {
      const s = getReportOverview(db, COMMIT_A).summary;
      const c = build({ screen: 'overview' });
      expect(c.text).toContain('Contributors are human identities');
      expect(c.text).toContain(`Automation: ${s.automation} bot or agent identities`);
      expect(c.text).toMatch(/Machine-authored: (\d+%|n\/a) of blamed source lines \(reported, not scored\)/);
    });

    it('Share report summarises the same report data', () => {
      const c = build({ screen: 'report' });
      expect(c.screen).toBe('report');
      expect(c.facts.healthScore).toBe(getReportOverview(db, COMMIT_A).healthScore);
    });
  });

  describe('hotspots', () => {
    it('lists the top files with churn, complexity, bus factor and owner', () => {
      const c = build({ screen: 'hotspots' });
      const rows = rowLines(c.text);
      expect(rows.length).toBeGreaterThan(0);
      expect(rows.length).toBeLessThanOrEqual(10);
      expect(rows[0]).toContain('src/app.js');
      expect(rows[0]).toMatch(/churn 3/);
      expect(rows[0]).toMatch(/complexity 27/);
      expect(rows[0]).toMatch(/bus factor 1/);
      expect(rows[0]).toMatch(/owner Ann/);
      expect(c.facts.metric).toBe('churn_x_complexity');
    });

    it('follows the metric filter and describes the selected file', () => {
      const c = build({ screen: 'hotspots', selection: 'src/b.js', filters: { metric: 'complexity' } });
      expect(c.facts.metric).toBe('complexity');
      expect(c.text).toMatch(/Selected file: src\/b\.js/);
    });
  });

  describe('complexity', () => {
    it('gives the stats and the worst functions, most complex first', () => {
      const c = build({ screen: 'complexity' });
      expect(c.facts.functions).toBe(3);
      const rows = rowLines(c.text);
      expect(rows[0]).toContain('hard');
      expect(rows[0]).toMatch(/CC 26/);
      expect(rows[0]).toContain('src/app.js');
    });
  });

  describe('file', () => {
    it("gives the selected file's metrics and its functions", () => {
      const c = build({ screen: 'file', selection: 'src/app.js' });
      expect(c.facts.path).toBe('src/app.js');
      expect(c.facts.functionCount).toBe(2);
      expect(c.text).toMatch(/File: src\/app\.js/);
      expect(c.text).toContain('hard');
      expect(c.text).toMatch(/churn 3/);
    });

    it('SCORE-001: "N functions" counts every function symbol, nested ones included, like the File screen tile', async () => {
      const n = makeTempDb();
      try {
        const { runId } = seedCommit(n.db, { commitSha: COMMIT_A, committedAt: T, files: [{ path: 'src/outer.js', lines: 20 }] });
        const blobSha = fakeBlobSha(`${COMMIT_A}:src/outer.js`);
        const outer = seedSymbol(n.db, { blobSha, kind: 'function', name: 'outer', startLine: 1, endLine: 20, fn: { decisionPoints: 9 } });
        seedSymbol(n.db, { blobSha, kind: 'function', name: 'innerA', parentId: outer, startLine: 2, endLine: 8, fn: { decisionPoints: 2 } });
        seedSymbol(n.db, { blobSha, kind: 'function', name: 'innerB', parentId: outer, startLine: 9, endLine: 15, fn: { decisionPoints: 1 } });
        await seedMetrics(n.db, COMMIT_A, { runId });
        const fileRow = n.db.prepare('SELECT function_count FROM metric_file WHERE commit_sha = ? AND path = ?').get(COMMIT_A, 'src/outer.js');
        expect(fileRow.function_count).toBe(1); // non-nested only (SCORE-001 rule)
        const c = buildScreenContext(n.db, { screen: 'file', selection: 'src/outer.js' }, { commitSha: COMMIT_A });
        expect(c.facts.functionCount).toBe(3);
        expect(c.text).toMatch(/\b3 functions\b/);
        expect(c.text).not.toMatch(/\b1 functions\b/);
      } finally {
        n.cleanup();
      }
    });

    it('without a selection or for an unknown file returns an empty context', () => {
      expect(build({ screen: 'file' })).toEqual(emptyScreenContext('file'));
      expect(build({ screen: 'file', selection: 'nope.js' })).toEqual(emptyScreenContext('file'));
    });
  });

  describe('other screens', () => {
    it('inventory gives totals, languages and the largest files', () => {
      const c = build({ screen: 'inventory' });
      expect(c.facts.files).toBe(4);
      expect(c.text).toMatch(/Largest files/);
      expect(c.text).toContain('src/app.js');
    });

    it('architecture gives the module counts and modules', () => {
      const c = build({ screen: 'architecture' });
      expect(c.facts.modules).toBeGreaterThan(0);
      expect(c.text).toMatch(/Modules/);
    });

    it('XLAP-027: overview and quality name Anti-patterns as the score part; smells are not scored', () => {
      const o = build({ screen: 'overview' });
      expect(o.text).toMatch(/Quality parts \(out of 100\): .*Dead code \d/);
      expect(o.text).not.toMatch(/Quality parts[^\n]*Smells \d/);
      expect(o.text).toContain('Smells are not scored.');
      const q = build({ screen: 'quality', tab: 'types' });
      expect(q.text).toMatch(/Smells \(Type Safety, not scored\): \d+/);
      expect(q.text).toMatch(/Quality score parts \(out of 100\): .*Tests \d/);
      expect(q.text).not.toMatch(/not analysed/i);
    });

    it('quality gives the stat strip and the current tab', () => {
      const c = build({ screen: 'quality', tab: 'tests' });
      expect(c.facts.tab).toBe('tests');
      expect(c.text).toMatch(/Duplication/);
      expect(c.text).toMatch(/Source files without a mapped test/);
    });

    it('quality Duplication tab carries the detector and query definitions the screen shows (DUPACC-007)', () => {
      const c = build({ screen: 'quality', tab: 'dup' });
      expect(c.text).toMatch(/Duplication tab/);
      for (const k of ['exact', 'structural', 'changed_literal', 'unavailable']) expect(c.text).toContain(`${k} = `);
      expect(c.text).toMatch(/Minimum 50 shared tokens/);
      expect(c.text).toMatch(/Comments and insignificant whitespace are ignored/);
      expect(c.text).toMatch(/Duplicated lines % = /);
      expect(c.text).toMatch(/tests included/i);
      expect(c.text).toMatch(/No token-overlap percentage/);
      expect(c.text).toMatch(/line spans are display information/i);
      expect(c.text).not.toMatch(/\bNear\b|similarity:/);
    });

    it('quality never mentions undocumented exports, in the strip or on the TODOs tab (DUPACC-008)', () => {
      for (const tab of ['dup', 'docs']) {
        const c = build({ screen: 'quality', tab });
        expect(c.text).not.toMatch(/undocumented/i);
      }
      const docs = build({ screen: 'quality', tab: 'docs' });
      expect(docs.text).toMatch(/TODOs tab/);
      expect(docs.text).toMatch(/TODOs: \d+ TODO-style comments/);
    });

    it('quality describes the confident-only dead-code count and the reasons (DEADC-013)', () => {
      const c = build({ screen: 'quality', tab: 'dead' });
      expect(c.text).toMatch(/Dead code: \d+ confident findings/);
      expect(c.text).toMatch(/not counted: \d+ possible dynamic use, \d+ used only by tests/);
      expect(c.text).toMatch(/Dead Code tab/);
      expect(c.text).toMatch(/unreferenced_export.*unimported_file.*unused_private.*test_only_use/s);
      expect(c.text).toMatch(/tests, fixtures, generated files, \.d\.ts files and package entries are not analysed/);
    });

    it('deps gives the counts and the package rows', () => {
      const c = build({ screen: 'deps' });
      expect(c.facts.total).toBe(2);
      expect(rowLines(c.text)[0]).toContain('lodash 4.17.15');
    });

    it('deps gives both check counts, and a registry-unchecked row says so in place of its latest version (DEPCK-004)', () => {
      const c = build({ screen: 'deps' });
      expect(c.facts).toMatchObject({ notChecked: 0, registryNotChecked: 1, registryNotCheckedDirect: 1 });
      expect(c.text).toContain('0 not checked for advisories, 1 not checked against the registry');
      const ts = rowLines(c.text).find((l) => l.includes('typescript 4.9.5'));
      expect(ts).toContain('latest registry not checked');
      expect(rowLines(c.text).find((l) => l.includes('lodash'))).toContain('latest 4.17.21');
    });

    it('history gives the commit stats and recent commits', () => {
      const c = build({ screen: 'history' });
      expect(c.facts.historyAvailable).toBe(true);
      expect(c.text).toContain('edit app');
    });

    it('indexing gives the latest run and its stages', () => {
      const c = build({ screen: 'indexing' });
      expect(c.facts.status).toBe('done');
      expect(c.text).toMatch(/transform/);
    });
  });

  describe('token cap and truncation', () => {
    it('cuts at whole rows under a small budget and says how many were left out', () => {
      const full = build({ screen: 'hotspots' });
      const c = build({ screen: 'hotspots' }, { maxTokens: estimateTokens(full.text) - 10 });
      expect(c.truncated).toBe(true);
      expect(estimateTokens(c.text)).toBeLessThanOrEqual(estimateTokens(full.text) - 10);
      const fullRows = rowLines(full.text);
      const rows = rowLines(c.text);
      expect(rows.length).toBeLessThan(fullRows.length);
      // Every row kept is a complete row of the full summary, in order.
      expect(rows).toEqual(fullRows.slice(0, rows.length));
      expect(c.text).toMatch(/more rows? not shown/);
    });

    it('never exceeds 2,000 estimated tokens on a large repo, cutting at whole rows', async () => {
      const big = makeTempDb();
      try {
        const files = Array.from({ length: 80 }, (_, i) => ({
          path: `src/${'very-long-directory-name/'.repeat(4)}module_${String(i).padStart(3, '0')}_with_a_long_file_name.js`,
          lines: 40,
        }));
        const { runId } = seedCommit(big.db, { commitSha: COMMIT_A, files, stages: { transform: { status: 'done' } } });
        files.forEach((f, i) => {
          seedSymbol(big.db, {
            blobSha: fakeBlobSha(`${COMMIT_A}:${f.path}`),
            kind: 'function',
            name: `aRatherLongFunctionNameNumber${i}ThatKeepsGoing`,
            fn: { decisionPoints: 30 + i, lines: 20 },
          });
        });
        await seedMetrics(big.db, COMMIT_A, { runId });
        const fullRows = big.db.prepare('SELECT COUNT(*) AS n FROM metric_function').get().n;
        expect(fullRows).toBe(80);
        const c = buildScreenContext(big.db, { screen: 'complexity' }, { commitSha: COMMIT_A });
        expect(c.truncated).toBe(true);
        expect(estimateTokens(c.text)).toBeLessThanOrEqual(SCREEN_CONTEXT_MAX_TOKENS);
        for (const row of rowLines(c.text)) expect(row).toMatch(/^- .+ CC \d+.*\.js:\d+$/);
      } finally {
        big.cleanup();
      }
    });
  });
});
