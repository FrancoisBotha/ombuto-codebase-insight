// AUTHID-008 (epic 46 FR-229): every reader that names an owner or an author
// returns the identity (metric_author), its kind and the machine-authored
// share. Seeded with a small history (one person under two records merged by
// email, an AI agent, a human commit with an agent Co-authored-by trailer) and
// blame; metrics and the report come from the real Transform and Load
// reporting stages. With an empty metric_author table every reader falls back
// to the raw author record with kind human.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getFileOwnership, getBlameStrip } from '../../../../src/main/queries/ownershipQueries.js';
import { getHotspots, getFileTimeline, getFileHistory } from '../../../../src/main/queries/historyQueries.js';
import { getCommitStats, getCommitList, getCommitDetail } from '../../../../src/main/queries/commitHistoryQueries.js';
import { getReportOverview, getTopHotspots } from '../../../../src/main/queries/reportQueries.js';
import { buildReportModel } from '../../../../src/main/report/reportModel.js';
import { METRICS_TOOLS } from '../../../../src/main/ai/tools/metricsTools.js';
import { makeTempDb, seedCommit, seedMetrics, seedReport, seedHistory, seedBlame, seedSymbol, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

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

const HISTORY = [
  {
    sha: H1, author: 'Ann', email: 'ann@example.com', committedAt: T - 200 * DAY, subject: 'Initial commit',
    files: FILES.map((f) => ({ path: f.path, changeType: 'A', added: f.lines })),
  },
  // Same person, another name, the same email in another case: merged by email.
  { sha: H2, parents: [H1], author: 'Ann Smith', email: 'ANN@example.com', committedAt: T - 100 * DAY, subject: 'Edit b', files: [{ path: 'src/b.js', added: 2 }] },
  {
    sha: H3, parents: [H2], author: 'Cursor Agent', email: 'cursoragent@cursor.com', committedAt: T - 30 * DAY, subject: 'Agent edit',
    files: [{ path: 'src/app.js', added: 3 }, { path: 'README.md', added: 4 }],
  },
  {
    sha: COMMIT_A, parents: [H3], author: 'Bob', email: 'bob@example.com', committedAt: T, subject: 'Assisted edit',
    body: 'Tidy up.\n\nCo-authored-by: Claude <noreply@anthropic.com>', files: [{ path: 'src/app.js', added: 3 }],
  },
];

function seedBlames(db) {
  // src/app.js: Ann 4 (H1), agent 3 (H3), Bob 3 assisted (HEAD).
  seedBlame(db, COMMIT_A, 'src/app.js', [
    { start: 1, count: 4, sha: H1 },
    { start: 5, count: 3, sha: H3 },
    { start: 8, count: 3, sha: COMMIT_A },
  ]);
  // src/b.js: Ann 3 (H1) + Ann Smith 2 (H2): one identity.
  seedBlame(db, COMMIT_A, 'src/b.js', [
    { start: 1, count: 3, sha: H1 },
    { start: 4, count: 2, sha: H2 },
  ]);
  // README.md: the agent only (no human owner).
  seedBlame(db, COMMIT_A, 'README.md', [{ start: 1, count: 4, sha: H3 }]);
}

async function seedAnalysed(db) {
  const { runId } = seedCommit(db, {
    commitSha: COMMIT_A,
    committedAt: T,
    analysedAt: T + 100,
    files: FILES,
    stages: { extract_history: { status: 'done' }, extract_blame: { status: 'done' } },
  });
  seedHistory(db, HISTORY);
  seedBlames(db);
  // A function each, so both source files have a non-zero hotspot score and are ranked (SCORE-006).
  for (const p of ['src/app.js', 'src/b.js']) {
    seedSymbol(db, { blobSha: fakeBlobSha(`${COMMIT_A}:${p}`), kind: 'function', name: 'f', fn: { decisionPoints: 1 } });
  }
  await seedMetrics(db, COMMIT_A, { runId });
  await seedReport(db, COMMIT_A);
}

const authorId = (db, name) => db.prepare('SELECT id FROM raw_author WHERE name = ?').pluck().get(name);
const displayName = (db, name) =>
  db.prepare('SELECT m.display_name FROM metric_author m JOIN raw_author a ON a.id = m.author_id WHERE a.name = ?').pluck().get(name);

describe('identity readers (AUTHID-008)', () => {
  let t;
  let db;
  beforeEach(async () => {
    t = makeTempDb();
    db = t.db;
    await seedAnalysed(db);
  });
  afterEach(() => t.cleanup());

  describe('getFileOwnership', () => {
    it('returns owners as identities with kind, members and the file machine / assisted / blamed lines', () => {
      const annId = authorId(db, 'Ann');
      const annName = displayName(db, 'Ann');
      const r = getFileOwnership(db, COMMIT_A, 'src/app.js');
      expect(r.owners).toEqual([
        { identityId: annId, name: annName, kind: 'human', linesOwned: 4, share: 4 / 7, commitCount: 1, members: [
          { name: 'Ann', email: 'ann@example.com' },
          { name: 'Ann Smith', email: 'ANN@example.com' },
        ] },
        // Tied at 3 lines: lowest identity id first (the agent's record is older than Bob's).
        {
          identityId: authorId(db, 'Cursor Agent'), name: 'Cursor Agent', kind: 'agent', linesOwned: 3, share: 0.3, commitCount: 1,
          members: [{ name: 'Cursor Agent', email: 'cursoragent@cursor.com' }],
        },
        { identityId: authorId(db, 'Bob'), name: 'Bob', kind: 'human', linesOwned: 3, share: 3 / 7, commitCount: 1, members: [{ name: 'Bob', email: 'bob@example.com' }] },
      ]);
      expect(r).toMatchObject({ machineLines: 3, assistedLines: 3, blamedLines: 10, authorCount: 2, busFactor: 1 });
      expect(r.topOwner).toMatchObject({ identityId: annId, name: annName, kind: 'human' });
    });

    it('one identity owns every line of a file written under two records', () => {
      const r = getFileOwnership(db, COMMIT_A, 'src/b.js');
      expect(r.owners).toHaveLength(1);
      expect(r.owners[0].members.map((m) => m.name)).toEqual(['Ann', 'Ann Smith']);
      expect(r).toMatchObject({ machineLines: 0, assistedLines: 0, blamedLines: 5, busFactor: 1 });
    });

    it('machine and blamed lines are null for an unblamed path', () => {
      const r = getFileOwnership(db, COMMIT_A, 'nope.js');
      expect(r).toMatchObject({ blamed: false, owners: [], machineLines: null, assistedLines: null, blamedLines: null });
    });
  });

  describe('hotspots and the overview', () => {
    it('getHotspots names the top owner identity and gives a machine share per file', () => {
      const byPath = Object.fromEntries(getHotspots(db, COMMIT_A).files.map((f) => [f.path, f]));
      expect(byPath['src/app.js'].topOwnerName).toBe(displayName(db, 'Ann'));
      expect(byPath['src/app.js'].machineShare).toBeCloseTo(0.3);
      expect(byPath['src/b.js'].machineShare).toBe(0);
      // README.md is docs, so not a hotspot (SCORE-006).
      expect(byPath['README.md']).toBeUndefined();
    });

    it('getTopHotspots names the top owner identity and gives a machine share per file', () => {
      const { hotspots } = getTopHotspots(db, COMMIT_A, { limit: 10 });
      const app = hotspots.find((h) => h.path === 'src/app.js');
      expect(app.topOwnerName).toBe(displayName(db, 'Ann'));
      expect(app.machineShare).toBeCloseTo(0.3);
    });

    it('getReportOverview gives the repository machine share over source files and the automation count', () => {
      const o = getReportOverview(db, COMMIT_A);
      // Source files src/app.js (3 of 10) and src/b.js (0 of 5); README.md is not a source file.
      expect(o.summary.machineShare).toBeCloseTo(3 / 15);
      expect(o.summary.contributors).toBe(2);
      expect(o.summary.automation).toBe(1);
    });
  });

  describe('commit readers', () => {
    it('getCommitStats counts human identities', () => {
      const s = getCommitStats(db, COMMIT_A);
      expect(s.totalAuthors).toBe(2); // Ann (two records) and Bob; the agent is left out
      expect(s.activeAuthors).toBe(1); // Bob; the agent's commit is in the window but does not count
    });

    it('getCommitList adds authorKind and identityName beside the recorded name and email', () => {
      const bySha = Object.fromEntries(getCommitList(db, COMMIT_A).commits.map((c) => [c.sha, c]));
      expect(bySha[H2]).toMatchObject({ authorName: 'Ann Smith', authorEmail: 'ANN@example.com', authorKind: 'human', identityName: displayName(db, 'Ann') });
      expect(bySha[H3]).toMatchObject({ authorName: 'Cursor Agent', authorKind: 'agent', identityName: 'Cursor Agent' });
    });

    it('getCommitDetail adds authorKind and identityName', () => {
      const d = getCommitDetail(db, COMMIT_A, H2);
      expect(d).toMatchObject({ authorName: 'Ann Smith', authorEmail: 'ANN@example.com', authorKind: 'human', identityName: displayName(db, 'Ann') });
    });

    it('getFileHistory adds authorKind and identityName per commit', () => {
      const h = getFileHistory(db, COMMIT_A, 'src/app.js');
      const bySha = Object.fromEntries(h.commits.map((c) => [c.sha, c]));
      expect(bySha[H3]).toMatchObject({ authorName: 'Cursor Agent', authorEmail: 'cursoragent@cursor.com', authorKind: 'agent', identityName: 'Cursor Agent' });
      expect(bySha[H1]).toMatchObject({ authorName: 'Ann', authorKind: 'human', identityName: displayName(db, 'Ann') });
    });

    it("getFileTimeline adds the last commit's author with its kind and identity", () => {
      const r = getFileTimeline(db, COMMIT_A, 'README.md');
      expect(r.lastCommit).toMatchObject({ sha: H3, authorName: 'Cursor Agent', authorEmail: 'cursoragent@cursor.com', authorKind: 'agent', identityName: 'Cursor Agent' });
    });

    it('getBlameStrip adds authorKind and identityName per range', () => {
      const s = getBlameStrip(db, COMMIT_A, 'src/b.js');
      expect(s.ranges.map((r) => [r.authorName, r.authorEmail, r.authorKind, r.identityName])).toEqual([
        ['Ann', 'ann@example.com', 'human', displayName(db, 'Ann')],
        ['Ann Smith', 'ANN@example.com', 'human', displayName(db, 'Ann')],
      ]);
    });
  });

  describe('the report model', () => {
    it('counts human identities as contributors and bots / agents as a separate Automation count', () => {
      const m = buildReportModel(db, COMMIT_A);
      expect(m.contributors).toEqual({ hidden: true, count: 2, automation: 1 });
      expect(m.sections.summary).toMatchObject({ contributors: 2, automation: 1 });
      expect(m.sections.summary.machineShare).toBeCloseTo(0.2);
    });

    it('numbers contributor aliases per identity, most commits first', () => {
      const m = buildReportModel(db, COMMIT_A);
      const hot = m.sections.hotspots.hotspots;
      // Ann (two records, two commits) is Contributor A; Bob is B (by record name he would be C).
      expect(hot.find((h) => h.path === 'src/app.js').topOwner).toBe('Contributor A');
      const json = JSON.stringify(m);
      for (const name of ['Ann', 'Ann Smith', 'Bob']) expect(json).not.toMatch(new RegExp(`"${name}"|${name} wrote`));
    });

    it('shows identity names when names are included', () => {
      const m = buildReportModel(db, COMMIT_A, { includeNames: true });
      expect(m.sections.hotspots.hotspots.find((h) => h.path === 'src/app.js').topOwner).toBe(displayName(db, 'Ann'));
    });
  });

  describe('AI / MCP tools', () => {
    const tool = (name) => METRICS_TOOLS.find((x) => x.name === name);

    it('get_overview returns the machine share and identity-named top owners; its description says so', () => {
      const t0 = tool('get_overview');
      expect(t0.description).toMatch(/identit/i);
      expect(t0.description).toMatch(/machine/i);
      expect(t0.description).toMatch(/bot|agent/i);
      const [row] = t0.handler({}, { db, commit: COMMIT_A }).rows;
      expect(row.summary.machineShare).toBeCloseTo(0.2);
      expect(row.summary.automation).toBe(1);
      expect(row.topHotspots.find((h) => h.path === 'src/app.js')).toMatchObject({ topOwnerName: displayName(db, 'Ann') });
      expect(row.topHotspots.find((h) => h.path === 'src/app.js').machineShare).toBeCloseTo(0.3);
    });

    it('get_file_insights returns owner identities with kinds and the machine share; its description says so', () => {
      const t0 = tool('get_file_insights');
      expect(t0.description).toMatch(/identit/i);
      expect(t0.description).toMatch(/kind/i);
      expect(t0.description).toMatch(/machine/i);
      const [row] = t0.handler({ path: 'src/app.js' }, { db, commit: COMMIT_A }).rows;
      expect(row.ownership.owners.map((o) => o.kind)).toEqual(['human', 'agent', 'human']);
      expect(row.ownership.machineLines).toBe(3);
      expect(row.hotspot.machineShare).toBeCloseTo(0.3);
    });
  });

  describe('fallback with an empty metric_author table', () => {
    beforeEach(() => db.prepare('DELETE FROM metric_author').run());

    it('owners are the raw author records with kind human', () => {
      const r = getFileOwnership(db, COMMIT_A, 'src/app.js');
      for (const o of r.owners) expect(o.kind).toBe('human');
      const ann = r.owners.find((o) => o.identityId === authorId(db, 'Ann'));
      expect(ann).toMatchObject({ name: 'Ann', members: [{ name: 'Ann', email: 'ann@example.com' }] });
      expect(getHotspots(db, COMMIT_A).files.find((f) => f.path === 'src/app.js').topOwnerName).toBe('Ann');
      expect(getTopHotspots(db, COMMIT_A, { limit: 10 }).hotspots.find((h) => h.path === 'src/app.js').topOwnerName).toBe('Ann');
    });

    it('commit readers use the record name as identity name and kind human', () => {
      const stats = getCommitStats(db, COMMIT_A);
      expect(stats.totalAuthors).toBe(4);
      for (const c of getCommitList(db, COMMIT_A).commits) {
        expect(c.authorKind).toBe('human');
        expect(c.identityName).toBe(c.authorName);
      }
      expect(getCommitDetail(db, COMMIT_A, H3)).toMatchObject({ authorKind: 'human', identityName: 'Cursor Agent' });
      for (const c of getFileHistory(db, COMMIT_A, 'src/app.js').commits) expect(c).toMatchObject({ authorKind: 'human', identityName: c.authorName });
      for (const r of getBlameStrip(db, COMMIT_A, 'src/app.js').ranges) expect(r).toMatchObject({ authorKind: 'human', identityName: r.authorName });
      expect(getFileTimeline(db, COMMIT_A, 'README.md').lastCommit).toMatchObject({ authorKind: 'human', identityName: 'Cursor Agent' });
    });

    it('the overview and the report model count no automation', () => {
      expect(getReportOverview(db, COMMIT_A).summary.automation).toBe(0);
      expect(buildReportModel(db, COMMIT_A).contributors.automation).toBe(0);
    });
  });
});
