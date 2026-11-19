// NFR-021 (AIEXP-002): computed report values are never built from AI output.
// The load/reporting stage (src/worker/stages/loadReporting.js) reads no ai_*
// table: neither its source (and the report modules it imports) names one,
// nor does any statement it prepares during a real run.
import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { loadReportingStage } from '../../../src/worker/stages/loadReporting.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../main/queries/seedInsightDb.js';

const ROOT = path.resolve(import.meta.dirname, '../../..');
const ddl = fs.readFileSync(path.join(ROOT, 'docs', 'Data Model', 'Schema.ddl'), 'utf8');
const AI_TABLES = [...ddl.matchAll(/^CREATE TABLE (ai_\w+)/gm)].map((m) => m[1]);

/** loadReporting.js and every relative module it imports, transitively. */
function moduleClosure(entry) {
  const seen = new Set();
  const todo = [entry];
  while (todo.length) {
    const file = todo.pop();
    if (seen.has(file)) continue;
    seen.add(file);
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) todo.push(path.resolve(path.dirname(file), m[1]));
  }
  return [...seen];
}

describe('NFR-021: load_reporting reads no ai_* table', () => {
  let t;
  afterEach(() => t?.cleanup());

  it('finds the ai_* tables in Schema.ddl, including ai_module_summary', () => {
    expect(AI_TABLES).toEqual(expect.arrayContaining(['ai_module_summary', 'ai_answer']));
  });

  it('no module of the stage names an ai_* table', () => {
    const files = moduleClosure(path.join(ROOT, 'src', 'worker', 'stages', 'loadReporting.js'));
    expect(files.length).toBeGreaterThan(1);
    const offenders = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      if (/\bai_\w+/.test(text.replace(/\bai_enrichment\b/g, ''))) offenders.push(path.relative(ROOT, file));
    }
    expect(offenders).toEqual([]);
  });

  it('prepares no statement that touches an ai_* table during a run, even with summaries present', () => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', lines: 3 }], runStatus: null });
    t.db.prepare(
      'INSERT INTO ai_module_summary (commit_sha, module_path, provider, model, created_at, summary_md) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(COMMIT_A, 'src', 'ollama', 'm', 1, 'AI text');
    const sql = [];
    const realPrepare = t.db.prepare.bind(t.db);
    t.db.prepare = (s) => {
      sql.push(String(s));
      return realPrepare(s);
    };
    const out = runPipeline({ db: t.db, stages: [loadReportingStage], startRun: { repoPath: t.repoPath, repoId: 'r1', headSha: COMMIT_A } });
    expect(out.status).toBe('done');
    const touching = sql.filter((s) => AI_TABLES.some((table) => new RegExp(`\\b${table}\\b`).test(s)));
    expect(touching).toEqual([]);
    expect(sql.length).toBeGreaterThan(0);
  });
});
