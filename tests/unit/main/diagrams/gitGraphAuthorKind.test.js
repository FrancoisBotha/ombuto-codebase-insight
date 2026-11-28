// AUTHID-011 (epic 46 FR-229): the git graph diagram's commits carry the
// author's kind (human | bot | agent, from metric_author) and identity name,
// so the renderer can badge bot and agent commits. Without metric_author rows
// every author is human.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getDiagram } from '../../../../src/main/diagrams/diagramQueries.js';
import { makeTempDb, seedCommit, seedMetrics, seedHistory, COMMIT_A } from '../queries/seedInsightDb.js';

const T = 1_700_000_000;
const H1 = '1'.repeat(40);
const H2 = '2'.repeat(40);

const HISTORY = [
  { sha: H1, author: 'Ann', email: 'ann@example.com', committedAt: T - 300, subject: 'init', files: [{ path: 'src/app.js', changeType: 'A', added: 3 }] },
  { sha: H2, parents: [H1], author: 'dependabot[bot]', email: '49699333+dependabot[bot]@users.noreply.github.com', committedAt: T - 200, subject: 'bump', files: [{ path: 'src/app.js', added: 1 }] },
  { sha: COMMIT_A, parents: [H2], author: 'Cursor Agent', email: 'cursoragent@cursor.com', committedAt: T, subject: 'agent', files: [{ path: 'src/app.js', added: 1 }] },
];

describe('git graph author kinds (AUTHID-011)', () => {
  let t;
  beforeEach(async () => {
    t = makeTempDb();
    const { runId } = seedCommit(t.db, {
      commitSha: COMMIT_A, committedAt: T, analysedAt: T + 1, files: [{ path: 'src/app.js', lines: 5 }],
      stages: { extract_history: { status: 'done' } },
    });
    seedHistory(t.db, HISTORY);
    await seedMetrics(t.db, COMMIT_A, { runId });
  });
  afterEach(() => t.cleanup());

  it('marks bot and agent commits', () => {
    const d = getDiagram(t.db, COMMIT_A, 'git_graph');
    expect(d.commits.map((c) => [c.sha, c.authorKind])).toEqual([[COMMIT_A, 'agent'], [H2, 'bot'], [H1, 'human']]);
    expect(d.commits[2]).toMatchObject({ authorName: 'Ann', identityName: 'Ann' });
  });

  it('treats every author as human without metric_author rows', () => {
    t.db.prepare('DELETE FROM metric_author').run();
    const d = getDiagram(t.db, COMMIT_A, 'git_graph');
    expect(d.commits.map((c) => c.authorKind)).toEqual(['human', 'human', 'human']);
  });
});
