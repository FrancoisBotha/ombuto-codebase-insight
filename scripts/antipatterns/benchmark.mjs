#!/usr/bin/env node
// Anti-pattern timing benchmark (XLAP-032, epic 41 NFR-073).
//
//   node scripts/antipatterns/benchmark.mjs <repo> [--runs 3] [--json]
//
// Runs the Extract files stage headless on the repo's HEAD into a throw-away
// insight.db (deleted afterwards; nothing is written to the repo or the app's
// data folder), `--runs` times, each from an empty database so every blob is
// parsed and matched. Every call to the anti-pattern engine (matchBlob: text
// hints, the concept adapters, the rule predicates and inline suppression) is
// timed, and the stage itself is timed around runExtractFiles. Per run it
// reports:
//
//   share   engine time ÷ Extract files time: the adapters + rules as a share
//           of Extract files (the figure recorded in the epic §13);
//   added   engine time ÷ (Extract files time − engine time): what the
//           adapters + rules add to Extract files without them.
//
// NFR-073 holds when the median `added` (and so `share`) is ≤ 10 %. The
// result reflects the rules the shipped catalogue has at the time; re-run it
// when rules are added. Exits 1 when NFR-073 does not hold.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';
import { openInsightDb, repoId } from '../../src/shared/db/insightDb.js';
import { runPipeline } from '../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../src/worker/stages/extractFiles.js';
import { ensureGrammarsLoaded } from '../../src/worker/parse/grammarLoader.js';
import { matchBlob } from '../../src/shared/antipatterns/engine.js';
import { loadAntipatternCatalogue } from '../../src/shared/antipatterns/catalogue.js';

/** NFR-073: adapters + rules add at most 10 % to Extract files. */
export const NFR_073_LIMIT = 0.1;

const USAGE = 'usage: node scripts/antipatterns/benchmark.mjs <repo> [--runs 3] [--json]';

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  if (!s.length) return null;
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** One Extract files run into a fresh throw-away database, with the engine timed. */
function measureOnce({ dir, head, catalogue, grammars }) {
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-bench-db-'));
  let db = null;
  const t = { engineMs: 0, engineCalls: 0, matches: 0, extractMs: 0 };
  const timedEngine = (args) => {
    const t0 = performance.now();
    try {
      const rows = matchBlob(args);
      t.matches += rows.length;
      return rows;
    } finally {
      t.engineMs += performance.now() - t0;
      t.engineCalls++;
    }
  };
  try {
    db = openInsightDb(dir, { userDataPath: dbDir });
    const out = runPipeline({
      db,
      stages: [
        {
          id: 'extract_files',
          label: 'Extract files',
          run: (ctx) => {
            const t0 = performance.now();
            try {
              return runExtractFiles(ctx, { grammars: grammars ?? undefined, antipatternCatalogue: catalogue, matchAntipatterns: timedEngine });
            } finally {
              t.extractMs = performance.now() - t0;
            }
          },
        },
      ],
      post: () => {},
      startRun: { repoPath: dir, repoId: repoId(dir), headSha: head, branch: null },
      retention: false,
    });
    if (out.status !== 'done') throw new Error(`benchmark: Extract files did not finish on ${dir}: ${out.error ?? out.status}`);
    const files = db.prepare('SELECT count(*) AS n FROM raw_tree_entry WHERE commit_sha = ?').get(head).n;
    return {
      ...t,
      files,
      share: t.extractMs > 0 ? t.engineMs / t.extractMs : 0,
      added: t.extractMs > t.engineMs ? t.engineMs / (t.extractMs - t.engineMs) : Infinity,
      dbDir,
    };
  } finally {
    db?.close();
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
}

/**
 * Measures the adapters + rules as a share of Extract files on one repo.
 *
 * @param {{repoPath: string, runs?: number, catalogue?: object|null, grammars?: object|null}} opts
 * @returns {Promise<{repo: string, head: string, files: number, rules: string[],
 *   runs: Array<{extractMs: number, engineMs: number, engineCalls: number, matches: number, files: number,
 *                share: number, added: number, dbDir: string}>,
 *   median: {extractMs: number, engineMs: number, share: number, added: number}, limit: number, pass: boolean}>}
 */
export async function measureExtract({ repoPath, runs = 3, catalogue = null, grammars = null }) {
  const dir = path.resolve(repoPath);
  if (!fs.existsSync(dir)) throw new Error(`benchmark: no such repository ${dir}`);
  const n = Math.max(1, Math.floor(Number(runs) || 1));
  const head = git(dir, ['rev-parse', 'HEAD']).trim();
  const cat = catalogue ?? loadAntipatternCatalogue();
  if (!grammars) await ensureGrammarsLoaded();
  const results = [];
  for (let i = 0; i < n; i++) results.push(measureOnce({ dir, head, catalogue: cat, grammars }));
  const med = {
    extractMs: median(results.map((r) => r.extractMs)),
    engineMs: median(results.map((r) => r.engineMs)),
    share: median(results.map((r) => r.share)),
    added: median(results.map((r) => r.added)),
  };
  return {
    repo: dir,
    head,
    files: results[0].files,
    rules: cat.rules.map((r) => r.id),
    runs: results,
    median: med,
    limit: NFR_073_LIMIT,
    pass: med.added <= NFR_073_LIMIT,
  };
}

const pct = (x) => (Number.isFinite(x) ? `${(x * 100).toFixed(1)} %` : 'n/a');
const ms = (x) => `${(x / 1000).toFixed(2)} s`;

/** The benchmark as plain text. */
export function formatBenchmark(result) {
  const lines = [
    `Anti-pattern adapters + rules on ${path.basename(result.repo)} @ ${result.head.slice(0, 9)} (${result.files} files, ${result.rules.length} rules: ${result.rules.join(', ') || 'none'})`,
    '',
    'run  Extract files  adapters + rules  blobs matched  matches  share of Extract files  added',
  ];
  result.runs.forEach((r, i) => {
    lines.push(
      `${String(i + 1).padEnd(4)} ${ms(r.extractMs).padStart(13)}  ${ms(r.engineMs).padStart(16)}  ${String(r.engineCalls).padStart(13)}  ${String(r.matches).padStart(7)}  ${pct(r.share).padStart(22)}  ${pct(r.added).padStart(6)}`,
    );
  });
  lines.push(
    '',
    `Median: share of Extract files ${pct(result.median.share)}, added ${pct(result.median.added)}.`,
    `NFR-073 (≤ ${pct(result.limit)} added): ${result.pass ? 'PASS' : 'FAIL'}.`,
  );
  return `${lines.join('\n')}\n`;
}

function parseArgs(argv) {
  const opts = { repos: [], runs: 3, json: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--runs': opts.runs = Number(argv[++i]); break;
      case '--json': opts.json = true; break;
      case '--help':
      case '-h': opts.help = true; break;
      default:
        if (a.startsWith('--')) throw new Error(`unknown option ${a}`);
        opts.repos.push(a);
    }
  }
  return opts;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(USAGE);
    return 0;
  }
  if (opts.repos.length !== 1) {
    console.error(USAGE);
    return 2;
  }
  const result = await measureExtract({ repoPath: opts.repos[0], runs: opts.runs });
  process.stdout.write(opts.json ? `${JSON.stringify(result, null, 2)}\n` : formatBenchmark(result));
  return result.pass ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(1);
    },
  );
}
