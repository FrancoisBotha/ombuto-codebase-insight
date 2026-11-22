#!/usr/bin/env node
// SECF-001 spike: runs the TS/JS and Python security catalogues over a real
// repository and measures what matching would add to Extract files.
//
// For every tracked TS/JS/TSX/Python file (generated, vendored and minified
// files skipped, as Extract files does), it times parseSource — the per-blob
// parse and extraction work of the Extract files stage — and, separately,
// matchSource on a tree of the same text (the parse itself is not counted
// for the matcher, because in the pipeline the matcher reuses the tree
// parseSource already built). The ratio of the two is the matcher's extra
// cost relative to the parse step; relative to the whole stage (which also
// reads blobs from git and writes SQLite) it is lower still.
//
// Findings are written with their code line to a JSON file in the OS temp dir
// for manual labelling (plus a .summary.json with the counts and timings);
// neither is part of the repo. When reach.mjs has been run for the repo, its
// saved reach and Extract files stage time are joined in. summarise.mjs turns
// these files and labels.json into results.json, which holds only counts,
// rule ids and path:line verdicts, never code.
//
// Usage:
//   node scripts/spikes/secf-001/scan.mjs <repo-dir> [--runs=3]
// The repository is read only: files come from `git ls-files` and are never
// executed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { ensureGrammarsLoaded } from '../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../src/worker/parse/extractSymbols.js';
import { languageForPath } from '../../../src/shared/files/languageByExtension.js';
import { isGeneratedPath, isMinifiedContent } from '../../../src/shared/files/fileHeuristics.js';
import { compileCatalogue, matchSource } from '../../../src/shared/security/matcher.js';
import { applyReach, confidenceFor, reachFileFor } from './ladder.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const CATALOGUES = ['javascript', 'python'].map((n) => JSON.parse(fs.readFileSync(path.join(ROOT, 'src/shared/security/rules', `${n}.json`), 'utf8')));
const MAX_BYTES = 1024 * 1024;

const args = process.argv.slice(2);
const repo = args.find((a) => !a.startsWith('--'));
const runs = Number.parseInt((args.find((a) => a.startsWith('--runs=')) ?? '--runs=3').slice(7), 10);
if (!repo) {
  console.error('usage: node scripts/spikes/secf-001/scan.mjs <repo-dir> [--runs=3]');
  process.exit(2);
}

const grammars = await ensureGrammarsLoaded();
const compiled = CATALOGUES.map((c) => compileCatalogue(c, grammars));
const rulesById = new Map(CATALOGUES.flatMap((c) => c.rules.map((r) => [r.id, r])));
const catalogueFor = (language) => compiled.find((c) => c.languages.has(language)) ?? null;

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: repo, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }).split('\0').filter(Boolean);
const files = [];
for (const rel of tracked) {
  const language = languageForPath(rel);
  if (!catalogueFor(language) || isGeneratedPath(rel)) continue;
  const abs = path.join(repo, rel);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    continue;
  }
  if (!stat.isFile() || stat.size > MAX_BYTES) continue;
  const text = fs.readFileSync(abs, 'utf8');
  if (isMinifiedContent(text)) continue;
  files.push({ rel, language, text });
}

let parseMs = Infinity;
let matchMs = Infinity;
let findings = [];
let lines = 0;
for (let run = 0; run < runs; run++) {
  let p = 0;
  let m = 0;
  const out = [];
  lines = 0;
  for (const f of files) {
    lines += f.text.split('\n').length;
    const t0 = performance.now();
    parseSource({ language: f.language, text: f.text, paths: [f.rel] });
    p += performance.now() - t0;
    const tree = grammars.parse(f.language, f.text);
    try {
      const t1 = performance.now();
      const matches = matchSource({ catalogue: catalogueFor(f.language), language: f.language, path: f.rel, text: f.text, tree });
      m += performance.now() - t1;
      for (const x of matches) out.push({ path: f.rel, ...x });
    } finally {
      tree.delete();
    }
  }
  parseMs = Math.min(parseMs, p);
  matchMs = Math.min(matchMs, m);
  findings = out;
}

const textLines = new Map(files.map((f) => [f.rel, f.text.split('\n')]));
const detailed = findings.map((x) => {
  const rule = rulesById.get(x.ruleId);
  return { ...x, confidence: confidenceFor(x, rule), code: textLines.get(x.path)[x.startLine - 1].trim().slice(0, 200) };
});
const byConfidence = { high: 0, medium: 0, low: 0 };
const byRule = {};
for (const d of detailed) {
  byConfidence[d.confidence]++;
  byRule[d.ruleId] = byRule[d.ruleId] ?? { high: 0, medium: 0, low: 0 };
  byRule[d.ruleId][d.confidence]++;
}
// Join the reach saved by reach.mjs, when it has been run for this repo.
let withReach = null;
let extractFilesMs = null;
if (fs.existsSync(reachFileFor(repo))) {
  const saved = JSON.parse(fs.readFileSync(reachFileFor(repo), 'utf8'));
  withReach = applyReach(detailed, saved.reach, rulesById);
  extractFilesMs = saved.stageMs?.extract_files ?? null;
}
const outFile = path.join(os.tmpdir(), `secf-001-${path.basename(path.resolve(repo))}.json`);
fs.writeFileSync(outFile, JSON.stringify(detailed, null, 2));

const summary = {
  repo: path.basename(path.resolve(repo)),
  head: execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
  files: files.length,
  lines,
  runs,
  parseSourceMs: Math.round(parseMs),
  matcherMs: Math.round(matchMs),
  extraPercentOfParse: Number(((matchMs / parseMs) * 100).toFixed(1)),
  extractFilesMs,
  extraPercentOfExtractFiles: extractFilesMs ? Number(((matchMs / extractFilesMs) * 100).toFixed(1)) : null,
  findings: detailed.length,
  byConfidence,
  byConfidenceWithReach: withReach,
  byRule,
  findingsFile: outFile,
};
fs.writeFileSync(outFile.replace(/\.json$/, '.summary.json'), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
