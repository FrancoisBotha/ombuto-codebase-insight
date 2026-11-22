#!/usr/bin/env node
// Measures epic 32 NFR-063 (PIPE-007): on a repo of about 3,000 files, a
// re-run with AI enrichment and Embed code switched off for the repo takes no
// longer than the same run without those stages, plus 5%; carrying
// commit-keyed results forward adds under 2 seconds.
//
// Works on a real git repository, read-only: the pipeline reads git objects
// and writes only to throw-away insight.db files in the OS temp dir.
//
//   1. Analyses commit A (B~pull) once with the full registered pipeline
//      (STAGES, no online lookups) into a template database, then marks A's
//      AI enrichment as having run and gives every module at A a summary, so
//      the switched-off re-run has real ai_module_summary rows to carry
//      forward.
//   2. For each round, copies the template and times the re-run of B:
//      - baseline:  STAGES without ai_enrichment and embed_code (the same run
//                   without those stages);
//      - switched:  every STAGES entry, Module summaries and Semantic search on
//                   in Settings, and the repo switches ai_enrichment and
//                   embed_code off (skipped with "Off for this repo",
//                   summaries carried forward).
//      Rounds alternate which variant goes first. NFR-063 compares medians.
//   3. Checks the switched run skipped both stages with "Off for this repo",
//      carried the summaries to B and left A's summaries untouched.
//
// Grammar loading is timed separately: the app's worker loads grammars once
// at start-up, not per run.
//
// Usage:
//   node scripts/bench-stage-switches.mjs <repoPath> [--pull 5] [--rounds 3] [--head <sha>] [--exclude <pattern>]...
//
// Results are recorded in the PIPE-007 ticket notes (NFR-063).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WORKER_MSG } from '../src/shared/ipcChannels.js';
import { openInsightDb, repoId } from '../src/shared/db/insightDb.js';
import { runPipeline } from '../src/worker/stageRunner.js';
import { STAGES } from '../src/worker/stages/index.js';
import { ensureGrammarsLoaded } from '../src/worker/parse/grammarLoader.js';
import { OFF_FOR_REPO_REASON } from '../src/shared/pipeline/stageSwitches.js';

const NFR_063_MAX_RATIO = 1.05;
const CARRY_MAX_MS = 2000;
const SLOW = ['ai_enrichment', 'embed_code'];

function parseArgs(argv) {
  const out = { repo: null, pull: 5, rounds: 3, head: 'HEAD', exclusions: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pull') out.pull = Number.parseInt(argv[++i], 10);
    else if (a === '--rounds') out.rounds = Number.parseInt(argv[++i], 10);
    else if (a === '--head') out.head = argv[++i];
    else if (a === '--exclude') out.exclusions.push(argv[++i]);
    else if (!out.repo) out.repo = a;
    else throw new Error(`bench: unexpected argument ${a}`);
  }
  if (!out.repo) throw new Error('usage: node scripts/bench-stage-switches.mjs <repoPath> [--pull 5] [--rounds 3] [--head <sha>] [--exclude <pattern>]...');
  return out;
}

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};

function cpuName() {
  const cpus = os.cpus();
  return `${cpus[0]?.model?.trim() ?? 'unknown CPU'} (${cpus.length} logical cores)`;
}

/** One pipeline run of `sha`; returns wall-clock ms, per-stage ms and the runner's result. */
function analyse(repoPath, userDataPath, { sha, committedAt, stages, exclusions, extra = {} }) {
  const stageMs = {};
  const db = openInsightDb(repoPath, { userDataPath });
  try {
    const t = performance.now();
    const result = runPipeline({
      db,
      stages,
      post: (msg) => {
        if (msg.type === WORKER_MSG.STAGE_COMPLETED) stageMs[msg.stage] = msg.durationMs;
      },
      startRun: {
        repoPath,
        repoId: repoId(repoPath),
        headSha: sha,
        branch: 'main',
        committedAt,
        exclusions,
        onlineLookups: false,
        moduleSummaries: false,
        ...extra,
      },
    });
    if (result && typeof result.then === 'function') throw new Error('bench: the run went async (AI enrichment and Embed code must not run)');
    const ms = Math.round(performance.now() - t);
    if (result.status !== 'done') throw new Error(`bench: run for ${sha} ${result.status}: ${result.error}`);
    const files = db.prepare('SELECT count(*) AS n FROM raw_tree_entry WHERE commit_sha = ?').get(sha).n;
    return { ms, stageMs, result, files };
  } finally {
    db.close();
  }
}

/** Gives every module at `sha` a summary and records AI enrichment as having run there. */
function seedSummaries(repoPath, userDataPath, sha) {
  const db = openInsightDb(repoPath, { userDataPath });
  try {
    return db.transaction(() => {
      const run = db.prepare('SELECT id, stage_switches FROM pipeline_run WHERE commit_sha = ? ORDER BY id DESC LIMIT 1').get(sha);
      const switches = JSON.parse(run.stage_switches || '{}');
      switches.ai_enrichment = { state: 'ran', fromCommit: null };
      db.prepare('UPDATE pipeline_run SET stage_switches = ? WHERE id = ?').run(JSON.stringify(switches), run.id);
      db.prepare("UPDATE pipeline_stage SET status = 'done', error = NULL, rows_written = 0 WHERE run_id = ? AND stage = 'ai_enrichment'").run(run.id);
      const body = 'Bench summary. '.repeat(40);
      const info = db
        .prepare(
          `INSERT INTO ai_module_summary (commit_sha, module_path, provider, model, created_at, summary_md)
           SELECT commit_sha, module_path, 'bench', 'bench', ?, ? FROM metric_module WHERE commit_sha = ?`,
        )
        .run(Math.floor(Date.now() / 1000), body, sha);
      return info.changes;
    })();
  } finally {
    db.close();
  }
}

function summaryCount(repoPath, userDataPath, sha) {
  const db = openInsightDb(repoPath, { userDataPath });
  try {
    return db.prepare('SELECT count(*) AS n FROM ai_module_summary WHERE commit_sha = ?').get(sha).n;
  } finally {
    db.close();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const repoPath = path.resolve(args.repo);
  const shaB = git(repoPath, ['rev-parse', args.head]);
  const shaA = git(repoPath, ['rev-parse', `${shaB}~${args.pull}`]);
  const committedA = Number(git(repoPath, ['show', '-s', '--format=%ct', shaA]));
  const committedB = Number(git(repoPath, ['show', '-s', '--format=%ct', shaB]));
  const changedFiles = git(repoPath, ['diff', '--name-only', shaA, shaB]).split('\n').filter(Boolean).length;
  const trackedFiles = git(repoPath, ['ls-tree', '-r', '--name-only', shaB]).split('\n').filter(Boolean).length;

  const t0 = performance.now();
  const grammars = await ensureGrammarsLoaded();
  const grammarLoadMs = Math.round(performance.now() - t0);
  const loadErrors = grammars.errors();
  if (Object.keys(loadErrors).length) console.error('grammar load errors:', loadErrors);

  const temps = [];
  const tempDir = (tag) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `insight-bench-switches-${tag}-`));
    temps.push(d);
    return d;
  };
  try {
    const template = tempDir('template');
    const firstA = analyse(repoPath, template, { sha: shaA, committedAt: committedA, stages: STAGES, exclusions: args.exclusions });
    const seeded = seedSummaries(repoPath, template, shaA);

    const baselineStages = STAGES.filter((s) => !SLOW.includes(s.id));
    const variants = {
      baseline: { stages: baselineStages, extra: {} },
      switched: {
        stages: STAGES,
        extra: {
          moduleSummaries: true,
          semanticSearch: true,
          embeddingModel: { id: 'bench-model', dimensions: 384 },
          stages: { ai_enrichment: false, embed_code: false },
        },
      },
    };

    const runs = { baseline: [], switched: [] };
    let check = null;
    for (let r = 0; r < args.rounds; r++) {
      const order = r % 2 === 0 ? ['baseline', 'switched'] : ['switched', 'baseline'];
      for (const name of order) {
        const dir = tempDir(name);
        fs.cpSync(template, dir, { recursive: true });
        const v = variants[name];
        const out = analyse(repoPath, dir, { sha: shaB, committedAt: committedB, stages: v.stages, exclusions: args.exclusions, extra: v.extra });
        runs[name].push({ ms: out.ms, stageMs: out.stageMs, files: out.files, carryForward: out.result.carryForward ?? null });
        if (name === 'switched' && !check) {
          const st = Object.fromEntries(out.result.stages.map((s) => [s.stage, s.status]));
          const db = openInsightDb(repoPath, { userDataPath: dir });
          let reasons;
          try {
            reasons = Object.fromEntries(
              db.prepare('SELECT stage, error FROM pipeline_stage WHERE run_id = ?').all(out.result.runId).map((s) => [s.stage, s.error]),
            );
          } finally {
            db.close();
          }
          check = {
            skippedOffForRepo: SLOW.every((id) => st[id] === 'skipped' && reasons[id] === OFF_FOR_REPO_REASON),
            summariesAtA: summaryCount(repoPath, dir, shaA),
            summariesCarriedToB: summaryCount(repoPath, dir, shaB),
            stageSwitches: out.result.stageSwitches,
          };
        }
      }
    }

    const baseMs = median(runs.baseline.map((x) => x.ms));
    const switchedMs = median(runs.switched.map((x) => x.ms));
    const ratio = switchedMs / baseMs;
    const carryMs = Math.max(...runs.switched.map((x) => x.carryForward?.durationMs ?? 0));
    console.log(
      JSON.stringify(
        {
          repo: repoPath,
          trackedFilesAtB: trackedFiles,
          analysedFilesAtB: runs.baseline[0]?.files ?? null,
          exclusions: args.exclusions,
          commitA: shaA,
          commitB: shaB,
          pullCommits: args.pull,
          changedFiles,
          grammarLoadMs,
          firstAnalysisOfA: { ms: firstA.ms, files: firstA.files, stageMs: firstA.stageMs },
          summariesSeededAtA: seeded,
          baselineRunsMs: runs.baseline.map((x) => x.ms),
          switchedRunsMs: runs.switched.map((x) => x.ms),
          carryForwardMs: runs.switched.map((x) => x.carryForward?.durationMs ?? null),
          baselineStageMs: runs.baseline[0]?.stageMs,
          switchedStageMs: runs.switched[0]?.stageMs,
          check: {
            ...check,
            summariesUntouchedAtA: check?.summariesAtA === seeded,
            summariesCarried: check?.summariesCarriedToB > 0,
          },
          nfr063: {
            baselineMedianMs: baseMs,
            switchedMedianMs: switchedMs,
            ratio: Number(ratio.toFixed(3)),
            baselineMinMs: Math.min(...runs.baseline.map((x) => x.ms)),
            switchedMinMs: Math.min(...runs.switched.map((x) => x.ms)),
            minRatio: Number((Math.min(...runs.switched.map((x) => x.ms)) / Math.min(...runs.baseline.map((x) => x.ms))).toFixed(3)),
            maxRatio: NFR_063_MAX_RATIO,
            met: ratio <= NFR_063_MAX_RATIO,
            carryForwardMaxMs: carryMs,
            carryForwardMet: carryMs < CARRY_MAX_MS,
          },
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
    for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
