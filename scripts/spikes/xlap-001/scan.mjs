#!/usr/bin/env node
// XLAP-001 spike: runs the cross-language `swallowed-exception` rule over a
// real repository's JS/TS/TSX, Python and Java files and measures what it
// would add to Extract files.
//
// Production code only (plan §1a): test files (isTestPath), generated and
// vendored paths (isGeneratedPath), minified files, and fixture / example /
// script / migration folders are counted and skipped.
//
// For each file it times parseSource (the per-blob Extract files work) and,
// separately, adapter + rule on a tree of the same text (best of --runs).
// In the pipeline the rule would reuse the tree parseSource built, so the
// parse is not counted twice. It also runs the existing regex smells that
// this rule would replace (java/empty-catch, py/bare-except) for comparison.
//
// Every candidate (shown, suppressed, fallback) is written with a few lines of
// code context to a JSON file in the OS temp dir for manual labelling, never
// to the repo. A .summary.json holds counts and timings only.
//
// Usage:  node scripts/spikes/xlap-001/scan.mjs <repo-dir> [--runs=3]
// The repository is read only: files come from `git ls-files` and are never
// executed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../src/worker/parse/extractSymbols.js';
import { languageForPath } from '../../../src/shared/files/languageByExtension.js';
import { isGeneratedPath, isMinifiedContent } from '../../../src/shared/files/fileHeuristics.js';
import { isTestPath } from '../../../src/worker/transform/fileMetrics.js';
import { detectSmells } from '../../../src/worker/transform/smells.js';
import { handlers, ADAPTER_LANGUAGES } from './adapters.mjs';
import { swallowedException } from './rule.mjs';

const MAX_BYTES = 1024 * 1024;
const NON_PRODUCTION_DIR = /(^|\/)(fixtures?|__fixtures__|examples?|samples?|scripts?|migrations?|e2e|demos?|benchmarks?|bench|playground|stories|__mocks__|mocks?|testdata|spikes?|docs?)\//i;
const COMPARED_SMELLS = new Set(['java/empty-catch', 'py/bare-except']);

const args = process.argv.slice(2);
const repo = args.find((a) => !a.startsWith('--'));
const runs = Number.parseInt((args.find((a) => a.startsWith('--runs=')) ?? '--runs=3').slice(7), 10);
if (!repo) {
  console.error('usage: node scripts/spikes/xlap-001/scan.mjs <repo-dir> [--runs=3]');
  process.exit(2);
}

const grammars = await ensureGrammarsLoaded();
const langs = new Set(ADAPTER_LANGUAGES);
const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean);
const skipped = { test: 0, generated: 0, nonProductionDir: 0, minifiedOrLarge: 0 };
const files = [];
for (const rel of tracked) {
  const language = languageForPath(rel);
  if (!langs.has(language)) continue;
  if (isGeneratedPath(rel)) { skipped.generated++; continue; }
  if (isTestPath(rel)) { skipped.test++; continue; }
  if (NON_PRODUCTION_DIR.test(rel)) { skipped.nonProductionDir++; continue; }
  const abs = path.join(repo, rel);
  let stat;
  try { stat = fs.statSync(abs); } catch { continue; }
  if (!stat.isFile() || stat.size > MAX_BYTES) { skipped.minifiedOrLarge++; continue; }
  const text = fs.readFileSync(abs, 'utf8');
  if (isMinifiedContent(text)) { skipped.minifiedOrLarge++; continue; }
  files.push({ rel, language, text });
}

let parseMs = Infinity;
let ruleMs = Infinity;
let result = null;
for (let run = 0; run < runs; run++) {
  let p = 0;
  let r = 0;
  const candidates = [];
  let handlerCount = 0;
  let lines = 0;
  for (const f of files) {
    lines += f.text.split('\n').length;
    const t0 = performance.now();
    parseSource({ language: f.language, text: f.text, paths: [f.rel] });
    p += performance.now() - t0;
    const tree = grammars.parse(f.language, f.text);
    try {
      const t1 = performance.now();
      const hs = handlers(tree, f.language);
      const judged = hs.map((h) => ({ h, v: swallowedException(h) }));
      r += performance.now() - t1;
      handlerCount += hs.length;
      for (const { h, v } of judged) if (v) candidates.push({ path: f.rel, ...h, ...v });
    } finally {
      tree.delete();
    }
  }
  parseMs = Math.min(parseMs, p);
  ruleMs = Math.min(ruleMs, r);
  result = { candidates, handlerCount, lines };
}

// Existing smells this rule would replace, on the same files.
const smells = [];
for (const f of files) {
  for (const s of detectSmells({ path: f.rel, language: f.language, content: f.text })) {
    if (COMPARED_SMELLS.has(s.ruleId)) smells.push({ path: f.rel, line: s.line, ruleId: s.ruleId });
  }
}

const textLines = new Map(files.map((f) => [f.rel, f.text.split('\n')]));
const detailed = result.candidates.map((c) => {
  const ls = textLines.get(c.path);
  const from = Math.max(0, c.startLine - 5);
  const to = Math.min(ls.length, c.endLine + 1);
  return {
    id: `${c.path}:${c.startLine}`,
    path: c.path,
    line: c.startLine,
    language: c.language,
    variant: c.variant,
    shown: c.shown,
    suppressedBy: c.suppressedBy,
    catchAll: c.catchAll,
    caughtTypes: c.caughtTypes,
    enclosingFunction: c.enclosingFunction,
    context: ls.slice(from, to).map((l, i) => `${String(from + i + 1).padStart(5)}  ${l}`.slice(0, 180)).join('\n'),
  };
});

const shownKeys = new Set(detailed.filter((d) => d.shown).map((d) => `${d.path}:${d.line}`));
const candidateKeys = new Set(detailed.map((d) => `${d.path}:${d.line}`));
const smellOnly = smells.filter((s) => !candidateKeys.has(`${s.path}:${s.line}`));
const count = (pred) => detailed.filter(pred).length;
const reasons = {};
for (const d of detailed) for (const r of d.suppressedBy) reasons[r] = (reasons[r] ?? 0) + 1;
const byLanguage = {};
for (const d of detailed) {
  const b = (byLanguage[d.language] ??= { shown: 0, suppressedEmpty: 0, fallback: 0 });
  if (d.shown) b.shown++;
  else if (d.variant === 'empty') b.suppressedEmpty++;
  else b.fallback++;
}

const name = path.basename(path.resolve(repo));
const outFile = path.join(os.tmpdir(), `xlap-001-${name}.json`);
fs.writeFileSync(outFile, JSON.stringify(detailed, null, 2));
const summary = {
  repo: name,
  head: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
  files: files.length,
  lines: result.lines,
  skipped,
  handlers: result.handlerCount,
  candidates: detailed.length,
  shown: count((d) => d.shown),
  suppressedEmpty: count((d) => !d.shown && d.variant === 'empty'),
  fallback: count((d) => d.variant === 'fallback'),
  suppressionReasons: reasons,
  byLanguage,
  smells: { total: smells.length, alsoShownByRule: smells.filter((s) => shownKeys.has(`${s.path}:${s.line}`)).length, notACandidate: smellOnly.length },
  runs,
  parseSourceMs: Math.round(parseMs),
  ruleMs: Math.round(ruleMs * 10) / 10,
  extraPercentOfParse: Number(((ruleMs / parseMs) * 100).toFixed(2)),
  findingsFile: outFile,
};
fs.writeFileSync(outFile.replace(/\.json$/, '.summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
