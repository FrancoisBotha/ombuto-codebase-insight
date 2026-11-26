// Scoped pre-change detector benchmark; never executes analysed source.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { clusterFingerprints } from '../src/worker/transform/duplication.js';
import { codeTokens, tokenSimilarity } from '../src/main/queries/qualityQueries.js';
import { fingerprintTokens } from '../src/worker/parse/fingerprints.js';

const measure = (name, build) => {
  const start = performance.now();
  const { rows, lines, files } = build();
  const groups = clusterFingerprints(rows);
  return { name, files, lines, candidateWindows: rows.length, groups: groups.length,
    verifiedCount: null, truncation: 'legacy detector does not report truncation',
    elapsedMs: performance.now() - start, peakRssKiB: process.resourceUsage().maxRSS };
};
const results = [measure('100k-line deterministic fingerprint fixture', () => {
  const rows = [];
  for (let f = 0; f < 2000; f++) for (let l = 1; l <= 46; l += 2) {
    rows.push({ path: `src/f${f}.js`, hash: (f < 200 ? f % 20 : f) * 100 + l, startLine: l, endLine: l + 4 });
  }
  return { rows, files: 2000, lines: 100000 };
})];
for (const root of process.argv.slice(2)) results.push(measure(root, () => {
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
console.log(JSON.stringify({ node: process.version, cpu: os.cpus()[0].model, platform: os.platform(), scope: 'Clustering microbenchmark and query-token src repository proxy; not full pipeline accuracy or extraction cost', results, probes }, null, 2));
