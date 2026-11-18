// Test helper (not a test): builds a temporary insight.db and seeds the
// raw_snapshot / raw_blob / raw_blob_content / raw_tree_entry / pipeline_run
// rows the main-process query modules read, plus history (raw_commit) and
// blame (raw_blame_range) when a test needs them, and the report_* layer via the
// real Load reporting stage (seedReport). Used by the queries, opener and
// worker-manager tests. Never writes outside the OS temp dir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { openInsightDb } from '../../../../src/shared/db/insightDb.js';

export const COMMIT_A = 'a'.repeat(40);
export const COMMIT_B = 'b'.repeat(40);

/** Deterministic fake blob sha for a file (content-addressed like git, loosely). */
export function fakeBlobSha(seed) {
  return crypto.createHash('sha1').update(String(seed)).digest('hex');
}

/**
 * Creates a temp userData folder and a temp "repo" folder, opens a writable
 * insight.db for the repo and returns handles plus a cleanup function.
 */
export function makeTempDb() {
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
  const repoPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-repo-'));
  const db = openInsightDb(repoPath, { userDataPath });
  const cleanup = () => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(repoPath, { recursive: true, force: true });
  };
  return { db, userDataPath, repoPath, cleanup };
}

/**
 * Seeds one analysed commit.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {object} opts
 * @param {string} opts.commitSha
 * @param {string|null} [opts.branch]
 * @param {number} [opts.committedAt]
 * @param {number} [opts.analysedAt]
 * @param {Array<{path: string, lines?: number, bytes?: number, language?: string|null,
 *                binary?: boolean, generated?: boolean, content?: string|null, sha?: string}>} opts.files
 * @param {'done'|'failed'|'running'|null} [opts.runStatus='done']  null = no pipeline_run row
 * @param {string|null} [opts.runError]
 * @param {Record<string, {status: string, error?: string|null}>} [opts.stages]  per-stage overrides
 *        (e.g. `{ extract_history: { status: 'skipped', error: SHALLOW_REASON } }`)
 * @returns {{runId: number|null}}
 */
export function seedCommit(db, opts) {
  const {
    commitSha,
    branch = 'main',
    committedAt = 1_700_000_000,
    analysedAt = 1_700_000_100,
    files,
    runStatus = 'done',
    runError = null,
    stages = {},
  } = opts;

  const insertSnapshot = db.prepare(`
    INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(commit_sha) DO UPDATE SET branch = excluded.branch, analysed_at = excluded.analysed_at`);
  const upsertBlob = db.prepare(`
    INSERT INTO raw_blob (blob_sha, language, size_bytes, line_count, is_binary, is_generated, parse_status, parse_error)
    VALUES (@sha, @language, @bytes, @lines, @binary, @generated, 'skipped', NULL)
    ON CONFLICT(blob_sha) DO NOTHING`);
  const insertContent = db.prepare('INSERT OR IGNORE INTO raw_blob_content (blob_sha, content) VALUES (?, ?)');
  const insertTree = db.prepare('INSERT OR REPLACE INTO raw_tree_entry (commit_sha, path, blob_sha) VALUES (?, ?, ?)');
  const insertRun = db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status, error) VALUES (?, ?, ?, ?, ?)');
  const insertStage = db.prepare(
    'INSERT INTO pipeline_stage (run_id, stage, status, started_at, finished_at, rows_written, error) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );

  return db.transaction(() => {
    insertSnapshot.run(commitSha, branch, committedAt, analysedAt);
    for (const f of files) {
      const binary = f.binary ? 1 : 0;
      const content = binary ? null : f.content ?? (f.lines ? `${'x\n'.repeat(f.lines)}` : '');
      const lines = f.lines ?? (content ? content.split('\n').filter((_, i, a) => i < a.length - 1 || a[i] !== '').length : 0);
      const bytes = f.bytes ?? (content ? Buffer.byteLength(content) : 0);
      const sha = f.sha ?? fakeBlobSha(`${commitSha}:${f.path}`);
      upsertBlob.run({
        sha,
        language: f.language === undefined ? guessLanguage(f.path) : f.language,
        bytes,
        lines: binary ? 0 : lines,
        binary,
        generated: f.generated ? 1 : 0,
      });
      if (!binary) insertContent.run(sha, content);
      insertTree.run(commitSha, f.path, sha);
    }
    let runId = null;
    if (runStatus) {
      const finished = runStatus === 'running' ? null : analysedAt + 5;
      runId = Number(insertRun.run(commitSha, analysedAt, finished, runStatus, runError).lastInsertRowid);
      const stageStatus = runStatus === 'done' ? 'done' : runStatus === 'failed' ? 'failed' : 'running';
      insertStage.run(runId, 'extract_files', stageStatus, analysedAt, finished, files.length, runStatus === 'failed' ? runError : null);
      const defaults = ['extract_history', 'transform', 'deps_secrets', 'load_reporting', 'ai_enrichment'];
      for (const s of defaults) {
        const o = stages[s];
        if (o) insertStage.run(runId, s, o.status, finished, finished, null, o.error ?? null);
        else insertStage.run(runId, s, runStatus === 'running' ? 'pending' : 'skipped', finished, finished, null, null);
      }
      // Other stages (e.g. extract_blame) get a row only when a test asks for one.
      for (const [s, o] of Object.entries(stages)) {
        if (!defaults.includes(s)) insertStage.run(runId, s, o.status, finished, finished, null, o.error ?? null);
      }
    }
    return { runId };
  })();
}

/**
 * Adds one raw_symbol row to a blob and, when `fn` is given, its raw_function
 * row (a function or method with its parse-time complexity inputs). Returns
 * the symbol id so callers can nest children via `parentId`.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{blobSha: string, kind: string, name: string, qualifiedName?: string, parentId?: number|null,
 *          isExported?: boolean, hasDoc?: boolean, startLine?: number, endLine?: number,
 *          fn?: {params?: number, lines?: number, decisionPoints?: number, maxNesting?: number,
 *                nestingWeight?: number, cognitive?: number}}} s
 * @returns {number}
 */
export function seedSymbol(db, s) {
  const startLine = s.startLine ?? 1;
  const endLine = s.endLine ?? startLine + (s.fn?.lines ?? 1) - 1;
  const id = Number(
    db
      .prepare(
        `INSERT INTO raw_symbol (blob_sha, parent_id, kind, name, qualified_name, is_exported, has_doc, start_line, end_line)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(s.blobSha, s.parentId ?? null, s.kind, s.name, s.qualifiedName ?? s.name, s.isExported ? 1 : 0, s.hasDoc ? 1 : 0, startLine, endLine)
      .lastInsertRowid,
  );
  if (s.fn) {
    db.prepare(
      `INSERT INTO raw_function (symbol_id, blob_sha, param_count, line_count, decision_points, max_nesting, nesting_weight, cognitive)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      s.blobSha,
      s.fn.params ?? 0,
      s.fn.lines ?? endLine - startLine + 1,
      s.fn.decisionPoints ?? 0,
      s.fn.maxNesting ?? 0,
      s.fn.nestingWeight ?? 0,
      s.fn.cognitive ?? 0,
    );
  }
  return id;
}

/**
 * Writes metric_function and metric_file for a commit by running the real
 * Transform stage in one transaction, so query tests see exactly what the
 * pipeline produces.
 */
export async function seedMetrics(db, commitSha, { runId = null } = {}) {
  const { runTransform } = await import('../../../../src/worker/stages/transform.js');
  return db.transaction(() => runTransform({ db, commitSha, runId }))();
}

/**
 * Writes the report_* layer (report_snapshot, report_subscore, report_hotspot,
 * report_risk) for a commit by running the real Load reporting stage in one
 * transaction, after seedMetrics. Returns the stage's result (rows written,
 * or `{ skipped }`).
 */
export async function seedReport(db, commitSha, options = {}) {
  const { runLoadReporting } = await import('../../../../src/worker/stages/loadReporting.js');
  return db.transaction(() => runLoadReporting({ db, commitSha }, options))();
}

/**
 * Seeds git history the way Extract history writes it: raw_author (authors
 * upserted by name + email), raw_commit and raw_commit_file. Commits are
 * given oldest or newest first, in any order; parents are by sha.
 *
 * `committer` (default: the author) sets a different committer identity,
 * e.g. whoever merged a pull request.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {Array<{sha: string, parents?: string[], author?: string, email?: string, committer?: string, committedAt: number,
 *                authoredAt?: number, subject: string, body?: string|null,
 *                files?: Array<{path: string, oldPath?: string|null, changeType?: string,
 *                               added?: number|null, deleted?: number|null}>}>} commits
 */
export function seedHistory(db, commits) {
  const upsertAuthor = db.prepare(
    `INSERT INTO raw_author (name, email) VALUES (?, ?)
     ON CONFLICT(name, email) DO UPDATE SET name = excluded.name RETURNING id`,
  );
  const insertCommit = db.prepare(
    `INSERT INTO raw_commit (sha, author_id, committer_id, authored_at, committed_at, parent_shas, subject, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertFile = db.prepare(
    `INSERT INTO raw_commit_file (commit_sha, path, old_path, change_type, lines_added, lines_deleted)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  db.transaction(() => {
    for (const c of commits) {
      const name = c.author ?? 'Ada';
      const { id } = upsertAuthor.get(name, c.email ?? `${name.toLowerCase().replace(/\s+/g, '.')}@example.com`);
      const committerId =
        c.committer === undefined ? id : upsertAuthor.get(c.committer, `${c.committer.toLowerCase().replace(/\s+/g, '.')}@example.com`).id;
      insertCommit.run(c.sha, id, committerId, c.authoredAt ?? c.committedAt, c.committedAt, (c.parents ?? []).join(' '), c.subject, c.body ?? null);
      for (const f of c.files ?? []) {
        insertFile.run(
          c.sha,
          f.path,
          f.oldPath ?? null,
          f.changeType ?? 'M',
          f.added === undefined ? 0 : f.added,
          f.deleted === undefined ? 0 : f.deleted,
        );
      }
    }
  })();
}

/**
 * Seeds git blame the way Extract blame writes it: raw_blame_range rows for
 * the exact (blob, path) of `path` at `commitSha` (looked up in
 * raw_tree_entry, so seed the commit first). Blamed commits must already be
 * in raw_commit (seedHistory).
 *
 * @param {import('better-sqlite3').Database} db
 * @param {string} commitSha
 * @param {string} filePath
 * @param {Array<{start: number, count: number, sha: string}>} ranges
 */
export function seedBlame(db, commitSha, filePath, ranges) {
  const entry = db.prepare('SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ? AND path = ?').get(commitSha, filePath);
  if (!entry) throw new Error(`seedBlame: ${filePath} is not in the tree of ${commitSha}`);
  const insert = db.prepare('INSERT INTO raw_blame_range (blob_sha, path, start_line, line_count, commit_sha) VALUES (?, ?, ?, ?, ?)');
  db.transaction(() => {
    for (const r of ranges) insert.run(entry.blob_sha, filePath, r.start, r.count, r.sha);
  })();
}

function guessLanguage(p) {
  const ext = path.posix.extname(p).toLowerCase();
  return (
    {
      '.js': 'javascript',
      '.ts': 'typescript',
      '.py': 'python',
      '.sql': 'sql',
      '.md': 'markdown',
      '.json': 'json',
      '.yml': 'yaml',
      '.txt': 'text',
    }[ext] ?? null
  );
}

/** A spread of files whose shapes the inventory tests reason about explicitly. */
export const SAMPLE_FILES = [
  { path: 'README.md', lines: 10 },
  { path: 'package.json', lines: 20 },
  { path: 'src/app.js', lines: 100 },
  { path: 'src/util.js', lines: 60 },
  { path: 'src/api/routes.js', lines: 300 },
  { path: 'src/api/handlers.js', lines: 500 },
  { path: 'src/db/schema.sql', lines: 150 },
  { path: 'src/db/migrate.py', lines: 40 },
  { path: 'tests/app.test.js', lines: 900 },
  { path: 'docs/guide.md', lines: 30 },
  { path: 'assets/logo.png', binary: true, bytes: 2048 },
  { path: 'dist/bundle.min.js', lines: 3, bytes: 50_000, generated: true },
];
