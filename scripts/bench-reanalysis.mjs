#!/usr/bin/env node
// Measures incremental re-analysis (epic 14 NFR-023: re-analysis after a pull
// that changes 50 files on a ~100k-line repo completes within 10 seconds on a
// typical laptop) (TREND-004).
//
// Builds a synthetic git repository in the OS temp dir from the parser
// fixtures in tests/fixtures/parse/ (all nine languages, every copy made
// unique so git stores a distinct blob per file), with a short history of
// small commits behind it (commit A). It analyses A with the full registered
// pipeline (STAGES, no online lookups) into a throw-away insight.db, then
// commits B, which edits `changedFiles` files (a changed line and an added
// line each), and times the re-analysis of B into the same database: that is
// the NFR-023 number. For comparison it also times a full run of B into a
// second, empty database. Repo and databases are deleted afterwards.
//
// Grammar loading is timed separately: the app's worker loads grammars once
// at start-up, not per run.
//
// Usage:
//   node scripts/bench-reanalysis.mjs                  # ~100k lines, 50 changed files, 40 history commits
//   node scripts/bench-reanalysis.mjs 100000 50 40     # target lines, changed files, history commits
//
// Results are recorded in docs/Epics/epic_14_FAST_REANALYSIS_AND_TRENDS.md
// (NFR-023).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKER_MSG } from '../src/shared/ipcChannels.js';
import { openInsightDb, repoId } from '../src/shared/db/insightDb.js';
import { runPipeline } from '../src/worker/stageRunner.js';
import { STAGES } from '../src/worker/stages/index.js';
import { ensureGrammarsLoaded } from '../src/worker/parse/grammarLoader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'parse');
const NFR_023_SECONDS = 10;

const FIXTURE_FILES = [
  ['sample.ts', 'src/ts', '//'],
  ['sample.js', 'src/js', '//'],
  ['sample.tsx', 'src/tsx', '//'],
  ['sample.py', 'src/py', '#'],
  ['sample.java', 'src/java', '//'],
  ['sample.cs', 'src/cs', '//'],
  ['sample.go', 'src/go', '//'],
  ['sample.rs', 'src/rs', '//'],
  ['sample.sql', 'db', '--'],
];

const targetLines = Number.parseInt(process.argv[2] ?? '100000', 10);
const changedFiles = Number.parseInt(process.argv[3] ?? '50', 10);
const historyCommits = Number.parseInt(process.argv[4] ?? '40', 10);

const AUTHORS = [
  { name: 'Ann Author', email: 'ann@example.com' },
  { name: 'Bob Builder', email: 'bob@example.com' },
  { name: 'Cy Coder', email: 'cy@example.com' },
];
const T0 = Math.floor(Date.now() / 1000) - 400 * 86400;

function git(cwd, args, { who = AUTHORS[0], time = T0 } = {}) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: who.name,
      GIT_AUTHOR_EMAIL: who.email,
      GIT_AUTHOR_DATE: `${time} +0000`,
      GIT_COMMITTER_NAME: who.name,
      GIT_COMMITTER_EMAIL: who.email,
      GIT_COMMITTER_DATE: `${time} +0000`,
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
}

function commitAll(dir, message, who, time) {
  git(dir, ['add', '-A'], { who, time });
  git(dir, ['commit', '-q', '-m', message], { who, time });
  return git(dir, ['rev-parse', 'HEAD']);
}

/** Appends a line to `rel` (keeps it parseable: a comment in the file's language). */
function touch(dir, file, line) {
  fs.appendFileSync(path.join(dir, file.rel), `${file.comment} ${line}\n`);
}

/** Changes one existing line and adds one: a realistic small edit that changes the blob. */
function edit(dir, file, tag) {
  const abs = path.join(dir, file.rel);
  const text = fs.readFileSync(abs, 'utf8');
  fs.writeFileSync(abs, `${file.comment} edited ${tag}\n${text.replace(/ copy (\d+)\n$/, ` copy $1 (${tag})\n`)}`);
}

function buildRepo(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-bench-reanalysis-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  const sources = FIXTURE_FILES.map(([file, folder, comment]) => ({
    text: fs.readFileSync(path.join(FIXTURES, file), 'utf8'),
    ext: path.extname(file),
    base: path.basename(file, path.extname(file)),
    folder,
    comment,
  }));
  const perLanguage = Math.ceil(lines / sources.length);
  const files = [];
  let total = 0;
  for (const s of sources) {
    const copies = Math.ceil(perLanguage / (s.text.split('\n').length - 1));
    for (let i = 0; i < copies; i++) {
      // Spread copies over sub-folders so the module graph has some shape.
      const rel = `${s.folder}/m${i % 8}/${s.base}_${i}${s.ext}`;
      const text = `${s.text}${s.comment} copy ${i}\n`;
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), text);
      total += text.split('\n').length - 1;
      files.push({ rel, comment: s.comment });
    }
  }
  let time = T0;
  commitAll(dir, 'Initial import', AUTHORS[0], time);

  // A short history of small commits, so history, blame, churn, co-change and
  // ownership have something to read.
  for (let c = 0; c < historyCommits; c++) {
    time += 7 * 86400;
    for (let k = 0; k < 5; k++) touch(dir, files[(c * 37 + k * 101) % files.length], `history ${c}.${k}`);
    commitAll(dir, `History commit ${c}`, AUTHORS[(c % (AUTHORS.length - 1)) + 1], time);
  }
  const shaA = git(dir, ['rev-parse', 'HEAD']);
  const committedA = time;

  // Commit B: the "pull" — `changedFiles` files edited, spread over every language.
  const step = Math.max(1, Math.floor(files.length / changedFiles));
  for (let n = 0; n < changedFiles; n++) edit(dir, files[(n * step + 3) % files.length], `pull ${n}`);
  time += 86400;
  const shaB = commitAll(dir, `Pull: ${changedFiles} files changed`, AUTHORS[1], time);
  const changed = git(dir, ['diff', '--name-only', shaA, shaB]).split('\n').filter(Boolean).length;

  return { dir, total, fileCount: files.length, shaA, committedA, shaB, committedB: time, changed };
}

/** Runs the full registered pipeline for one commit; returns wall-clock ms and per-stage ms. */
function analyse(repoPath, userDataPath, headSha, committedAt) {
  const stageMs = {};
  const db = openInsightDb(repoPath, { userDataPath });
  try {
    const t = performance.now();
    const result = runPipeline({
      db,
      stages: STAGES,
      post: (msg) => {
        if (msg.type === WORKER_MSG.STAGE_COMPLETED) stageMs[msg.stage] = msg.durationMs;
      },
      startRun: {
        repoPath,
        repoId: repoId(repoPath),
        headSha,
        branch: 'main',
        committedAt,
        exclusions: [],
        onlineLookups: false,
        moduleSummaries: false,
      },
    });
    if (result && typeof result.then === 'function') throw new Error('bench: the run went async (AI enrichment should be off)');
    const ms = performance.now() - t;
    if (result.status !== 'done') throw new Error(`bench: run for ${headSha} ${result.status}: ${result.error}`);
    return {
      ms: Math.round(ms),
      stageMs,
      stages: result.stages.map((s) => `${s.stage}:${s.status}`),
      lines: db
        .prepare('SELECT coalesce(sum(b.line_count), 0) AS n FROM raw_tree_entry t JOIN raw_blob b USING (blob_sha) WHERE t.commit_sha = ?')
        .get(headSha).n,
    };
  } finally {
    db.close();
  }
}

function cpuName() {
  const cpus = os.cpus();
  return `${cpus[0]?.model?.trim() ?? 'unknown CPU'} (${cpus.length} logical cores)`;
}

async function main() {
  const t0 = performance.now();
  const grammars = await ensureGrammarsLoaded();
  const grammarLoadMs = Math.round(performance.now() - t0);
  const loadErrors = grammars.errors();
  if (Object.keys(loadErrors).length) console.error('grammar load errors:', loadErrors);

  const tb = performance.now();
  const repo = buildRepo(targetLines);
  const buildRepoMs = Math.round(performance.now() - tb);
  const incrementalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-bench-reanalysis-incr-'));
  const fullDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-bench-reanalysis-full-'));
  try {
    const firstA = analyse(repo.dir, incrementalDir, repo.shaA, repo.committedA);
    const reanalyseB = analyse(repo.dir, incrementalDir, repo.shaB, repo.committedB);
    const fullB = analyse(repo.dir, fullDir, repo.shaB, repo.committedB);
    const seconds = reanalyseB.ms / 1000;
    console.log(
      JSON.stringify(
        {
          repo: 'synthetic',
          files: repo.fileCount,
          lines: reanalyseB.lines,
          historyCommits: historyCommits + 1,
          changedFiles: repo.changed,
          buildRepoMs,
          grammarLoadMs,
          firstAnalysisOfA: firstA,
          reanalysisOfB: reanalyseB,
          fullAnalysisOfB: fullB,
          nfr023: { targetSeconds: NFR_023_SECONDS, seconds: Number(seconds.toFixed(2)), met: seconds <= NFR_023_SECONDS },
          machine: {
            cpu: cpuName(),
            memoryGb: Math.round(os.totalmem() / 1024 ** 3),
            platform: `${os.platform()} ${os.release()} ${os.arch()}`,
            node: process.version,
          },
        },
        null,
        2,
      ),
    );
  } finally {
    for (const d of [incrementalDir, fullDir, repo.dir]) fs.rmSync(d, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
