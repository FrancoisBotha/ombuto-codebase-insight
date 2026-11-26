// Scoped pre-change detector benchmark; never executes analysed source.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { analyzeFingerprints } from '../src/worker/transform/duplication.js';
const baseline = process.argv.includes('--baseline');
// HEAD is the unchanged pre-DUPACC-003 detector in this uncommitted worktree.
let legacySource = fs.readFileSync(0, 'utf8').replace(/^\uFEFF/, '');
legacySource = legacySource.replace("'../../shared/files/fileHeuristics.js'", JSON.stringify(new URL('../src/shared/files/fileHeuristics.js', import.meta.url).href))
  .replace('export function clusterFingerprints(', 'export let candidateCount = 0;\nexport function clusterFingerprints(')
  .replace('  // 1. Occurrences per hash', '  candidateCount = 0;\n  // 1. Occurrences per hash')
  .replace('    fp.matches.push(', '    candidateCount++;\n    fp.matches.push(');
const legacy = await import(`data:text/javascript;base64,${Buffer.from(legacySource).toString('base64')}`);

import { codeTokens, tokenSimilarity } from '../src/main/queries/qualityQueries.js';
import { fingerprintTokens } from '../src/worker/parse/fingerprints.js';

const measure = (name, build) => {
  const start = performance.now();
  const { rows, lines, files } = build();
  const result = baseline ? { clusters: legacy.clusterFingerprints(rows), discovery: { candidateCount: legacy.candidateCount, status: 'unreported', reason: null } } : analyzeFingerprints(rows);
  const groups = result.clusters;
  const elapsedMs = performance.now() - start;
  const peakRssKiB = process.resourceUsage().maxRSS;
  const discovery = result.discovery;
  return { name, files, lines, candidateWindows: rows.length, groups: groups.length,
    verifiedCount: null, discovery, elapsedMs, peakRssKiB };
};
const results = [measure('100k-line deterministic fingerprint fixture', () => {
  const rows = [];
  for (let f = 0; f < 2000; f++) for (let l = 1; l <= 46; l += 2) {
    rows.push({ path: `src/f${f}.js`, hash: (f < 200 ? f % 20 : f) * 100 + l, startLine: l, endLine: l + 4 });
  }
  return { rows, files: 2000, lines: 100000 };
})];
for (const root of process.argv.slice(2).filter(arg => arg !== '--baseline')) results.push(measure(root, () => {
  const paths = fs.readdirSync(path.join(root, 'src'), { recursive: true }).filter(p => /\.(js|ts|mjs|vue)$/.test(p)).map(p => path.join('src', p));
  const rows = []; let lines = 0; let files = 0;
  for (const p of paths) {
    const full = path.join(root, p);
    if (!fs.existsSync(full)) continue;
    const source = fs.readFileSync(full, 'utf8');
    lines += source.split('\n').length; files++;
    // Query-token proxy, deliberately labelled: not a parser/pipeline benchmark.
    const tokens = source.split('\n').flatMap((line, i) => codeTokens(line, 'javascript').map(token => ({ token, startLine: i + 1, endLine: i + 1 })));
    rows.push(...fingerprintTokens(tokens).map(r => ({ path: p, ...r })));
  }
  return { rows, files, lines };
}));
const probes = [['reordered', 'a = b;', 'b = a;'], ['changed literal', 'send("allow");', 'send("deny");'], ['missing source', '', '']]
  .map(([name, a, b]) => ({ name, expectedExact: false, legacySimilarity: tokenSimilarity(codeTokens(a, 'javascript'), codeTokens(b, 'javascript')) }));
console.log(JSON.stringify({ detector: baseline ? 'pre-DUPACC-003' : 'bounded discovery', node: process.version, cpu: os.cpus()[0].model, platform: os.platform(), scope: 'Clustering microbenchmark and query-token src repository proxy; not full pipeline accuracy or extraction cost', results, probes }, null, 2));
