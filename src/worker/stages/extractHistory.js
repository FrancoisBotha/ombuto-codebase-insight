// Stage 2, Extract history (FR-018, FR-023, NFR-008, Architecture §3).
//
// For the analysed commit it:
//   1. checks `git rev-parse --is-shallow-repository`. A shallow clone has
//      only part of the history, so churn would be wrong: the stage returns
//      `{ skipped: <reason> }` and the runner records it as skipped with the
//      reason in pipeline_stage.error. The run continues (complexity-only);
//   2. runs `git log --raw --numstat -M <commit>` over the commit's full
//      history through the safe git runner. Output is written by git straight
//      into a temp file and read back line by line (src/worker/history/
//      gitLogParser.js), so history of any length is never held in memory.
//      A failing git log also skips the stage with a readable reason;
//   3. writes raw_author (unique name + email, authors and committers),
//      raw_commit and raw_commit_file in batched transactions of
//      `batchSize` commits (the stage is flagged `ownsTransactions`).
//
// Exclusions (epic 15, FR-094): changed-file rows whose path matches
// `ctx.isExcluded` are dropped (a rename is judged by its new path, so a move
// into an included folder is kept). A commit whose changed files are all
// excluded is not written at all, nor are authors seen only on such commits.
// A commit with no changed files (some merges, --allow-empty) is kept.
//
// Dropped commits and parent_shas (EXCL-008): a kept commit's parents may be
// dropped commits, which are not in raw_commit, and every walk from HEAD
// (Commit History, the Overview commit count, churn) would stop at that gap.
// So once all commits are written, each kept commit whose parents include a
// dropped sha has its parent_shas rewritten to the nearest kept ancestors,
// following dropped commits through their own parents (a dropped merge
// contributes all of its parents). raw_commit therefore always holds a
// connected graph of the kept commits; with no exclusions nothing is dropped
// and parent_shas stay exactly as git reports them.
//
// The stage runner is synchronous (better-sqlite3 transactions can't span
// awaits), so git runs to completion via runGitSyncToFile before parsing
// starts. Writes are idempotent: authors are upserted by (name, email),
// commits by sha, and a commit's files are replaced wholesale, so re-running
// on an unchanged repo leaves exactly the same rows. Analysis always uses
// full history: raw_snapshot.history_since is never set here (epic 3 §7).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  runGitSync as defaultRunGitSync,
  runGitSyncToFile as defaultRunGitSyncToFile,
} from '../../shared/git/gitRunner.js';
import { GIT_LOG_FORMAT, createGitLogParser, readLinesSync } from '../history/gitLogParser.js';

/** Commits written per transaction. */
export const DEFAULT_BATCH_SIZE = 500;

/** git log over a very long history can take minutes; it is one process for the whole stage. */
const LOG_TIMEOUT_MS = 30 * 60 * 1000;

const SHA_RE = /^[0-9a-f]{40,64}$/;

export const SHALLOW_REASON =
  'History unavailable: this repository is a shallow clone, so only part of its git history is present. ' +
  'Churn and hotspots need the full history; complexity results are still available. ' +
  'To include history, fetch the full history yourself (for example "git fetch --unshallow") and re-analyse.';

const gitFailureReason = (err) => {
  const detail = (err?.stderr || err?.message || String(err)).trim();
  return `History unavailable: git could not read this repository's history (${detail}). Complexity results are still available.`;
};

/** Builds the git log arguments for the analysed commit. */
export function gitLogArgs(commitSha) {
  return [
    'log',
    '--raw',
    '--numstat',
    '-M',
    '--no-abbrev',
    '--no-color',
    '--no-show-signature',
    '--no-mailmap',
    '--encoding=UTF-8',
    GIT_LOG_FORMAT,
    commitSha,
    '--',
  ];
}

const splitParents = (text) => (text === '' ? [] : text.split(' '));

/**
 * The nearest kept ancestors of `parents`: a dropped parent is replaced by its
 * own parents, recursively, in order and without duplicates.
 *
 * @param {string[]} parents
 * @param {Map<string, string[]>} dropped  dropped sha → its parent shas
 * @returns {string[]}
 */
export function resolveKeptParents(parents, dropped) {
  const out = [];
  const seen = new Set();
  const visit = (sha) => {
    if (seen.has(sha)) return;
    seen.add(sha);
    const through = dropped.get(sha);
    if (through === undefined) out.push(sha);
    else for (const p of through) visit(p);
  };
  for (const p of parents) visit(p);
  return out;
}

/**
 * Rewrites parent_shas of every raw_commit row that names a dropped sha so it
 * points at the nearest kept ancestors instead. One transaction; a row whose
 * parents are all kept is left untouched. Returns the number of rows rewritten.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {Map<string, string[]>} dropped
 * @returns {number}
 */
export function relinkParents(db, dropped) {
  if (dropped.size === 0) return 0;
  const updates = [];
  for (const row of db.prepare("SELECT sha, parent_shas FROM raw_commit WHERE parent_shas <> ''").iterate()) {
    const parents = splitParents(row.parent_shas);
    if (!parents.some((p) => dropped.has(p))) continue;
    updates.push({ sha: row.sha, parentShas: resolveKeptParents(parents, dropped).join(' ') });
  }
  if (updates.length === 0) return 0;
  const update = db.prepare('UPDATE raw_commit SET parent_shas = @parentShas WHERE sha = @sha');
  db.transaction((rows) => {
    for (const r of rows) update.run(r);
  })(updates);
  return updates.length;
}

/**
 * Runs the Extract history stage for `ctx.commitSha`. Commits its own batched
 * transactions. Returns `{ rowsWritten }` (authors + commits + commit files),
 * or `{ skipped: reason }` when history can't be read.
 *
 * @param {{db: import('better-sqlite3').Database, repoPath: string, commitSha: string,
 *          isExcluded?: (path: string) => boolean,
 *          progress?: (p: {done?: number, total?: number, unit?: string, message?: string}) => void}} ctx
 * @param {{runGitSync?: Function, runGitSyncToFile?: Function, batchSize?: number,
 *          chunkBytes?: number, tmpDir?: string}} [deps]
 * @returns {{rowsWritten: number} | {skipped: string}}
 */
export function runExtractHistory(ctx, deps = {}) {
  const { db, repoPath, commitSha } = ctx;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  const isExcluded = typeof ctx.isExcluded === 'function' ? ctx.isExcluded : () => false;
  const runGitSync = deps.runGitSync ?? defaultRunGitSync;
  const runGitSyncToFile = deps.runGitSyncToFile ?? defaultRunGitSyncToFile;
  const batchSize = Math.max(1, deps.batchSize ?? DEFAULT_BATCH_SIZE);
  if (!SHA_RE.test(commitSha)) throw new Error(`extract_history: commitSha must be a full object sha (got ${commitSha})`);

  // 1. Shallow history check. Old git (< 2.15) echoes the flag back; only an
  //    explicit "true" counts as shallow.
  progress({ done: 0, total: null, unit: 'commits', message: 'Checking history' });
  let shallow;
  try {
    const { stdout } = runGitSync(['rev-parse', '--is-shallow-repository'], { cwd: repoPath, encoding: 'utf8' });
    shallow = String(stdout).trim() === 'true';
  } catch (err) {
    return { skipped: gitFailureReason(err) };
  }
  if (shallow) return { skipped: SHALLOW_REASON };

  // Commit count, for the progress bar only; a failure just means no total.
  let total = null;
  try {
    const { stdout } = runGitSync(['rev-list', '--count', commitSha], { cwd: repoPath, encoding: 'utf8' });
    const n = Number.parseInt(String(stdout).trim(), 10);
    total = Number.isFinite(n) ? n : null;
  } catch {
    total = null;
  }

  // 2. git log into a temp file.
  const tmp = fs.mkdtempSync(path.join(deps.tmpDir ?? os.tmpdir(), 'insight-history-'));
  const logFile = path.join(tmp, 'log.txt');
  try {
    progress({ done: 0, total, unit: 'commits', message: 'Reading git history' });
    try {
      runGitSyncToFile(gitLogArgs(commitSha), { cwd: repoPath, file: logFile, timeoutMs: LOG_TIMEOUT_MS });
    } catch (err) {
      return { skipped: gitFailureReason(err) };
    }

    // 3. Parse line by line, writing in batches.
    const q = {
      insertAuthor: db.prepare('INSERT INTO raw_author (name, email) VALUES (?, ?) ON CONFLICT(name, email) DO NOTHING'),
      selectAuthor: db.prepare('SELECT id FROM raw_author WHERE name = ? AND email = ?'),
      upsertCommit: db.prepare(`
        INSERT INTO raw_commit (sha, author_id, committer_id, authored_at, committed_at, parent_shas, subject, body)
        VALUES (@sha, @authorId, @committerId, @authoredAt, @committedAt, @parentShas, @subject, @body)
        ON CONFLICT(sha) DO UPDATE SET
          author_id = excluded.author_id,
          committer_id = excluded.committer_id,
          authored_at = excluded.authored_at,
          committed_at = excluded.committed_at,
          parent_shas = excluded.parent_shas,
          subject = excluded.subject,
          body = excluded.body`),
      deleteFiles: db.prepare('DELETE FROM raw_commit_file WHERE commit_sha = ?'),
      insertFile: db.prepare(`
        INSERT INTO raw_commit_file (commit_sha, path, old_path, change_type, lines_added, lines_deleted)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(commit_sha, path) DO UPDATE SET
          old_path = excluded.old_path,
          change_type = excluded.change_type,
          lines_added = excluded.lines_added,
          lines_deleted = excluded.lines_deleted`),
    };

    const authorIds = new Map();
    const authorId = (name, email) => {
      const key = `${name}\n${email}`;
      let id = authorIds.get(key);
      if (id === undefined) {
        q.insertAuthor.run(name, email);
        id = q.selectAuthor.get(name, email).id;
        authorIds.set(key, id);
      }
      return id;
    };

    let commitRows = 0;
    let fileRows = 0;
    let batch = [];
    const writeCommits = (commits) => {
      for (const c of commits) {
        q.upsertCommit.run({
          sha: c.sha,
          authorId: authorId(c.authorName, c.authorEmail),
          committerId: authorId(c.committerName, c.committerEmail),
          authoredAt: c.authoredAt,
          committedAt: c.committedAt,
          parentShas: c.parentShas,
          subject: c.subject,
          body: c.body,
        });
        commitRows++;
        q.deleteFiles.run(c.sha);
        const seen = new Set();
        for (const f of c.files) {
          q.insertFile.run(c.sha, f.path, f.oldPath, f.changeType, f.linesAdded, f.linesDeleted);
          if (!seen.has(f.path)) fileRows++;
          seen.add(f.path);
        }
      }
    };
    const flush = () => {
      if (batch.length === 0) return;
      try {
        // One transaction per batch: committed batches survive a later failure,
        // and re-running rewrites them idempotently.
        db.transaction(writeCommits)(batch);
      } catch (err) {
        // Authors inserted in a rolled-back batch are gone; forget their ids.
        authorIds.clear();
        throw err;
      }
      batch = [];
      progress({
        done: commitRows,
        total,
        unit: 'commits',
        message: `Processed ${commitRows}${total === null ? '' : ` / ${total}`} commits`,
      });
    };

    // Dropped commits (all changed files excluded): sha → its parent shas, so
    // kept descendants can be pointed past them once everything is written.
    const dropped = new Map();
    const parser = createGitLogParser((commit) => {
      if (commit.files.length > 0) {
        const files = commit.files.filter((f) => !isExcluded(f.path));
        if (files.length === 0) {
          dropped.set(commit.sha, splitParents(commit.parentShas));
          return;
        }
        commit = { ...commit, files };
      }
      batch.push(commit);
      if (batch.length >= batchSize) flush();
    });
    readLinesSync(logFile, (line) => parser.push(line), deps.chunkBytes ? { chunkBytes: deps.chunkBytes } : undefined);
    parser.end();
    flush();

    if (dropped.size > 0) {
      progress({ done: commitRows, total, unit: 'commits', message: 'Linking history across excluded commits' });
      relinkParents(db, dropped);
    }

    progress({ done: commitRows, total: total ?? commitRows, unit: 'commits', message: `Processed ${commitRows} commits` });
    return { rowsWritten: authorIds.size + commitRows + fileRows };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Registry entry for src/worker/stages/index.js. */
export const extractHistoryStage = Object.freeze({
  id: 'extract_history',
  label: 'Extract history',
  ownsTransactions: true,
  run: (ctx) => runExtractHistory(ctx),
});
