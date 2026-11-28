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
// Incremental read (epic 14 FR-087): only commits not already in raw_commit
// are read. The "known tips" are analysed commits whose extract_history
// finished `done` in an earlier run (so their whole ancestry is in
// raw_commit) and which are still ancestors of the analysed commit
// (`git merge-base --is-ancestor`). git log then runs as
// `git log <commit> ^<tip>...`. A tip that is no longer an ancestor (rebase,
// force-push) or no longer exists is simply not used; with no usable tip the
// stage reads the full history, which is always correct. After an incremental
// read, every new commit's parents must be in raw_commit (or dropped in this
// read); if one is not (an excluded commit behind a tip, a pruned row), the
// stage re-reads the full history rather than leave a gap.
//
// History range (FR-092): `ctx.historyMonths` (null = full history) sets the
// window start, measured back in calendar months (UTC) from the analysed
// commit's committed_at, and the stage writes it to raw_snapshot.history_since
// (NULL = full history; also NULL when the stage is skipped). Extraction
// itself still covers every commit so raw_* never depends on the setting:
// changing the range needs no re-read, blame can always credit lines to
// their commit, and the window-based transforms (churn, ownership commit
// counts, co-change) apply history_since when they recompute for the commit.
//
// Mailmap facts (epic 46 FR-223): after the commits are read, one
// `git check-mailmap --stdin` maps every raw_author row (not only the ones
// this read touched, since .mailmap can change while old commits are not
// re-read) and the result is stored in mailmap_name / mailmap_email. A row
// that maps to itself gets NULL in both, so a repository without .mailmap
// leaves every row NULL. raw_author itself stays what the commit says
// (git log runs with --no-mailmap). If check-mailmap fails, the columns keep
// their previous values and the stage finishes with a warning saying why.
// git reads the working tree's .mailmap, not the analysed commit's (epic 46
// §8, accepted).
//
// The stage runner is synchronous (better-sqlite3 transactions can't span
// awaits), so git runs to completion via runGitSyncToFile before parsing
// starts. Writes are idempotent: authors are upserted by (name, email),
// commits by sha, and a commit's files are replaced wholesale, so re-reading
// a commit leaves exactly the same rows.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  runGitSync as defaultRunGitSync,
  runGitSyncToFile as defaultRunGitSyncToFile,
} from '../../shared/git/gitRunner.js';
import { GIT_LOG_FORMAT, createGitLogParser, readLinesSync } from '../history/gitLogParser.js';
import { historyWindowStart } from '../../shared/history/historyWindow.js';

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

/** Known tips checked for ancestry per run, newest analysed first. */
const MAX_KNOWN_TIPS = 50;

// Start of the history window: `months` calendar months (UTC) before
// `committedAt`, the day clamped to the target month's end (31 May − 3 months
// = 28 Feb). Null when `months` is null (full history) or the time is unknown.
// Shared with the renderer's period selects (TREND-007), so both agree on
// which periods fit inside raw_snapshot.history_since.
export { historyWindowStart };

/**
 * Known tips usable for an incremental read of `commitSha`: commits analysed
 * by an earlier run whose extract_history finished `done` (their ancestry is
 * complete in raw_commit), still in raw_commit, and ancestors of (or equal to)
 * `commitSha`. A tip git can't check (gone after a force-push and gc) is left
 * out.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{repoPath: string, commitSha: string, runGitSync: Function}} args
 * @returns {string[]}
 */
export function usableKnownTips(db, { repoPath, commitSha, runGitSync }) {
  const candidates = db
    .prepare(
      `SELECT r.commit_sha AS sha, MAX(r.id) AS lastRun
         FROM pipeline_run r
         JOIN pipeline_stage s ON s.run_id = r.id AND s.stage = 'extract_history' AND s.status = 'done'
         JOIN raw_commit c ON c.sha = r.commit_sha
        GROUP BY r.commit_sha
        ORDER BY lastRun DESC
        LIMIT ?`,
    )
    .all(MAX_KNOWN_TIPS)
    .map((r) => r.sha)
    .filter((sha) => SHA_RE.test(sha));
  if (candidates.includes(commitSha)) return [commitSha];
  const tips = [];
  for (const sha of candidates) {
    try {
      // Exit 0: ancestor. Exit 1 (not an ancestor) or any git error throws.
      runGitSync(['merge-base', '--is-ancestor', sha, commitSha], { cwd: repoPath, encoding: 'utf8' });
      tips.push(sha);
    } catch {
      // Rebased away, force-pushed over, or no longer in the repository.
    }
  }
  return tips;
}

/**
 * Builds the git log arguments for the analysed commit. `knownTips` bound the
 * read below: commits reachable from them are already in raw_commit.
 */
export function gitLogArgs(commitSha, knownTips = []) {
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
    ...knownTips.map((sha) => `^${sha}`),
    '--',
  ];
}

const splitParents = (text) => (text === '' ? [] : text.split(' '));

/** check-mailmap over every author is one short process; generous for huge author lists. */
const MAILMAP_TIMEOUT_MS = 5 * 60 * 1000;

// "Name <email>" as git check-mailmap prints it; an empty name prints "<email>".
const CONTACT_RE = /^(?:(.*) )?<([^<>]*)>$/;

/**
 * Refreshes raw_author.mailmap_name / mailmap_email for every row from one
 * `git check-mailmap --stdin` (FR-223). A row that maps to itself gets NULL in
 * both. Returns `{ updated, warning }`: rows whose stored values changed, and
 * a warning (null on success). On failure nothing is written, so the columns
 * keep their previous values.
 *
 * @param {import('better-sqlite3').Database} db
 * @param {{repoPath: string, runGitSync: Function}} args
 * @returns {{updated: number, warning: string|null}}
 */
export function refreshMailmap(db, { repoPath, runGitSync }) {
  const authors = db.prepare('SELECT id, name, email, mailmap_name, mailmap_email FROM raw_author ORDER BY id').all();
  if (authors.length === 0) return { updated: 0, warning: null };
  const fail = (detail) => ({
    updated: 0,
    warning: `Mailmap names not refreshed: git check-mailmap failed (${detail}). The previous names are kept.`,
  });

  let lines;
  try {
    const input = authors.map((a) => `${a.name} <${a.email}>\n`).join('');
    const { stdout } = runGitSync(['check-mailmap', '--stdin'], {
      cwd: repoPath,
      input,
      encoding: 'utf8',
      timeoutMs: MAILMAP_TIMEOUT_MS,
    });
    lines = String(stdout).split('\n');
    if (lines.at(-1) === '') lines.pop();
  } catch (err) {
    return fail((err?.stderr || err?.message || String(err)).trim());
  }
  if (lines.length !== authors.length) {
    return fail(`expected ${authors.length} contacts back, got ${lines.length}`);
  }

  const updates = [];
  for (let i = 0; i < authors.length; i++) {
    const a = authors[i];
    const m = CONTACT_RE.exec(lines[i].replace(/\r$/, ''));
    if (!m) return fail(`unreadable output line "${lines[i]}"`);
    const name = m[1] ?? '';
    const email = m[2];
    const self = name === a.name && email === a.email;
    const mailmapName = self ? null : name;
    const mailmapEmail = self ? null : email;
    if (mailmapName !== a.mailmap_name || mailmapEmail !== a.mailmap_email) {
      updates.push({ id: a.id, mailmapName, mailmapEmail });
    }
  }
  if (updates.length > 0) {
    const update = db.prepare('UPDATE raw_author SET mailmap_name = @mailmapName, mailmap_email = @mailmapEmail WHERE id = @id');
    db.transaction((rows) => {
      for (const r of rows) update.run(r);
    })(updates);
  }
  return { updated: updates.length, warning: null };
}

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
 * transactions. Returns `{ rowsWritten, stats, warning? }` (rows: authors +
 * commits + commit files written by this run; stats: `{ commitsRead,
 * incremental, mailmapUpdated }`, the commits parsed from git log, whether the
 * read was bounded by known tips and the raw_author rows whose mailmap facts
 * changed; warning: set when git check-mailmap failed), or `{ skipped: reason }`
 * when history can't be read.
 *
 * @param {{db: import('better-sqlite3').Database, repoPath: string, commitSha: string,
 *          isExcluded?: (path: string) => boolean, historyMonths?: number|null,
 *          progress?: (p: {done?: number, total?: number, unit?: string, message?: string}) => void}} ctx
 * @param {{runGitSync?: Function, runGitSyncToFile?: Function, batchSize?: number,
 *          chunkBytes?: number, tmpDir?: string}} [deps]
 * @returns {{rowsWritten: number, stats: {commitsRead: number, incremental: boolean, mailmapUpdated: number},
 *            warning?: string} | {skipped: string}}
 */
export function runExtractHistory(ctx, deps = {}) {
  const { db, repoPath, commitSha } = ctx;
  const progress = typeof ctx.progress === 'function' ? ctx.progress : () => {};
  const isExcluded = typeof ctx.isExcluded === 'function' ? ctx.isExcluded : () => false;
  const historyMonths = ctx.historyMonths ?? null;
  const runGitSync = deps.runGitSync ?? defaultRunGitSync;
  const runGitSyncToFile = deps.runGitSyncToFile ?? defaultRunGitSyncToFile;
  const batchSize = Math.max(1, deps.batchSize ?? DEFAULT_BATCH_SIZE);
  if (!SHA_RE.test(commitSha)) throw new Error(`extract_history: commitSha must be a full object sha (got ${commitSha})`);

  const setHistorySince = db.prepare('UPDATE raw_snapshot SET history_since = ? WHERE commit_sha = ?');
  // No history read means no window either.
  const skip = (reason) => {
    setHistorySince.run(null, commitSha);
    return { skipped: reason };
  };

  // 1. Shallow history check. Old git (< 2.15) echoes the flag back; only an
  //    explicit "true" counts as shallow.
  progress({ done: 0, total: null, unit: 'commits', message: 'Checking history' });
  let shallow;
  try {
    const { stdout } = runGitSync(['rev-parse', '--is-shallow-repository'], { cwd: repoPath, encoding: 'utf8' });
    shallow = String(stdout).trim() === 'true';
  } catch (err) {
    return skip(gitFailureReason(err));
  }
  if (shallow) return skip(SHALLOW_REASON);

  // 2. Known tips bound the read to commits not yet in raw_commit.
  const knownTips = usableKnownTips(db, { repoPath, commitSha, runGitSync });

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
    commitExists: db.prepare('SELECT 1 FROM raw_commit WHERE sha = ?'),
    commitTime: db.prepare('SELECT committed_at FROM raw_commit WHERE sha = ?'),
    snapshotTime: db.prepare('SELECT committed_at FROM raw_snapshot WHERE commit_sha = ?'),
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

  const tmp = fs.mkdtempSync(path.join(deps.tmpDir ?? os.tmpdir(), 'insight-history-'));
  const logFile = path.join(tmp, 'log.txt');
  let commitRows = 0;
  let fileRows = 0;
  let total = null;

  /**
   * One git log read of the commits reachable from the analysed commit but not
   * from `tips`, parsed line by line and written in batches. Returns
   * `{ parsed, dropped, parents }`, or `{ skipped }` when git log fails.
   */
  const read = (tips) => {
    const bounds = tips.map((t) => `^${t}`);
    // Commit count, for the progress bar only; a failure just means no total.
    total = null;
    try {
      const { stdout } = runGitSync(['rev-list', '--count', commitSha, ...bounds], { cwd: repoPath, encoding: 'utf8' });
      const n = Number.parseInt(String(stdout).trim(), 10);
      total = Number.isFinite(n) ? n : null;
    } catch {
      total = null;
    }

    progress({ done: 0, total, unit: 'commits', message: 'Reading git history' });
    try {
      runGitSyncToFile(gitLogArgs(commitSha, tips), { cwd: repoPath, file: logFile, timeoutMs: LOG_TIMEOUT_MS });
    } catch (err) {
      return { skipped: gitFailureReason(err) };
    }

    let batch = [];
    let parsed = 0;
    const parents = new Set();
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
      parsed++;
      if (commit.files.length > 0) {
        const files = commit.files.filter((f) => !isExcluded(f.path));
        if (files.length === 0) {
          dropped.set(commit.sha, splitParents(commit.parentShas));
          return;
        }
        commit = { ...commit, files };
      }
      for (const p of splitParents(commit.parentShas)) parents.add(p);
      batch.push(commit);
      if (batch.length >= batchSize) flush();
    });
    readLinesSync(logFile, (line) => parser.push(line), deps.chunkBytes ? { chunkBytes: deps.chunkBytes } : undefined);
    parser.end();
    flush();
    return { parsed, dropped, parents };
  };

  try {
    // 3. git log into a temp file, bounded by the known tips.
    let incremental = knownTips.length > 0;
    let result = read(knownTips);
    if (result.skipped) return skip(result.skipped);

    // An incremental read must connect to what is already stored: a parent
    // neither in raw_commit nor dropped by this read is a gap, so read the
    // full history instead (idempotent writes make the re-read safe).
    const gap = (r) => [...r.parents].some((p) => !r.dropped.has(p) && q.commitExists.get(p) === undefined);
    if (incremental && gap(result)) {
      incremental = false;
      commitRows = 0;
      fileRows = 0;
      result = read([]);
      if (result.skipped) return skip(result.skipped);
    }

    if (result.dropped.size > 0) {
      progress({ done: commitRows, total, unit: 'commits', message: 'Linking history across excluded commits' });
      relinkParents(db, result.dropped);
    }

    // 4. History window (FR-092), measured back from the analysed commit.
    const headTime = q.commitTime.pluck().get(commitSha) ?? q.snapshotTime.pluck().get(commitSha) ?? null;
    setHistorySince.run(historyWindowStart(headTime, historyMonths), commitSha);

    // 5. Mailmap facts (FR-223) for every raw_author row, on every run.
    progress({ done: commitRows, total, unit: 'commits', message: 'Reading .mailmap' });
    const mailmap = refreshMailmap(db, { repoPath, runGitSync });

    progress({ done: commitRows, total: total ?? commitRows, unit: 'commits', message: `Processed ${commitRows} commits` });
    return {
      rowsWritten: authorIds.size + commitRows + fileRows,
      stats: { commitsRead: result.parsed, incremental, mailmapUpdated: mailmap.updated },
      ...(mailmap.warning ? { warning: mailmap.warning } : {}),
    };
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
