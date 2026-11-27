#!/usr/bin/env node
// Anti-pattern labelling harness (XLAP-010, epic 41 §3.5, NFR-074, NFR-076).
//
//   node scripts/antipatterns/label.mjs <repo>… [--name <corpus-name>]… [--per-pair 60] [--seed <s>]
//       Runs Extract files + Transform headless on each repo's HEAD into a
//       throw-away insight.db (deleted afterwards; nothing is written to the
//       repo or the app's data folder), samples up to 60 findings per
//       rule × language across the repos (round-robin over repos, in a
//       seeded hash order), and writes to a new folder in the OS temp dir:
//         sheet.md    the labelling sheet: rule message and fix, then each
//                     finding with its source lines (context)
//         sheet.json  the same findings with empty label / wouldFix / idiom
//                     fields, and one message / worst-3 review per
//                     rule × language, for the reviewer to fill in
//         report.md / report.json  the graduation report of the committed labels
//       --name gives the corpus names in repo order (default: folder names).
//       Inline- and repo-suppressed findings are left out; findings folded
//       by the noise budget are sampled like any other.
//
//   node scripts/antipatterns/label.mjs --import <sheet.json> [--reviewer <r>] [--out <file>.json]
//       Turns a filled sheet into a label file of ids and labels only
//       (src/shared/antipatterns/gates.js), merged into
//       scripts/antipatterns/labels/<out> (default <reviewer>.json). Source
//       text, paths, lines, messages and context are never copied.
//
//   node scripts/antipatterns/label.mjs --report [--json]
//       Prints the graduation report: per rule × language the labelled
//       findings, repos, reviewers, precision, would-fix rate, agreement,
//       the current maturity and the gate verdict. Exits 1 when
//       maturity.json promotes a pair beyond its labels (as NFR-074's test).
//
//   --labels-dir <dir> reads / writes label files somewhere else (tests).
//
// Sheets hold source text and stay in the temp dir; never commit them.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openInsightDb, repoId } from '../../src/shared/db/insightDb.js';
import { runPipeline } from '../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../src/worker/stages/transform.js';
import { ensureGrammarsLoaded } from '../../src/worker/parse/grammarLoader.js';
import { loadAntipatternCatalogue, MATURITY_PATH } from '../../src/shared/antipatterns/catalogue.js';
import {
  GATES,
  LABELS,
  validateLabelFile,
  readLabelDir,
  collectLabels,
  pairStats,
  gateVerdict,
  checkMaturity,
} from '../../src/shared/antipatterns/gates.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Committed label files: ids and labels only. */
export const LABELS_DIR = path.join(HERE, 'labels');
/** Findings sampled per rule × language. */
export const PER_PAIR = 60;
/** Source lines shown before and after a finding. */
export const CONTEXT_LINES = 4;
/** Longest finding span shown in full; longer ones show the first lines. */
const MAX_SPAN_LINES = 30;
export const SHEET_KIND = 'insight-antipattern-labelling-sheet';

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const pairKey = (rule, language) => `${rule}\u0000${language}`;
const pct = (x) => (x === null || x === undefined ? 'n/a' : `${(x * 100).toFixed(1)} %`);

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

/** A corpus name usable as a label-file repo id. */
export function corpusName(name) {
  const slug = String(name).replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 80);
  if (!slug) throw new Error(`label: "${name}" gives no usable corpus name; pass --name`);
  return slug;
}

function contextLines(text, start, end) {
  const lines = text.split(/\r?\n/);
  const last = Math.min(end, start + MAX_SPAN_LINES - 1);
  const from = Math.max(1, start - CONTEXT_LINES);
  const to = Math.min(lines.length, last + CONTEXT_LINES);
  const width = String(to).length;
  const out = [];
  for (let n = from; n <= to; n++) {
    const mark = n >= start && n <= end ? '>' : ' ';
    out.push(`${mark} ${String(n).padStart(width)} | ${lines[n - 1] ?? ''}`);
  }
  if (last < end) out.push(`  … ${end - last} more lines of the finding`);
  return out;
}

/** Extract files + Transform on one repo's HEAD into a throw-away database; its findings with context. */
function analyseRepo({ repoPath, name, catalogue, grammars }) {
  const dir = path.resolve(repoPath);
  if (!fs.existsSync(dir)) throw new Error(`label: no such repository ${dir}`);
  const head = git(dir, ['rev-parse', 'HEAD']).trim();
  const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-label-db-'));
  let db = null;
  try {
    db = openInsightDb(dir, { userDataPath: dbDir });
    const out = runPipeline({
      db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars: grammars ?? undefined, antipatternCatalogue: catalogue }) },
        { id: 'transform', label: 'Transform', run: (ctx) => transformCommit({ ...ctx, antipatternCatalogue: catalogue }) },
      ],
      post: () => {},
      startRun: { repoPath: dir, repoId: repoId(dir), headSha: head, branch: null },
      retention: false,
    });
    if (out.status !== 'done') throw new Error(`label: the pipeline did not finish on ${dir}: ${out.error ?? out.status}`);
    const rows = db
      .prepare(
        `SELECT f.path, f.start_line AS startLine, f.end_line AS endLine, f.rule_id AS rule, f.language, f.fingerprint,
                f.confidence, f.reach, f.entry_points_reached AS entryPointsReached, t.blob_sha AS blobSha
           FROM metric_antipattern_finding f
           JOIN raw_tree_entry t ON t.commit_sha = f.commit_sha AND t.path = f.path
          WHERE f.commit_sha = ? AND (f.suppression IS NULL OR f.suppression = 'noise_budget')
          ORDER BY f.path, f.start_line, f.id`,
      )
      .all(head);
    const blobs = new Map();
    const text = (sha) => {
      if (!blobs.has(sha)) blobs.set(sha, git(dir, ['cat-file', 'blob', sha]));
      return blobs.get(sha);
    };
    const findings = rows.map((r) => ({ ...r, repo: name, context: contextLines(text(r.blobSha), r.startLine, r.endLine) }));
    return { summary: { name, path: dir, head, status: out.status, findings: findings.length, dbDir }, findings };
  } finally {
    db?.close();
    fs.rmSync(dbDir, { recursive: true, force: true });
  }
}

/**
 * Up to `perPair` findings per rule × language: per repo in seeded hash
 * order, taken round-robin over the repos so every repo is represented.
 */
export function sampleFindings(findings, { perPair = PER_PAIR, seed = '' } = {}) {
  const rank = (f) => crypto.createHash('sha256').update(`${seed}\u0000${f.repo}\u0000${f.fingerprint}`).digest('hex');
  const groups = new Map();
  for (const f of findings) {
    const k = pairKey(f.rule, f.language);
    if (!groups.has(k)) groups.set(k, new Map());
    const byRepo = groups.get(k);
    if (!byRepo.has(f.repo)) byRepo.set(f.repo, []);
    byRepo.get(f.repo).push({ f, rank: rank(f) });
  }
  const out = [];
  for (const byRepo of groups.values()) {
    const queues = [...byRepo.entries()].sort((a, b) => cmp(a[0], b[0])).map(([, list]) => list.sort((a, b) => cmp(a.rank, b.rank)));
    const taken = [];
    for (let i = 0; taken.length < perPair && queues.some((q) => i < q.length); i++) {
      for (const q of queues) if (i < q.length && taken.length < perPair) taken.push(q[i].f);
    }
    out.push(...taken);
  }
  return out.sort((a, b) => cmp(a.rule, b.rule) || cmp(a.language, b.language) || cmp(a.repo, b.repo) || cmp(a.path, b.path) || a.startLine - b.startLine);
}

function sheetMarkdown(sheet) {
  const lines = [
    '# Anti-pattern labelling sheet',
    '',
    `Created ${sheet.createdAt}; seed "${sheet.seed}"; up to ${sheet.perPair} findings per rule × language.`,
    `Repos: ${sheet.repos.map((r) => `${r.name} @ ${r.head.slice(0, 12)}`).join(', ') || 'none'}.`,
    '',
    'Fill in `sheet.json` next to this file: set `reviewer`, and per finding',
    `\`label\` (${LABELS.join(' | ')}), \`wouldFix\` (true / false) and, for a`,
    'FALSE_POSITIVE (optionally an INTENTIONAL), `idiom`: a short slug naming the idiom',
    '(e.g. `guard-clause`). Per rule × language fill `messageUnderstood` and',
    '`worstThreeEmbarrassing` under `reviews`. Then run',
    '`node scripts/antipatterns/label.mjs --import <sheet.json>`.',
    '',
    'This sheet holds source text: keep it out of the repository.',
  ];
  let current = null;
  for (const f of sheet.findings) {
    const k = pairKey(f.rule, f.language);
    if (k !== current) {
      current = k;
      lines.push('', `## ${f.rule} × ${f.language}`, '', `**Message:** ${f.message}`, '', `**Fix:** ${f.fix}`);
    }
    lines.push(
      '',
      `### #${f.id} · ${f.repo} · ${f.path}:${f.line}`,
      '',
      `Confidence ${f.confidence}, reach ${f.reach}. Fingerprint \`${f.fingerprint}\`.`,
      '',
      '```',
      ...f.context,
      '```',
    );
  }
  return `${lines.join('\n')}\n`;
}

/**
 * The labelling run: analyse every repo, sample, write the sheet and the
 * graduation report to a new folder in the OS temp dir.
 *
 * @param {{repos: Array<{path: string, name?: string}>, catalogue?: object|null, grammars?: object|null,
 *          perPair?: number, seed?: string, labelsDir?: string, maturityPath?: string}} opts
 */
export async function runHarness({ repos, catalogue = null, grammars = null, perPair = PER_PAIR, seed = '', labelsDir = LABELS_DIR, maturityPath = MATURITY_PATH }) {
  if (!Array.isArray(repos) || repos.length === 0) throw new Error('label: at least one repository is needed');
  const cat = catalogue ?? loadAntipatternCatalogue();
  if (!grammars) await ensureGrammarsLoaded();
  const names = repos.map((r) => corpusName(r.name ?? path.basename(path.resolve(r.path))));
  const dup = names.find((n, i) => names.indexOf(n) !== i);
  if (dup) throw new Error(`label: two repositories are both named "${dup}"; pass --name`);

  const summaries = [];
  const all = [];
  repos.forEach((r, i) => {
    const { summary, findings } = analyseRepo({ repoPath: r.path, name: names[i], catalogue: cat, grammars });
    summaries.push(summary);
    all.push(...findings);
  });

  const sampled = sampleFindings(all, { perPair, seed });
  const pairs = [...new Map(sampled.map((f) => [pairKey(f.rule, f.language), { rule: f.rule, language: f.language }])).values()];
  const sheet = {
    kind: SHEET_KIND,
    version: 1,
    createdAt: new Date().toISOString(),
    seed,
    perPair,
    labels: LABELS,
    reviewer: null,
    repos: summaries.map((s) => ({ name: s.name, head: s.head, findings: s.findings })),
    findings: sampled.map((f, i) => {
      const rule = cat.byId.get(f.rule);
      return {
        id: i + 1,
        repo: f.repo,
        rule: f.rule,
        language: f.language,
        fingerprint: f.fingerprint,
        label: null,
        wouldFix: null,
        idiom: null,
        path: f.path,
        line: f.startLine,
        endLine: f.endLine,
        confidence: f.confidence,
        reach: f.reach,
        message: rule?.message ?? null,
        fix: rule?.fix ?? null,
        context: f.context,
      };
    }),
    reviews: pairs.map((p) => ({ rule: p.rule, language: p.language, messageUnderstood: null, worstThreeEmbarrassing: null })),
  };

  const sheetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-antipattern-labels-'));
  const sheetJson = path.join(sheetDir, 'sheet.json');
  const sheetMd = path.join(sheetDir, 'sheet.md');
  fs.writeFileSync(sheetJson, `${JSON.stringify(sheet, null, 2)}\n`);
  fs.writeFileSync(sheetMd, sheetMarkdown(sheet));

  const report = graduationReport({ labelFiles: readLabelDir(labelsDir), maturity: readMaturity(maturityPath), pairs });
  const reportFiles = writeReport(report, sheetDir);
  return { sheetDir, sheetJson, sheetMd, ...reportFiles, repos: summaries, findings: all.length, sampled: sampled.length, report };
}

/**
 * A filled sheet as a label file: ids and labels only. Unlabelled findings
 * and unanswered reviews are dropped.
 *
 * @param {object} sheet
 * @param {{reviewer?: string}} [opts]  overrides sheet.reviewer
 * @returns {{version: 1, labels: object[], reviews: object[]}}
 * @throws {Error} when the result is not a valid label file
 */
export function importSheet(sheet, { reviewer = null } = {}) {
  if (!sheet || sheet.kind !== SHEET_KIND || !Array.isArray(sheet.findings)) throw new Error('label: not a labelling sheet');
  const who = reviewer ?? sheet.reviewer;
  if (typeof who !== 'string' || who === '') throw new Error('label: a reviewer is needed (set "reviewer" in the sheet or pass --reviewer)');
  const labels = sheet.findings
    .filter((f) => f.label !== null && f.label !== undefined && f.label !== '')
    .map((f) => ({
      repo: f.repo,
      rule: f.rule,
      language: f.language,
      fingerprint: f.fingerprint,
      reviewer: who,
      label: f.label,
      wouldFix: f.wouldFix ?? (f.label === 'UNSURE' ? false : f.wouldFix),
      ...(f.idiom ? { idiom: f.idiom } : {}),
    }));
  const reviews = (Array.isArray(sheet.reviews) ? sheet.reviews : [])
    .filter((r) => r.messageUnderstood !== null && r.messageUnderstood !== undefined && r.worstThreeEmbarrassing !== null && r.worstThreeEmbarrassing !== undefined)
    .map((r) => ({ rule: r.rule, language: r.language, reviewer: who, messageUnderstood: r.messageUnderstood, worstThreeEmbarrassing: r.worstThreeEmbarrassing }));
  const file = { version: 1, labels, reviews };
  const errors = validateLabelFile(file);
  if (errors.length) throw new Error(`label: the sheet does not give a valid label file:\n  ${errors.join('\n  ')}`);
  return file;
}

/** Merges `file` into labelsDir/out (same reviewer + finding, or review, replaced) and writes it. */
export function writeLabelFile(file, { labelsDir = LABELS_DIR, out }) {
  if (!/^[A-Za-z0-9._-]+\.json$/.test(out)) throw new Error(`label: --out must be a file name ending in .json (got ${out})`);
  const target = path.join(labelsDir, out);
  const existing = fs.existsSync(target) ? JSON.parse(fs.readFileSync(target, 'utf8')) : { version: 1, labels: [], reviews: [] };
  const lKey = (l) => [l.reviewer, l.rule, l.repo, l.fingerprint].join('\u0000');
  const rKey = (r) => [r.reviewer, r.rule, r.language].join('\u0000');
  const labels = new Map((existing.labels ?? []).map((l) => [lKey(l), l]));
  for (const l of file.labels) labels.set(lKey(l), l);
  const reviews = new Map((existing.reviews ?? []).map((r) => [rKey(r), r]));
  for (const r of file.reviews) reviews.set(rKey(r), r);
  const merged = {
    version: 1,
    labels: [...labels.values()].sort((a, b) => cmp(a.rule, b.rule) || cmp(a.language, b.language) || cmp(a.repo, b.repo) || cmp(a.fingerprint, b.fingerprint) || cmp(a.reviewer, b.reviewer)),
    reviews: [...reviews.values()].sort((a, b) => cmp(a.rule, b.rule) || cmp(a.language, b.language) || cmp(a.reviewer, b.reviewer)),
  };
  const errors = validateLabelFile(merged);
  if (errors.length) throw new Error(`label: ${target} would not be a valid label file:\n  ${errors.join('\n  ')}`);
  fs.mkdirSync(labelsDir, { recursive: true });
  const body = [
    '{',
    '  "version": 1,',
    `  "labels": [${merged.labels.length ? `\n${merged.labels.map((l) => `    ${JSON.stringify(l)}`).join(',\n')}\n  ` : ''}],`,
    `  "reviews": [${merged.reviews.length ? `\n${merged.reviews.map((r) => `    ${JSON.stringify(r)}`).join(',\n')}\n  ` : ''}]`,
    '}',
    '',
  ].join('\n');
  fs.writeFileSync(target, body);
  return { path: target, labels: merged.labels.length, reviews: merged.reviews.length };
}

function readMaturity(maturityPath) {
  return JSON.parse(fs.readFileSync(maturityPath, 'utf8'));
}

/**
 * Per rule × language statistics, the current maturity and the gate
 * verdict, over every labelled pair, every maturity.json entry and `pairs`.
 *
 * @param {{labelFiles: Array<{file: string, value: unknown}>, maturity: {entries: object[]},
 *          pairs?: Array<{rule: string, language: string}>, gates?: typeof GATES}} input
 */
export function graduationReport({ labelFiles, maturity, pairs = [], gates = GATES }) {
  const { labels, reviews } = collectLabels(labelFiles);
  const entries = Array.isArray(maturity?.entries) ? maturity.entries : [];
  const current = new Map(entries.map((e) => [pairKey(e.rule, e.language), e.maturity]));
  const stats = pairStats(labels, reviews, { pairs: [...entries, ...pairs] });
  const rows = [...stats.values()]
    .map((s) => ({ ...s, current: current.get(pairKey(s.rule, s.language)) ?? 'audit', verdict: gateVerdict(s, gates) }))
    .sort((a, b) => cmp(a.rule, b.rule) || cmp(a.language, b.language));
  return { gates, labelFiles: labelFiles.map((f) => f.file), pairs: rows, problems: checkMaturity(maturity, labelFiles, gates) };
}

/** The graduation report as text. */
export function formatReport(report) {
  const head = ['rule × language', 'findings', 'repos', 'reviewers', 'precision', 'would-fix', 'agreement', 'current', 'verdict'];
  const rows = report.pairs.map((p) => [
    `${p.rule} × ${p.language}`,
    String(p.labelledFindings),
    String(p.repos),
    String(p.reviewers),
    pct(p.precision),
    pct(p.wouldFix),
    p.agreement === null ? 'n/a' : `${pct(p.agreement)} (${p.doubleLabelled})`,
    p.current,
    p.verdict.maturity,
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join('  ').trimEnd();
  const out = [
    'Anti-pattern graduation report',
    `Label files: ${report.labelFiles.length ? report.labelFiles.join(', ') : 'none'}`,
    `Gates: audit → warning ≥ ${report.gates.warning.minFindings} findings, ≥ ${report.gates.warning.minRepos} repos, ≥ ${report.gates.warning.minReviewers} reviewers, ` +
      `precision ≥ ${pct(report.gates.warning.minPrecision)}, would-fix ≥ ${pct(report.gates.warning.minWouldFix)}, no idiom more than ${report.gates.warning.maxIdiomRepeats}×; ` +
      `warning → default precision ≥ ${pct(report.gates.default.minPrecision)}, would-fix ≥ ${pct(report.gates.default.minWouldFix)}`,
    '',
  ];
  if (rows.length === 0) out.push('No labelled rule × language yet.');
  else {
    out.push(line(head), ...rows.map(line));
    for (const p of report.pairs) {
      const next = p.verdict.maturity === 'audit' ? 'warning' : p.verdict.maturity === 'warning' ? 'default' : null;
      if (!next) continue;
      const failed = p.verdict.failures[next];
      if (failed.length) out.push('', `${p.rule} × ${p.language} → ${next} needs: ${failed.join('; ')}`);
    }
  }
  if (report.problems.length) out.push('', 'NOT SUPPORTED (maturity.json / label files):', ...report.problems.map((p) => `  ${p}`));
  return `${out.join('\n')}\n`;
}

function writeReport(report, dir) {
  const reportJson = path.join(dir, 'report.json');
  const reportMd = path.join(dir, 'report.md');
  fs.writeFileSync(reportJson, `${JSON.stringify(report, null, 2)}\n`);
  fs.writeFileSync(reportMd, `\`\`\`\n${formatReport(report)}\`\`\`\n`);
  return { reportJson, reportMd };
}

// ---------------------------------------------------------------------------
// Command line

const USAGE = `usage:
  node scripts/antipatterns/label.mjs <repo>… [--name <corpus-name>]… [--per-pair ${PER_PAIR}] [--seed <s>]
  node scripts/antipatterns/label.mjs --import <sheet.json> [--reviewer <r>] [--out <file>.json]
  node scripts/antipatterns/label.mjs --report [--json]
  (any form: --labels-dir <dir>)`;

function parseArgs(argv) {
  const opts = { repos: [], names: [], report: false, json: false, import: null, reviewer: null, out: null, labelsDir: LABELS_DIR, perPair: PER_PAIR, seed: '' };
  const value = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`${flag} needs a value`);
    return argv[i + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    switch (a) {
      case '--report': opts.report = true; break;
      case '--json': opts.json = true; break;
      case '--import': opts.import = value(i++, a); break;
      case '--reviewer': opts.reviewer = value(i++, a); break;
      case '--out': opts.out = value(i++, a); break;
      case '--labels-dir': opts.labelsDir = path.resolve(value(i++, a)); break;
      case '--name': opts.names.push(value(i++, a)); break;
      case '--seed': opts.seed = value(i++, a); break;
      case '--per-pair': {
        opts.perPair = Number.parseInt(value(i++, a), 10);
        if (!Number.isInteger(opts.perPair) || opts.perPair < 1) throw new Error('--per-pair must be a positive whole number');
        break;
      }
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
  if (opts.import) {
    const sheet = JSON.parse(fs.readFileSync(opts.import, 'utf8'));
    const file = importSheet(sheet, { reviewer: opts.reviewer });
    const who = file.labels[0]?.reviewer ?? file.reviews[0]?.reviewer ?? opts.reviewer ?? sheet.reviewer;
    const written = writeLabelFile(file, { labelsDir: opts.labelsDir, out: opts.out ?? `${who}.json` });
    console.log(`Wrote ${written.labels} labels and ${written.reviews} reviews to ${written.path}`);
    return 0;
  }
  if (opts.report) {
    const report = graduationReport({ labelFiles: readLabelDir(opts.labelsDir), maturity: readMaturity(MATURITY_PATH) });
    process.stdout.write(opts.json ? `${JSON.stringify(report, null, 2)}\n` : formatReport(report));
    return report.problems.length ? 1 : 0;
  }
  if (opts.repos.length === 0) {
    console.error(USAGE);
    return 2;
  }
  if (opts.names.length > opts.repos.length) throw new Error('more --name values than repositories');
  const repos = opts.repos.map((p, i) => ({ path: p, name: opts.names[i] }));
  const result = await runHarness({ repos, perPair: opts.perPair, seed: opts.seed, labelsDir: opts.labelsDir });
  for (const r of result.repos) console.log(`${r.name}: ${r.findings} findings at ${r.head.slice(0, 12)}`);
  console.log(`Sampled ${result.sampled} of ${result.findings} findings.`);
  console.log(`Labelling sheet: ${result.sheetMd}`);
  console.log(`Fill in:         ${result.sheetJson}`);
  console.log(`Report:          ${result.reportMd}`);
  console.log('');
  process.stdout.write(formatReport(result.report));
  return 0;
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
