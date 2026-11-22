#!/usr/bin/env node
// Measures Extract files throughput (NFR-006: Extract files + Transform for a
// ~100k-line repo within 2 minutes) (FNCPX-002).
//
// Builds a synthetic git repository in the OS temp dir from the parser
// fixtures in tests/fixtures/parse/ (all ten languages, or those --lang
// names; every copy made unique so git stores a distinct blob per file), then
// runs the real Extract files stage through the stage runner against a
// throw-away insight.db and prints wall-clock time, lines per second and parse
// status counts. The repo and database are deleted afterwards. It also prints
// how long each grammar takes to load on its own once web-tree-sitter is
// initialised (grammarLoadMsByLanguage), so a new grammar's share of grammar
// loading can be read off directly (RUBY-002, NFR-060).
//
// Usage:
//   node scripts/bench-extract.mjs              # ~100k lines
//   node scripts/bench-extract.mjs 250000       # target line count
//   node scripts/bench-extract.mjs 100000 C:\some\real\repo   # time a real repo instead
//   node scripts/bench-extract.mjs 100000 --lang=ruby         # one language (comma-separated ids)
//
// Only Extract files exists when this was written; add the Transform stage to
// STAGES below once FNCPX-003 lands so the measurement covers both.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openInsightDb, repoId } from '../src/shared/db/insightDb.js';
import { runPipeline } from '../src/worker/stageRunner.js';
import { extractFilesStage } from '../src/worker/stages/extractFiles.js';
import { ensureGrammarsLoaded, loadGrammars, WORKER_LANGUAGES } from '../src/worker/parse/grammarLoader.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(ROOT, 'tests', 'fixtures', 'parse');
const STAGES = [extractFilesStage];

const FIXTURE_FILES = [
  ['sample.ts', 'src/ts', '//', 'typescript'],
  ['sample.js', 'src/js', '//', 'javascript'],
  ['sample.tsx', 'src/tsx', '//', 'tsx'],
  ['sample.py', 'src/py', '#', 'python'],
  ['sample.java', 'src/java', '//', 'java'],
  ['sample.cs', 'src/cs', '//', 'c_sharp'],
  ['sample.go', 'src/go', '//', 'go'],
  ['sample.rs', 'src/rs', '//', 'rust'],
  ['sample.sql', 'db', '--', 'sql'],
  ['sample.rb', 'lib/rb', '#', 'ruby'],
];

const positional = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const langFlag = process.argv.slice(2).find((a) => a.startsWith('--lang='));
const onlyLanguages = langFlag ? new Set(langFlag.slice('--lang='.length).split(',').filter(Boolean)) : null;
const targetLines = Number.parseInt(positional[0] ?? '100000', 10);
const realRepo = positional[1] ?? null;

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

function buildSyntheticRepo(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-bench-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'bench@example.com']);
  git(dir, ['config', 'user.name', 'bench']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  const fixtures = onlyLanguages ? FIXTURE_FILES.filter(([, , , language]) => onlyLanguages.has(language)) : FIXTURE_FILES;
  if (fixtures.length === 0) throw new Error(`no fixture for --lang=${[...onlyLanguages].join(',')}`);
  const sources = fixtures.map(([file, folder, comment]) => ({
    text: fs.readFileSync(path.join(FIXTURES, file), 'utf8'),
    ext: path.extname(file),
    base: path.basename(file, path.extname(file)),
    folder,
    comment,
  }));
  const perLanguage = Math.ceil(lines / sources.length);
  let total = 0;
  let files = 0;
  for (const s of sources) {
    const copies = Math.ceil(perLanguage / (s.text.split('\n').length - 1));
    fs.mkdirSync(path.join(dir, s.folder), { recursive: true });
    for (let i = 0; i < copies; i++) {
      // A unique trailing comment makes every copy a distinct git blob.
      const text = `${s.text}${s.comment} copy ${i}\n`;
      fs.writeFileSync(path.join(dir, s.folder, `${s.base}_${i}${s.ext}`), text);
      total += text.split('\n').length - 1;
      files++;
    }
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'bench']);
  return { dir, total, files };
}

async function main() {
  const t0 = performance.now();
  const grammars = await ensureGrammarsLoaded();
  const tLoad = performance.now() - t0;
  const loadErrors = grammars.errors();
  if (Object.keys(loadErrors).length) console.error('grammar load errors:', loadErrors);
  const grammarLoadMsByLanguage = {};
  for (const language of WORKER_LANGUAGES) {
    const t = performance.now();
    await loadGrammars({ languages: [language] });
    grammarLoadMsByLanguage[language] = Number((performance.now() - t).toFixed(1));
  }

  const repo = realRepo ? { dir: path.resolve(realRepo), total: null, files: null } : buildSyntheticRepo(targetLines);
  const headSha = git(repo.dir, ['rev-parse', 'HEAD']);
  const userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-bench-db-'));
  const db = openInsightDb(repo.dir, { userDataPath });
  try {
    const t1 = performance.now();
    const result = runPipeline({
      db,
      stages: STAGES,
      startRun: { repoPath: repo.dir, repoId: repoId(repo.dir), headSha, branch: 'bench' },
    });
    const ms = performance.now() - t1;
    const lines = db.prepare('SELECT coalesce(sum(line_count), 0) AS n FROM raw_blob').get().n;
    const statuses = db.prepare('SELECT parse_status, count(*) AS n FROM raw_blob GROUP BY parse_status').all();
    const symbols = db.prepare('SELECT count(*) AS n FROM raw_symbol').get().n;
    const functions = db.prepare('SELECT count(*) AS n FROM raw_function').get().n;
    console.log(
      JSON.stringify(
        {
          repo: realRepo ?? 'synthetic',
          runStatus: result.status,
          stages: result.stages.map((s) => ({ stage: s.stage, status: s.status, rowsWritten: s.rowsWritten })),
          files: repo.files ?? db.prepare('SELECT count(*) AS n FROM raw_tree_entry').get().n,
          lines,
          symbols,
          functions,
          parseStatus: Object.fromEntries(statuses.map((s) => [s.parse_status, s.n])),
          languages: onlyLanguages ? [...onlyLanguages] : 'all',
          grammarLoadMs: Math.round(tLoad),
          grammarLoadMsByLanguage,
          extractMs: Math.round(ms),
          linesPerSecond: Math.round(lines / (ms / 1000)),
          projected100kLinesSeconds: Number(((ms / 1000) * (100000 / Math.max(1, lines))).toFixed(1)),
          node: process.version,
          platform: `${os.platform()} ${os.release()} ${os.arch()}`,
        },
        null,
        2,
      ),
    );
  } finally {
    db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
    if (!realRepo) fs.rmSync(repo.dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
