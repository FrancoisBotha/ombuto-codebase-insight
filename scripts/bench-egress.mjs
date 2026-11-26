#!/usr/bin/env node
// Measures epic 35 NFR-067 (EGRS-009): on a repo of about 3,000 files,
// destination extraction and the egress metrics add no more than 10% to the
// Extract files and Transform stage times.
//
// Works on a real git repository, read-only: the pipeline reads git objects
// and writes only to throw-away insight.db files in the OS temp dir.
//
// Each round runs a full first analysis of the commit twice, once per
// variant, into a fresh database (rounds alternate which variant goes first):
//   - with:    the pipeline as shipped;
//   - without: the same pipeline with egress switched off: Extract files
//              stores no raw_egress_literal rows and Transform skips the
//              egress inventory (writeEgress). The switch is a module load
//              hook used only by this script (registerHooks below), so the
//              shipped code has no bench flag.
// It compares the medians of the Extract files and Transform stage times, and
// also reports the egress work timed directly inside the "with" run
// (extractEgressLiterals summed over the blobs; writeEgress re-run on the
// finished database) as a cross-check.
//
// The sync stages run (AI enrichment and Embed code are left out: they are
// async, optional and unaffected). Grammar loading is timed separately: the
// app's worker loads grammars once at start-up, not per run.
//
// Usage:
//   node scripts/bench-egress.mjs <repoPath> [--rounds 3] [--head <sha>] [--exclude <pattern>]...
//
// Results are recorded in the EGRS-009 ticket notes (NFR-067).
import { registerHooks } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// --- the bench-only egress switch ----------------------------------------------
// Prepends `if (globalThis.__benchNoEgress) return …;` to the two egress entry
// points as their modules load.
const SWITCHES = [
  { file: '/src/worker/egress/literals.js', head: 'export function extractEgressLiterals({ text, paths = [] }) {', ret: '[]' },
  { file: '/src/worker/transform/egress.js', head: 'export function writeEgress(db, options) {', ret: '0' },
];
const patched = new Set();
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    const sw = SWITCHES.find((s) => url.replaceAll('\\', '/').endsWith(s.file));
    if (!sw) return result;
    const source = String(result.source);
    if (!source.includes(sw.head)) throw new Error(`bench: ${sw.file} no longer starts with "${sw.head}"; update scripts/bench-egress.mjs`);
    patched.add(sw.file);
    return { ...result, source: source.replace(sw.head, `${sw.head} if (globalThis.__benchNoEgress) return ${sw.ret};`) };
  },
});

const { WORKER_MSG } = await import('../src/shared/ipcChannels.js');
const { openInsightDb, repoId } = await import('../src/shared/db/insightDb.js');
const { runPipeline } = await import('../src/worker/stageRunner.js');
const { STAGES } = await import('../src/worker/stages/index.js');
const { runExtractFiles } = await import('../src/worker/stages/extractFiles.js');
const { extractEgressLiterals } = await import('../src/worker/egress/literals.js');
const { writeEgress } = await import('../src/worker/transform/egress.js');
const { ensureGrammarsLoaded } = await import('../src/worker/parse/grammarLoader.js');

const NFR_067_MAX_RATIO = 1.1;
const ASYNC = ['ai_enrichment', 'embed_code'];
const TIMED = ['extract_files', 'transform'];

function parseArgs(argv) {
  const out = { repo: null, rounds: 3, head: 'HEAD', exclusions: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rounds') out.rounds = Number.parseInt(argv[++i], 10);
    else if (a === '--head') out.head = argv[++i];
    else if (a === '--exclude') out.exclusions.push(argv[++i]);
    else if (!out.repo) out.repo = a;
    else throw new Error(`bench: unexpected argument ${a}`);
  }
  if (!out.repo) throw new Error('usage: node scripts/bench-egress.mjs <repoPath> [--rounds 3] [--head <sha>] [--exclude <pattern>]...');
  return out;
}

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).trim();
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2);
};
const ratio = (a, b) => Number((a / b).toFixed(3));

function cpuName() {
  const cpus = os.cpus();
  return `${cpus[0]?.model?.trim() ?? 'unknown CPU'} (${cpus.length} logical cores)`;
}

/** A first analysis of `sha` into a fresh database; per-stage ms plus the egress work timed inside it. */
function analyse(repoPath, userDataPath, { sha, committedAt, exclusions, egress }) {
  globalThis.__benchNoEgress = !egress;
  let literalMs = 0;
  let literalRows = 0;
  const timedLiterals = (input) => {
    const t = performance.now();
    const rows = extractEgressLiterals(input);
    literalMs += performance.now() - t;
    literalRows += rows.length;
    return rows;
  };
  const stages = STAGES.filter((s) => !ASYNC.includes(s.id)).map((s) =>
    s.id === 'extract_files' ? { ...s, run: (ctx) => runExtractFiles(ctx, { extractEgressLiterals: timedLiterals }) } : s,
  );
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
      },
    });
    if (result && typeof result.then === 'function') throw new Error('bench: the run went async');
    const ms = Math.round(performance.now() - t);
    if (result.status !== 'done') throw new Error(`bench: run for ${sha} ${result.status}: ${result.error}`);
    const count = (table) => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
    const out = {
      ms,
      stageMs,
      files: db.prepare('SELECT count(*) AS n FROM raw_tree_entry WHERE commit_sha = ?').get(sha).n,
      rows: {
        raw_egress_literal: count('raw_egress_literal'),
        metric_egress_site: count('metric_egress_site'),
        metric_egress_destination: count('metric_egress_destination'),
        metric_egress_declared: count('metric_egress_declared'),
      },
    };
    if (egress) {
      // writeEgress on its own, on the finished database (it replaces the commit's rows).
      const t2 = performance.now();
      writeEgress(db, { commitSha: sha });
      out.direct = { extractLiteralsMs: Math.round(literalMs), literalRows, writeEgressMs: Math.round(performance.now() - t2) };
    }
    return out;
  } finally {
    db.close();
    globalThis.__benchNoEgress = false;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const repoPath = path.resolve(args.repo);
  const sha = git(repoPath, ['rev-parse', args.head]);
  const committedAt = Number(git(repoPath, ['show', '-s', '--format=%ct', sha]));
  const trackedFiles = git(repoPath, ['ls-tree', '-r', '--name-only', sha]).split('\n').filter(Boolean).length;

  const t0 = performance.now();
  const grammars = await ensureGrammarsLoaded();
  const grammarLoadMs = Math.round(performance.now() - t0);
  const loadErrors = grammars.errors();
  if (Object.keys(loadErrors).length) console.error('grammar load errors:', loadErrors);
  if (patched.size !== SWITCHES.length) throw new Error(`bench: the egress switch hooked ${[...patched].join(', ') || 'nothing'}`);

  const temps = [];
  const tempDir = (tag) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), `insight-bench-egress-${tag}-`));
    temps.push(d);
    return d;
  };
  try {
    // A warm-up run, not counted: OS file cache and JIT.
    analyse(repoPath, tempDir('warmup'), { sha, committedAt, exclusions: args.exclusions, egress: true });
    const runs = { with: [], without: [] };
    for (let r = 0; r < args.rounds; r++) {
      const order = r % 2 === 0 ? ['without', 'with'] : ['with', 'without'];
      for (const name of order) {
        runs[name].push(analyse(repoPath, tempDir(name), { sha, committedAt, exclusions: args.exclusions, egress: name === 'with' }));
      }
    }
    if (runs.without.some((x) => x.rows.raw_egress_literal || x.rows.metric_egress_site)) throw new Error('bench: the without-egress run still wrote egress rows');

    const stage = (name, id) => runs[name].map((x) => x.stageMs[id]);
    const nfr = {};
    for (const id of TIMED) {
      const w = median(stage('with', id));
      const wo = median(stage('without', id));
      nfr[id] = { withMs: stage('with', id), withoutMs: stage('without', id), withMedianMs: w, withoutMedianMs: wo, ratio: ratio(w, wo), overheadPct: Number(((w / wo - 1) * 100).toFixed(1)) };
    }
    const both = (name) => runs[name].map((x) => TIMED.reduce((n, id) => n + x.stageMs[id], 0));
    const wBoth = median(both('with'));
    const woBoth = median(both('without'));
    const direct = runs.with.map((x) => x.direct);
    const directLit = median(direct.map((d) => d.extractLiteralsMs));
    const directWrite = median(direct.map((d) => d.writeEgressMs));
    console.log(
      JSON.stringify(
        {
          repo: repoPath,
          commit: sha,
          trackedFiles,
          analysedFiles: runs.with[0]?.files ?? null,
          exclusions: args.exclusions,
          rounds: args.rounds,
          grammarLoadMs,
          egressRows: runs.with[0]?.rows,
          totalRunMs: { with: runs.with.map((x) => x.ms), without: runs.without.map((x) => x.ms) },
          stageMs: { with: runs.with[0]?.stageMs, without: runs.without[0]?.stageMs },
          nfr067: {
            ...nfr,
            extractPlusTransform: { withMedianMs: wBoth, withoutMedianMs: woBoth, ratio: ratio(wBoth, woBoth), overheadPct: Number(((wBoth / woBoth - 1) * 100).toFixed(1)) },
            maxRatio: NFR_067_MAX_RATIO,
            met: TIMED.every((id) => nfr[id].ratio <= NFR_067_MAX_RATIO),
          },
          directEgressWork: {
            extractLiteralsMs: direct.map((d) => d.extractLiteralsMs),
            writeEgressMs: direct.map((d) => d.writeEgressMs),
            literalRows: direct[0]?.literalRows ?? 0,
            extractShareOfStagePct: Number(((directLit / median(stage('with', 'extract_files'))) * 100).toFixed(1)),
            transformShareOfStagePct: Number(((directWrite / median(stage('with', 'transform'))) * 100).toFixed(1)),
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
