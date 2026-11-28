// Transform writes metric_author (AUTHID-004, epic 46 FR-224): one row per
// raw_author row from resolveIdentities, with each author's commit count and
// the stage context's alias list. Rewritten whole on every run; empty when
// history is unavailable.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { transformStage, runTransform } from '../../../src/worker/stages/transform.js';
import { makeTempDb, seedCommit, seedHistory, COMMIT_A } from '../main/queries/seedInsightDb.js';

const DEVIN_NOREPLY = '158243242+devin-ai-integration[bot]@users.noreply.github.com';

// The pdfme author shapes (epic 46 §2), with commit counts to pick display names.
const AUTHORS = [
  { key: 'handDot', name: 'hand-dot', email: 'kyoheif@example.com', commits: 4 },
  { key: 'kyoheiMain', name: 'Kyohei Fukuda', email: 'kyoheif@example.com', commits: 3 },
  { key: 'kyoheiWork', name: 'Kyohei Fukuda', email: 'kyohei@work.example', commits: 2 },
  { key: 'kyoheiShort', name: 'Kyohei', email: 'KyoheiF@Example.com', commits: 1 },
  { key: 'kyoheiLocal', name: 'Kyohei Fukuda', email: 'kyohei@MacBook-Pro.local', commits: 1 },
  { key: 'dependabot', name: 'dependabot[bot]', email: '49699333+dependabot[bot]@users.noreply.github.com', commits: 2 },
  { key: 'cursor', name: 'Cursor Agent', email: 'cursoragent@cursor.com', commits: 2 },
  { key: 'devinBot', name: 'devin-ai-integration[bot]', email: DEVIN_NOREPLY, commits: 2 },
  { key: 'devinAi', name: 'Devin AI', email: 'devin-ai-integration[bot]@users.noreply.github.com', commits: 1 },
];

function sha(n) {
  return n.toString(16).padStart(40, '0');
}

describe('transform stage · author identities (metric_author)', () => {
  let t;
  let db;
  const ids = {};

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/app.js', lines: 3 }], runStatus: null });
    const commits = [];
    let n = 1;
    for (const a of AUTHORS) {
      for (let i = 0; i < a.commits; i++) {
        commits.push({ sha: sha(n), parents: n > 1 ? [sha(n - 1)] : [], committedAt: n * 100, author: a.name, email: a.email, subject: `c${n}` });
        n++;
      }
    }
    commits.push({ sha: COMMIT_A, parents: [sha(n - 1)], committedAt: n * 100, author: 'hand-dot', email: 'kyoheif@example.com', subject: 'head' });
    seedHistory(db, commits);
    for (const a of AUTHORS) {
      ids[a.key] = db.prepare('SELECT id FROM raw_author WHERE name = ? AND email = ?').get(a.name, a.email).id;
    }
    // .mailmap maps the machine-local address onto the work address.
    const setMailmap = db.prepare('UPDATE raw_author SET mailmap_name = ?, mailmap_email = ? WHERE id = ?');
    for (const a of AUTHORS) setMailmap.run(a.name, a.email, ids[a.key]);
    setMailmap.run('Kyohei Fukuda', 'kyohei@work.example', ids.kyoheiLocal);
  });

  afterEach(() => t.cleanup());

  const startRun = () => ({ repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main' });
  const fakeHistoryStage = (result) => ({ id: 'extract_history', label: 'Extract history', run: () => result });
  const run = (historyResult = 0) => runPipeline({ db, stages: [fakeHistoryStage(historyResult), transformStage], startRun: startRun() });
  const rows = () => db.prepare('SELECT * FROM metric_author ORDER BY author_id').all();
  const rowOf = (key) => db.prepare('SELECT identity_id, kind, merge_rule, display_name FROM metric_author WHERE author_id = ?').get(ids[key]);

  it('writes one metric_author row per raw_author row', () => {
    expect(run().status).toBe('done');
    const authorIds = db.prepare('SELECT id FROM raw_author ORDER BY id').pluck().all();
    expect(rows().map((r) => r.author_id)).toEqual(authorIds);
  });

  it('resolves the pdfme author shapes to the expected identity_id, kind and merge_rule', () => {
    run();
    const maintainer = Math.min(ids.handDot, ids.kyoheiMain, ids.kyoheiShort);
    const work = Math.min(ids.kyoheiWork, ids.kyoheiLocal);
    const devin = Math.min(ids.devinBot, ids.devinAi);
    expect(rowOf('handDot')).toEqual({ identity_id: maintainer, kind: 'human', merge_rule: 'email', display_name: 'hand-dot' });
    expect(rowOf('kyoheiMain')).toEqual({ identity_id: maintainer, kind: 'human', merge_rule: 'email', display_name: 'hand-dot' });
    expect(rowOf('kyoheiShort')).toEqual({ identity_id: maintainer, kind: 'human', merge_rule: 'email', display_name: 'hand-dot' });
    expect(rowOf('kyoheiWork')).toEqual({ identity_id: work, kind: 'human', merge_rule: 'mailmap', display_name: 'Kyohei Fukuda' });
    expect(rowOf('kyoheiLocal')).toEqual({ identity_id: work, kind: 'human', merge_rule: 'mailmap', display_name: 'Kyohei Fukuda' });
    expect(rowOf('dependabot')).toEqual({ identity_id: ids.dependabot, kind: 'bot', merge_rule: 'none', display_name: 'dependabot[bot]' });
    expect(rowOf('cursor')).toEqual({ identity_id: ids.cursor, kind: 'agent', merge_rule: 'none', display_name: 'Cursor Agent' });
    expect(rowOf('devinBot')).toEqual({ identity_id: devin, kind: 'agent', merge_rule: 'noreply', display_name: 'devin-ai-integration[bot]' });
    expect(rowOf('devinAi')).toEqual({ identity_id: devin, kind: 'agent', merge_rule: 'noreply', display_name: 'devin-ai-integration[bot]' });
  });

  it('applies the alias list from the stage context', () => {
    db.transaction(() =>
      runTransform({ db, commitSha: COMMIT_A, authorAliases: [{ authorId: ids.kyoheiWork, mergeWith: ids.handDot }] }),
    )();
    const maintainer = Math.min(ids.handDot, ids.kyoheiMain, ids.kyoheiShort, ids.kyoheiWork, ids.kyoheiLocal);
    expect(rowOf('kyoheiWork')).toMatchObject({ identity_id: maintainer, merge_rule: 'mailmap' });
    expect(rowOf('handDot').identity_id).toBe(maintainer);
  });

  it('deletes and rewrites the table: rows of a previous run do not survive', () => {
    run();
    db.prepare("UPDATE metric_author SET kind = 'bot', merge_rule = 'alias', display_name = 'stale'").run();
    run();
    expect(rowOf('handDot')).toMatchObject({ kind: 'human', merge_rule: 'email', display_name: 'hand-dot' });
  });

  it('leaves the table empty when history is unavailable, clearing an earlier run', () => {
    run();
    expect(rows().length).toBe(AUTHORS.length);
    run({ skipped: 'History unavailable: shallow clone' });
    expect(rows()).toEqual([]);
  });

  it('is identical on re-run with no change', () => {
    run();
    const before = rows();
    expect(before).toHaveLength(AUTHORS.length);
    run();
    expect(rows()).toEqual(before);
  });
});
