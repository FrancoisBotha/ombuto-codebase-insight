// TODO age from blame (CQUAL-005, FR-046): each raw_todo row of a commit's
// files joined to the blame range covering its line and that commit's date.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { listTodosWithAge, todoAgeDays, TODO_AGE_CTE } from '../../../../src/main/queries/todoAge.js';
import { makeTempDb, seedCommit, seedHistory, seedBlame, fakeBlobSha, COMMIT_A } from './seedInsightDb.js';

const OLD = '1'.repeat(40);
const NEW = '2'.repeat(40);
const DAY = 86_400;

describe('todoAge', () => {
  let t;
  let db;
  const sha = (p) => fakeBlobSha(`${COMMIT_A}:${p}`);
  const addTodo = (p, line, tag, text) =>
    db.prepare('INSERT INTO raw_todo (blob_sha, line, tag, text) VALUES (?, ?, ?, ?)').run(sha(p), line, tag, text);

  beforeEach(() => {
    t = makeTempDb();
    db = t.db;
    seedCommit(db, {
      commitSha: COMMIT_A,
      files: [
        { path: 'src/a.js', content: 'a\n// TODO one\nb\nc\n// FIXME two\n' },
        { path: 'src/unblamed.js', content: '// HACK three\n' },
        { path: 'vendor/lib.js', content: '// TODO vendored\n', generated: true },
      ],
      runStatus: null,
    });
    seedHistory(db, [
      { sha: OLD, committedAt: 1000 * DAY, authoredAt: 999 * DAY, subject: 'old' },
      { sha: NEW, parents: [OLD], committedAt: 2000 * DAY, subject: 'new' },
    ]);
    seedBlame(db, COMMIT_A, 'src/a.js', [
      { start: 1, count: 3, sha: OLD },
      { start: 4, count: 2, sha: NEW },
    ]);
    addTodo('src/a.js', 2, 'TODO', 'one');
    addTodo('src/a.js', 5, 'FIXME', 'two');
    addTodo('src/unblamed.js', 1, 'HACK', 'three');
    addTodo('vendor/lib.js', 1, 'TODO', 'vendored');
  });

  afterEach(() => t.cleanup());

  it('maps each raw_todo line through blame to the commit that last wrote it, with its dates', () => {
    const rows = listTodosWithAge(db, COMMIT_A);
    expect(rows).toEqual([
      { path: 'src/a.js', line: 2, tag: 'TODO', text: 'one', blameSha: OLD, authoredAt: 999 * DAY, committedAt: 1000 * DAY },
      { path: 'src/a.js', line: 5, tag: 'FIXME', text: 'two', blameSha: NEW, authoredAt: 2000 * DAY, committedAt: 2000 * DAY },
      { path: 'src/unblamed.js', line: 1, tag: 'HACK', text: 'three', blameSha: null, authoredAt: null, committedAt: null },
    ]);
  });

  it('leaves out generated and vendored files', () => {
    expect(listTodosWithAge(db, COMMIT_A).map((r) => r.path)).not.toContain('vendor/lib.js');
  });

  it('can be filtered to one path', () => {
    expect(listTodosWithAge(db, COMMIT_A, { path: 'src/unblamed.js' }).map((r) => r.line)).toEqual([1]);
  });

  it('exposes the CTE so other queries can join TODO ages', () => {
    const n = db.prepare(`${TODO_AGE_CTE} SELECT count(*) AS n FROM todo_age WHERE authored_at IS NOT NULL`).get({ commitSha: COMMIT_A }).n;
    expect(n).toBe(2);
  });

  it('todoAgeDays: whole days between the blame date and now; null without blame', () => {
    expect(todoAgeDays(1000 * DAY, 1730 * DAY + 5)).toBe(730);
    expect(todoAgeDays(null, 1730 * DAY)).toBeNull();
    expect(todoAgeDays(2000 * DAY, 1000 * DAY)).toBe(0);
  });
});
