// TREND-004 (epic 14 NFR-024): an incremental run produces the same metric_*
// and report_* rows as a full run from an empty database for the same commit.
//
// A fixture repository is analysed by the real pipeline worker (attachWorker's
// message loop with the registered STAGES, no stubs) twice over:
//   - incremental: commit A into an empty insight.db, then commit B into the
//     same database (blobs, commits and blame from A are reused);
//   - full: commit B alone into a second, empty insight.db.
// Every metric_* and report_* row for B is then read from both databases,
// normalised (row ids, timestamps and per-database surrogate keys such as
// raw_author.id and raw_symbol.id are replaced by what they stand for) and
// compared table by table.
//
// The second scenario repeats this with Epic 15 exclusions on both runs and
// also asserts that no excluded path appears in any metric_*/report_* row of
// the incremental database.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openInsightDb, repoId } from '../../src/shared/db/insightDb.js';
import { WORKER_MSG } from '../../src/shared/ipcChannels.js';
import { attachWorker } from '../../src/worker/pipeline.js';
import { ensureGrammarsLoaded } from '../../src/worker/parse/grammarLoader.js';
import { AWS_ACCESS_KEY, GITHUB_PAT } from '../fixtures/secrets/secretCases.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NPM_FIXTURE = path.join(HERE, '..', 'fixtures', 'lockfiles', 'npm');

const T0 = 1_700_000_000;
const ANN = { name: 'Ann Author', email: 'ann@example.com' };
const BOB = { name: 'Bob Builder', email: 'bob@example.com' };

const EXCLUSIONS = ['.ombutocode/', 'third_party/', '*.gen.js'];
const EXCLUDED_ROOTS = ['.ombutocode', 'third_party'];

function git(dir, args, { who = ANN, time = T0 } = {}) {
  return execFileSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: who.name,
      GIT_AUTHOR_EMAIL: who.email,
      GIT_AUTHOR_DATE: `${time} +0000`,
      GIT_COMMITTER_NAME: who.name,
      GIT_COMMITTER_EMAIL: who.email,
      GIT_COMMITTER_DATE: `${time} +0000`,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

const write = (dir, rel, content) => {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
};

function commitAll(dir, message, who, time) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message], { who, time });
  return git(dir, ['rev-parse', 'HEAD']);
}

// --- fixture sources ---------------------------------------------------------

/** A long block shared verbatim by several files, so duplication finds a cluster. */
function duplicatedBlock(name) {
  const lines = [`export function ${name}(rows, limit) {`, '  const out = [];'];
  for (let i = 0; i < 14; i++) {
    lines.push(`  if (rows.length > ${i} && rows[${i}].value > limit) out.push(rows[${i}].value * ${i + 2});`);
  }
  lines.push('  for (const r of rows) { if (r.flag && r.value < limit) out.push(r.value); }', '  return out;', '}', '');
  return lines.join('\n');
}

const MATH_A = [
  "import { clamp } from './util.js';",
  '',
  '/** Scores a value. */',
  'export function score(a, b, c) {',
  '  if (a > b) { if (b > c) return clamp(a); else if (c > a) return 2; }',
  '  for (let i = 0; i < c; i++) { if (i === a) return i; }',
  '  return a && b ? 3 : 4;',
  '}',
  '',
  'export function unusedHelper(x) {',
  '  return x * 2;',
  '}',
  '',
].join('\n');

const MATH_B = `${MATH_A}export function grow(x, y) {\n  while (x < y) { if (x % 2) x += 3; else x += 1; }\n  return x;\n}\n`;

const UTIL_A = [
  "import { label } from '../ui/format.js';",
  '',
  'export function clamp(x) {',
  '  if (x < 0) return 0;',
  '  if (x > 100) return 100;',
  '  return x;',
  '}',
  '',
  '// TODO: remove once the labels move',
  'export const tag = label;',
  '',
].join('\n');

const FORMAT_A = [
  "import { clamp } from '../core/util.js';",
  '',
  'export function label(v) {',
  '  return `v=${clamp(v)}`;',
  '}',
  '',
].join('\n');

const VIEW_A = [
  "import { score } from '../core/math.js';",
  "import { label } from './format.js';",
  '',
  'export function render(a, b, c) {',
  '  const s = score(a, b, c);',
  '  return s > 2 ? label(s) : "low";',
  '}',
  '',
].join('\n');

const VIEW_B = [
  "import { score, grow } from '../core/math.js';",
  "import { label } from './format.js';",
  "import { fresh } from '../core/fresh.js';",
  '',
  'export function render(a, b, c) {',
  '  const s = score(a, b, c);',
  '  if (s > 5) return fresh(s);',
  '  return s > 2 ? label(grow(s, 9)) : "low";',
  '}',
  '',
].join('\n');

const FRESH_B = ['export function fresh(n) {', '  return n > 10 ? "big" : "small";', '}', ''].join('\n');

const MATH_TEST = [
  "import { score } from '../src/core/math.js';",
  '',
  'export function testScore() {',
  '  return score(1, 2, 3) === 4;',
  '}',
  '',
].join('\n');

const DEAD = ['export function neverCalled(a) {', '  return a ? 1 : 0;', '}', ''].join('\n');

const CONFIG_A = ['# app config', `AWS_ACCESS_KEY_ID=${AWS_ACCESS_KEY}`, 'region = eu-west-1', ''].join('\n');
const CONFIG_B = `${CONFIG_A}github_token: ${GITHUB_PAT}\n`;

const TOOL_SRC = [
  'export function toolRunner(a, b, c) {',
  '  if (a) { if (b) return 1; else if (c) return 2; }',
  '  for (let i = 0; i < 3; i++) { if (i === a) return i; }',
  '  while (b) { if (c) break; b--; }',
  '  switch (c) { case 1: return 3; case 2: return 4; default: return 5; }',
  '}',
  '',
].join('\n');

/**
 * Builds the fixture repository.
 *
 *   A1 Ann  every included file, plus (withExcluded) the excluded files
 *   A  Bob  edits math.js and util.js together (co-change), and an excluded file
 *   B  Bob  edits math.js, util.js, view.js and the config, adds core/fresh.js,
 *           deletes dead.js, renames ui/dup.js, and edits every excluded file
 *           (math.js and util.js change together in all three commits, so
 *           the pair reaches co-change's MIN_CO_COMMITS of 3)
 *
 * @returns {{dir: string, shaA: string, shaB: string, committedA: number, committedB: number}}
 */
function makeFixtureRepo({ withExcluded }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-equiv-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'core.autocrlf', 'false']);
  git(dir, ['config', 'commit.gpgsign', 'false']);

  write(dir, 'README.md', '# Fixture\n');
  write(dir, 'package.json', fs.readFileSync(path.join(NPM_FIXTURE, 'package.json'), 'utf8'));
  write(dir, 'package-lock.json', fs.readFileSync(path.join(NPM_FIXTURE, 'package-lock.json'), 'utf8'));
  write(dir, 'src/core/math.js', MATH_A);
  write(dir, 'src/core/util.js', UTIL_A);
  write(dir, 'src/ui/format.js', FORMAT_A);
  write(dir, 'src/ui/view.js', VIEW_A);
  write(dir, 'src/ui/dup.js', duplicatedBlock('pickRows'));
  write(dir, 'src/lib/dup.js', duplicatedBlock('pickRows'));
  write(dir, 'src/dead.js', DEAD);
  write(dir, 'config/app.env', CONFIG_A);
  write(dir, 'tests/math.test.js', MATH_TEST);
  if (withExcluded) {
    write(dir, '.ombutocode/tool/runner.js', TOOL_SRC);
    write(dir, '.ombutocode/tool/dup.js', duplicatedBlock('pickRows'));
    write(dir, '.ombutocode/secrets.env', `token: ${GITHUB_PAT}\n`);
    write(dir, 'third_party/lib.js', `${TOOL_SRC}export const v = 1;\n`);
    write(dir, 'src/ui/schema.gen.js', `${TOOL_SRC}export const generated = true;\n`);
  }
  commitAll(dir, 'Initial', ANN, T0);

  write(dir, 'src/core/math.js', MATH_A.replace('return x * 2;', 'return x * 3;'));
  write(dir, 'src/core/util.js', UTIL_A.replace('return 100;', 'return 99;'));
  if (withExcluded) write(dir, '.ombutocode/tool/runner.js', `${TOOL_SRC}export const more = 1;\n`);
  const shaA = commitAll(dir, 'Tune math and util', BOB, T0 + 100);

  write(dir, 'src/core/math.js', MATH_B.replace('return x * 2;', 'return x * 3;'));
  write(dir, 'src/core/util.js', UTIL_A.replace('return 100;', 'return 98;'));
  write(dir, 'src/ui/view.js', VIEW_B);
  write(dir, 'src/core/fresh.js', FRESH_B);
  write(dir, 'config/app.env', CONFIG_B);
  fs.rmSync(path.join(dir, 'src/dead.js'));
  git(dir, ['mv', 'src/ui/dup.js', 'src/ui/rows.js']);
  if (withExcluded) {
    write(dir, '.ombutocode/tool/runner.js', `${TOOL_SRC}export const more = 2;\n`);
    write(dir, '.ombutocode/tool/extra.js', duplicatedBlock('pickRows'));
    write(dir, 'third_party/lib.js', `${TOOL_SRC}export const v = 2;\n`);
    write(dir, 'src/ui/schema.gen.js', `${TOOL_SRC}export const generated = 2;\n`);
  }
  const shaB = commitAll(dir, 'Grow the view', BOB, T0 + 200);

  return { dir, shaA, shaB, committedA: T0 + 100, committedB: T0 + 200 };
}

// --- running the real worker ---------------------------------------------------

/** Drives the real worker message loop through a fake port; resolves on the run's terminal message. */
function runWorker({ repoPath, userDataDir, headSha, committedAt, exclusions }) {
  return new Promise((resolve) => {
    let handler = null;
    const port = {
      on: (_event, fn) => {
        handler = fn;
      },
      postMessage: (msg) => {
        if (msg.type === WORKER_MSG.RUN_COMPLETED || msg.type === WORKER_MSG.RUN_FAILED) resolve(msg);
      },
    };
    attachWorker(port, { ready: ensureGrammarsLoaded() });
    handler({
      data: {
        type: WORKER_MSG.START_RUN,
        repoPath,
        repoId: repoId(repoPath),
        userDataDir,
        headSha,
        branch: 'main',
        committedAt,
        exclusions,
        onlineLookups: false,
      },
    });
  });
}

// --- reading and normalising metric_* / report_* rows ---------------------------

/** Columns that hold a run timestamp, not an analysis result. */
const TIMESTAMP_COLUMNS = new Set(['generated_at']);
/**
 * Cache keys hashed over per-database surrogate ids (metric_flow_input hashes
 * raw_symbol ids), so two databases differ even for the same analysis.
 */
const SURROGATE_KEY_COLUMNS = new Map([['metric_flow_input', new Set(['input_key'])]]);
/** Columns that hold a raw_author.id (a per-database surrogate key). */
const AUTHOR_COLUMNS = new Set(['author_id', 'top_owner_id', 'identity_id']);

function analysisTables(db) {
  return db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND (name LIKE 'metric\\_%' ESCAPE '\\' OR name LIKE 'report\\_%' ESCAPE '\\') ORDER BY name",
    )
    .all()
    .map((r) => r.name);
}

/**
 * Every metric_* and report_* row for `commitSha`, normalised so two databases
 * can be compared: row ids and timestamps are dropped, author ids become
 * "name <email>", symbol ids (symbol_id, from_symbol_id, to_symbol_id, ...)
 * become the symbol (its paths at the commit, kind,
 * name and lines), and a secret risk's target (a metric_secret_finding id)
 * becomes the finding it points at. Rows are sorted per table.
 *
 * @returns {Record<string, string[]>}  table -> sorted JSON rows
 */
function readAnalysis(db, commitSha) {
  const authors = new Map(db.prepare('SELECT id, name, email FROM raw_author').all().map((a) => [a.id, `${a.name} <${a.email}>`]));
  const blobPaths = new Map();
  for (const r of db.prepare('SELECT blob_sha, path FROM raw_tree_entry WHERE commit_sha = ? ORDER BY path').all(commitSha)) {
    if (!blobPaths.has(r.blob_sha)) blobPaths.set(r.blob_sha, []);
    blobPaths.get(r.blob_sha).push(r.path);
  }
  const symbols = new Map(
    db
      .prepare('SELECT id, blob_sha, kind, name, qualified_name, start_line, end_line FROM raw_symbol')
      .all()
      .map((s) => [
        s.id,
        `${(blobPaths.get(s.blob_sha) ?? ['?']).join('|')}#${s.kind}:${s.qualified_name ?? s.name}@${s.start_line}-${s.end_line}`,
      ]),
  );
  const secretFindings = new Map(
    db
      .prepare('SELECT id, path, line, rule_id FROM metric_secret_finding WHERE commit_sha = ?')
      .all(commitSha)
      .map((f) => [String(f.id), `${f.path}:${f.line}:${f.rule_id}`]),
  );

  const normalise = (table, row) => {
    const out = {};
    for (const [col, value] of Object.entries(row)) {
      if (col === 'id' || TIMESTAMP_COLUMNS.has(col) || SURROGATE_KEY_COLUMNS.get(table)?.has(col)) continue;
      if (AUTHOR_COLUMNS.has(col) && value !== null) out[col] = authors.get(value) ?? `missing author ${value}`;
      else if (col.endsWith('symbol_id') && value !== null) out[col] = symbols.get(value) ?? `missing symbol ${value}`;
      else out[col] = value;
    }
    if (table === 'report_risk' && row.target_kind === 'secret') {
      out.target_ref = secretFindings.get(row.target_ref) ?? `missing finding ${row.target_ref}`;
    }
    return JSON.stringify(out);
  };

  const result = {};
  for (const table of analysisTables(db)) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    let rows;
    if (cols.includes('commit_sha')) {
      rows = db.prepare(`SELECT * FROM ${table} WHERE commit_sha = ?`).all(commitSha);
    } else if (table === 'metric_function') {
      // Keyed by symbol, not commit: the functions of the blobs in the commit's tree.
      rows = db
        .prepare(
          `SELECT mf.* FROM metric_function mf JOIN raw_symbol s ON s.id = mf.symbol_id
            WHERE s.blob_sha IN (SELECT blob_sha FROM raw_tree_entry WHERE commit_sha = ?)`,
        )
        .all(commitSha);
    } else if (table === 'metric_author') {
      // Not commit-keyed: every Transform rewrites the whole table (AUTHID-004).
      rows = db.prepare('SELECT * FROM metric_author').all();
    } else {
      throw new Error(`readAnalysis: ${table} has no commit_sha and no rule to scope it to a commit`);
    }
    result[table] = rows.map((r) => normalise(table, r)).sort();
  }
  return result;
}

function withDb(repoPath, userDataPath, fn) {
  const db = openInsightDb(repoPath, { userDataPath, readonly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Every metric_* and report_* row of the database (all commits), normalised as above. */
function readAllAnalysisRows(db) {
  const commits = db.prepare('SELECT commit_sha FROM raw_snapshot').all().map((r) => r.commit_sha);
  const rows = [];
  for (const sha of commits) {
    for (const [table, list] of Object.entries(readAnalysis(db, sha))) for (const r of list) rows.push({ table, row: r });
  }
  // metric_function rows whose blob no snapshot tree holds would escape the
  // per-commit read; take every row too, labelled by its symbol's blob.
  for (const r of db
    .prepare(
      `SELECT mf.symbol_id, s.name, s.blob_sha,
              (SELECT group_concat(path, '|') FROM raw_tree_entry t WHERE t.blob_sha = s.blob_sha) AS paths
         FROM metric_function mf JOIN raw_symbol s ON s.id = mf.symbol_id`,
    )
    .all()) {
    rows.push({ table: 'metric_function', row: JSON.stringify(r) });
  }
  return rows;
}

/** True when a string value names an excluded path, folder or module. */
function namesExcluded(value) {
  if (typeof value !== 'string') return false;
  if (EXCLUDED_ROOTS.some((root) => value === root || value.includes(`${root}/`))) return true;
  return /\.gen\.js\b/.test(value);
}

function excludedHits(rows) {
  const hits = [];
  for (const { table, row } of rows) {
    const values = Object.values(JSON.parse(row));
    if (values.some(namesExcluded)) hits.push(`${table}: ${row}`);
  }
  return hits;
}

// --- the scenarios -------------------------------------------------------------

/** Tables a meaningful fixture must fill, so the equivalence is not vacuous. */
const MUST_HAVE_ROWS = [
  'metric_file',
  'metric_function',
  'metric_ownership',
  'metric_import_edge',
  'metric_module',
  'metric_module_edge',
  'metric_cochange',
  'metric_duplication_cluster',
  'metric_duplication_instance',
  'metric_dead_code',
  'metric_dependency',
  'metric_secret_finding',
  'report_snapshot',
  'report_subscore',
  'report_hotspot',
  'report_risk',
];

function scenario({ name, withExcluded, exclusions }) {
  describe(name, () => {
    let fx;
    let incrementalDir;
    let fullDir;
    let runs;
    let incremental;
    let full;
    let incrementalRunCount;
    let incrementalAllRows;

    beforeAll(async () => {
      fx = makeFixtureRepo({ withExcluded });
      incrementalDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-equiv-incr-'));
      fullDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-equiv-full-'));

      const runA = await runWorker({ repoPath: fx.dir, userDataDir: incrementalDir, headSha: fx.shaA, committedAt: fx.committedA, exclusions });
      const runB = await runWorker({ repoPath: fx.dir, userDataDir: incrementalDir, headSha: fx.shaB, committedAt: fx.committedB, exclusions });
      const runFull = await runWorker({ repoPath: fx.dir, userDataDir: fullDir, headSha: fx.shaB, committedAt: fx.committedB, exclusions });
      runs = { runA, runB, runFull };

      withDb(fx.dir, incrementalDir, (db) => {
        incremental = readAnalysis(db, fx.shaB);
        incrementalRunCount = db.prepare('SELECT count(*) AS n FROM pipeline_run').get().n;
        incrementalAllRows = readAllAnalysisRows(db);
      });
      full = withDb(fx.dir, fullDir, (db) => readAnalysis(db, fx.shaB));
    }, 120_000);

    afterAll(() => {
      for (const d of [fx?.dir, incrementalDir, fullDir]) if (d) fs.rmSync(d, { recursive: true, force: true });
    });

    it('all three runs complete through the real worker stages', () => {
      for (const run of Object.values(runs)) expect(run.type, run.error).toBe(WORKER_MSG.RUN_COMPLETED);
    });

    it('the incremental database analysed A and then B (B reused A, it was not rebuilt)', () => {
      expect(incrementalRunCount).toBe(2);
    });

    it('the fixture fills every metric and report table the comparison relies on', () => {
      for (const table of MUST_HAVE_ROWS) expect(full[table]?.length ?? 0, table).toBeGreaterThan(0);
    });

    it('both databases hold the same metric_* and report_* tables', () => {
      expect(Object.keys(incremental)).toEqual(Object.keys(full));
    });

    it('every metric_* and report_* row for B matches the full run (ignoring timestamps and row ids)', () => {
      for (const table of Object.keys(full)) expect(incremental[table], table).toEqual(full[table]);
    });

    if (withExcluded) {
      it('the fixture commit B does contain the excluded paths', () => {
        const tracked = git(fx.dir, ['ls-tree', '-r', '--name-only', fx.shaB]).split('\n');
        for (const root of EXCLUDED_ROOTS) expect(tracked.some((p) => p.startsWith(`${root}/`)), root).toBe(true);
        expect(tracked).toContain('src/ui/schema.gen.js');
      });

      it('no excluded path appears in any metric_* or report_* row after the incremental run', () => {
        expect(incrementalAllRows.length).toBeGreaterThan(0);
        expect(excludedHits(incrementalAllRows)).toEqual([]);
      });
    }
  });
}

describe('incremental vs full analysis equivalence (NFR-024)', () => {
  scenario({ name: 'a repo without exclusions', withExcluded: false, exclusions: [] });
  scenario({ name: 'a repo with Epic 15 exclusions', withExcluded: true, exclusions: EXCLUSIONS });
});
