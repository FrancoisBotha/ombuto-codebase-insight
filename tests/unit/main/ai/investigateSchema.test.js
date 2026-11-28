// Investigate storage (epic 36 TOOLS-007, §7): ai_tool_call, ai_answer.mode
// and the guard_log 'tool' request kind, in Schema.ddl and migrated in place
// from schema version 33.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { openInsightDb, repoId, insightDbPath, SCHEMA_VERSION, DEFAULT_DDL_PATH } from '../../../../src/shared/db/insightDb.js';
import { insertAnswer, listToolCalls, getAnswer, listAnswers } from '../../../../src/main/ai/answerStore.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../queries/seedInsightDb.js';

const ddl = fs.readFileSync(DEFAULT_DDL_PATH, 'utf8');

describe('Investigate schema (TOOLS-007)', () => {
  it('bumps SCHEMA_VERSION to at least 34', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(34);
  });

  it('has ai_tool_call per epic 36 §7, referencing ai_answer and guard_log only', () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      const cols = db.prepare('PRAGMA table_info(ai_tool_call)').all();
      expect(cols.map((c) => c.name)).toEqual([
        'answer_id',
        'seq',
        'tool',
        'args_json',
        'status',
        'rows',
        'truncated',
        'result_json',
        'guard_decision',
        'guard_log_id',
        'duration_ms',
        'created_at',
      ]);
      const byName = Object.fromEntries(cols.map((c) => [c.name, c]));
      for (const c of ['answer_id', 'seq', 'tool', 'args_json', 'status', 'truncated', 'duration_ms', 'created_at']) expect(byName[c].notnull, c).toBe(1);
      for (const c of ['rows', 'result_json', 'guard_decision', 'guard_log_id']) expect(byName[c].notnull, c).toBe(0);
      expect(cols.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name)).toEqual(['answer_id', 'seq']);
      const fks = db.prepare('PRAGMA foreign_key_list(ai_tool_call)').all().map((f) => [f.table, f.from, f.on_delete]).sort();
      expect(fks).toEqual([
        ['ai_answer', 'answer_id', 'CASCADE'],
        ['guard_log', 'guard_log_id', 'NO ACTION'],
      ]);
    } finally {
      db.close();
    }
  });

  it("gives ai_answer a mode (ask | investigate) defaulting to 'ask', and documents the tool request kind", () => {
    const db = new Database(':memory:');
    try {
      db.exec(ddl);
      const mode = db.prepare('PRAGMA table_info(ai_answer)').all().find((c) => c.name === 'mode');
      expect(mode).toMatchObject({ type: 'TEXT', notnull: 1, dflt_value: "'ask'" });
      const line = ddl.split('\n').find((l) => /^\s+request_kind\s/.test(l));
      expect(line).toMatch(/\| tool\b/);
    } finally {
      db.close();
    }
  });

  it('stores an investigate answer with its steps, and rejects bad statuses and modes', () => {
    const t = makeTempDb();
    try {
      seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', lines: 3 }] });
      const base = { commitSha: COMMIT_A, question: 'Q', answerMd: 'A [step:1]', provider: 'ollama', model: 'm', createdAt: 1, citations: [] };
      const id = insertAnswer(t.db, {
        ...base,
        mode: 'investigate',
        toolCalls: [
          { seq: 1, tool: 'list_risks', args: {}, status: 'ok', rows: 2, truncated: false, resultJson: '{"rows":[1,2]}', guardDecision: null, durationMs: 12.4, createdAt: 1 },
          { seq: 2, tool: 'nope', args: '{bad', status: 'error', resultJson: '{"error":{"code":"unknown_tool"}}', durationMs: 0, createdAt: 1 },
        ],
      });
      expect(getAnswer(t.db, id).mode).toBe('investigate');
      expect(listToolCalls(t.db, id)).toEqual([
        { seq: 1, tool: 'list_risks', args: {}, status: 'ok', rows: 2, truncated: false, result: { rows: [1, 2] }, guardDecision: null, guardLogId: null, durationMs: 12, createdAt: 1 },
        { seq: 2, tool: 'nope', args: '{bad', status: 'error', rows: null, truncated: false, result: { error: { code: 'unknown_tool' } }, guardDecision: null, guardLogId: null, durationMs: 0, createdAt: 1 },
      ]);
      const askId = insertAnswer(t.db, base);
      expect(getAnswer(t.db, askId).mode).toBe('ask');
      expect(listToolCalls(t.db, askId)).toEqual([]);
      expect(listAnswers(t.db).map((a) => a.mode).sort()).toEqual(['ask', 'investigate']);
      expect(() => insertAnswer(t.db, { ...base, mode: 'chat' })).toThrow(/mode/);
      expect(() => insertAnswer(t.db, { ...base, mode: 'investigate', toolCalls: [{ seq: 1, tool: 'x', status: 'done', durationMs: 0, createdAt: 1 }] })).toThrow(/status/);
      expect(() => t.db.prepare("UPDATE ai_answer SET mode = 'chat' WHERE id = ?").run(id)).toThrow(/CHECK/);
    } finally {
      t.cleanup();
    }
  });

  it('migrates a version-33 database in place: ai_answer.mode and ai_tool_call are added, old answers read as ask', () => {
    const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
    try {
      let db = openInsightDb(repoPath, { userDataPath });
      seedCommit(db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', lines: 3 }] });
      db.exec('DROP TABLE ai_tool_call');
      // Rebuild ai_answer without mode, as a version-33 database has it.
      db.pragma('foreign_keys = OFF');
      db.exec(`CREATE TABLE ai_answer_old AS SELECT id, commit_sha, question, answer_md, provider, model, created_at, guard_log_id, retrieval_mode FROM ai_answer;
               DROP TABLE ai_answer;
               CREATE TABLE ai_answer (
                 id INTEGER PRIMARY KEY,
                 commit_sha TEXT NOT NULL REFERENCES raw_snapshot(commit_sha) ON DELETE CASCADE,
                 question TEXT NOT NULL, answer_md TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
                 created_at INTEGER NOT NULL, guard_log_id INTEGER REFERENCES guard_log(id),
                 retrieval_mode TEXT NOT NULL DEFAULT 'lexical' CHECK (retrieval_mode IN ('lexical', 'semantic', 'hybrid')));
               DROP TABLE ai_answer_old;`);
      db.prepare("INSERT INTO ai_answer (commit_sha, question, answer_md, provider, model, created_at) VALUES (?, 'old', 'a', 'ollama', 'm', 1)").run(COMMIT_A);
      db.prepare("UPDATE schema_meta SET value = '33' WHERE key = 'schema_version'").run();
      db.close();

      db = openInsightDb(repoPath, { userDataPath });
      const ref = openInsightDb(fresh, { userDataPath });
      const sqlOf = (d, name) => d.prepare('SELECT sql FROM sqlite_schema WHERE name = ?').get(name)?.sql;
      try {
        expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get().value).toBe(String(SCHEMA_VERSION));
        expect(db.prepare('SELECT count(*) AS n FROM raw_snapshot').get().n).toBe(1); // migrated, not rebuilt
        expect(db.prepare("SELECT mode FROM ai_answer WHERE question = 'old'").get().mode).toBe('ask');
        expect(sqlOf(db, 'ai_tool_call')).toBe(sqlOf(ref, 'ai_tool_call'));
        const cols = (d) => d.prepare('PRAGMA table_info(ai_answer)').all().map((c) => [c.name, c.type, c.notnull, c.dflt_value]);
        expect(cols(db)).toEqual(cols(ref));
      } finally {
        db.close();
        ref.close();
      }
      const check = new Database(insightDbPath(repoId(repoPath), { userDataPath }), { readonly: true });
      expect(check.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      check.close();
    } finally {
      fs.rmSync(userDataPath, { recursive: true, force: true });
      fs.rmSync(repoPath, { recursive: true, force: true });
      fs.rmSync(fresh, { recursive: true, force: true });
    }
  });
});
