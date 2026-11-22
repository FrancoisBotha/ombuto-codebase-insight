#!/usr/bin/env node
// SECF-001 spike: joins scan.mjs's findings (with reach.mjs's reach) and the
// manual verdicts in labels.json into results.json.
//
// Precision is measured on high-confidence findings only (epic 29 NFR-059):
// every high finding must have a verdict in labels.json (`tp` or `fp`, keyed
// by repo, path, line and rule), or this script fails. Medium findings are
// counted per rule, and the labelled ones are reported too, but they don't
// enter the precision figure.
//
// Usage: node scripts/spikes/secf-001/summarise.mjs <reference-repo-name> <repo-name>...
//   (names as scan.mjs prints them; its output files are read from the OS temp dir)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const [reference, ...others] = process.argv.slice(2);
if (!reference) {
  console.error('usage: node scripts/spikes/secf-001/summarise.mjs <reference-repo-name> <repo-name>...');
  process.exit(2);
}
const labels = JSON.parse(fs.readFileSync(path.join(HERE, 'labels.json'), 'utf8'));
const verdictOf = (repo, f) => labels.find((l) => l.repo === repo && l.path === f.path && l.line === f.startLine && l.ruleId === f.ruleId);
const read = (repo, suffix) => JSON.parse(fs.readFileSync(path.join(os.tmpdir(), `secf-001-${repo}${suffix}`), 'utf8'));

const missing = [];
const corpus = [];
const precision = [];
const mediumLabelled = [];
for (const repo of [reference, ...others]) {
  const summary = read(repo, '.summary.json');
  const findings = read(repo, '.json');
  const level = (f) => f.confidenceWithReach ?? f.confidence;
  const highs = findings.filter((f) => level(f) === 'high');
  const verdicts = highs.map((f) => ({ f, v: verdictOf(repo, f) }));
  for (const { f, v } of verdicts) if (!v) missing.push(`${repo} ${f.path}:${f.startLine} ${f.ruleId}`);
  const tp = verdicts.filter(({ v }) => v?.verdict === 'tp').length;
  precision.push({
    repo,
    head: summary.head,
    highFindings: highs.length,
    highFromSameFunctionSource: findings.filter((f) => f.confidence === 'high').length,
    highFromReach: highs.filter((f) => f.confidence !== 'high').length,
    truePositives: tp,
    // No high findings means no precision to measure, not 100%.
    precision: highs.length ? Number((tp / highs.length).toFixed(4)) : null,
    vendoredHighs: verdicts.filter(({ v }) => v?.vendored).length,
    reachKnown: summary.byConfidenceWithReach !== null,
    findings: verdicts.map(({ f, v }) => ({ path: f.path, line: f.startLine, ruleId: f.ruleId, argKind: f.argKind, reach: f.reach ?? null, verdict: v?.verdict ?? null, reason: v?.reason ?? null })),
  });
  for (const f of findings.filter((x) => level(x) === 'medium')) {
    const v = verdictOf(repo, f);
    if (v) mediumLabelled.push({ repo, path: f.path, line: f.startLine, ruleId: f.ruleId, verdict: v.verdict, reason: v.reason });
  }
  corpus.push({
    repo,
    head: summary.head,
    files: summary.files,
    lines: summary.lines,
    findings: summary.findings,
    byConfidence: summary.byConfidenceWithReach ?? summary.byConfidence,
    byRule: Object.fromEntries(Object.entries(summary.byRule)),
  });
}
if (missing.length) {
  console.error(`label these high findings in labels.json first:\n  ${missing.join('\n  ')}`);
  process.exit(1);
}

const ref = read(reference, '.summary.json');
const totalHigh = precision.reduce((n, p) => n + p.highFindings, 0);
const totalTp = precision.reduce((n, p) => n + p.truePositives, 0);
const totalVendored = precision.reduce((n, p) => n + p.vendoredHighs, 0);
const results = {
  ticket: 'SECF-001',
  measuredOn: new Date().toISOString().slice(0, 10),
  environment: `Node ${process.version}, ${os.platform()} ${os.arch()}, ${os.cpus()[0]?.model ?? 'unknown CPU'}`,
  catalogueVersions: Object.fromEntries(['javascript', 'python'].map((n) => [n, JSON.parse(fs.readFileSync(path.join(HERE, '../../../src/shared/security/rules', `${n}.json`), 'utf8')).version])),
  ladder: 'spike ladder (scripts/spikes/secf-001/ladder.mjs): same-function request source, or a non-literal argument in a file reached from a production entry point (file-level metric_flow_file.reach_prod), is high',
  precision,
  precisionOverall: { highFindings: totalHigh, truePositives: totalTp, precision: totalHigh ? Number((totalTp / totalHigh).toFixed(4)) : null, target: 0.8 },
  // The same figure once vendored third-party copies are left out, as ticket 5 must do (see the spike note).
  precisionExcludingVendored: {
    highFindings: totalHigh - totalVendored,
    truePositives: totalTp,
    precision: totalHigh - totalVendored ? Number((totalTp / (totalHigh - totalVendored)).toFixed(4)) : null,
    target: 0.8,
  },
  mediumLabelled,
  timing: {
    referenceRepo: reference,
    head: ref.head,
    files: ref.files,
    lines: ref.lines,
    runs: ref.runs,
    matcherMs: ref.matcherMs,
    parseSourceMs: ref.parseSourceMs,
    extractFilesMs: ref.extractFilesMs,
    extraPercent: ref.extraPercentOfExtractFiles ?? ref.extraPercentOfParse,
    extraPercentOfParse: ref.extraPercentOfParse,
    targetPercent: 15,
    otherRepos: others.map((r) => {
      const s = read(r, '.summary.json');
      return { repo: r, matcherMs: s.matcherMs, parseSourceMs: s.parseSourceMs, extractFilesMs: s.extractFilesMs, extraPercentOfExtractFiles: s.extraPercentOfExtractFiles, extraPercentOfParse: s.extraPercentOfParse };
    }),
  },
  corpus,
};
fs.writeFileSync(path.join(HERE, 'results.json'), `${JSON.stringify(results, null, 2)}\n`);
console.log(JSON.stringify({ precisionOverall: results.precisionOverall, perRepo: precision.map((p) => [p.repo, p.highFindings, p.truePositives]), timing: { extraPercent: results.timing.extraPercent, extraPercentOfParse: results.timing.extraPercentOfParse } }, null, 2));
