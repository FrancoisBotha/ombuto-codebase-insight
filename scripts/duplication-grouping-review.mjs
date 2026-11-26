// DUPACC-004 review sample: parses JavaScript under the given roots with the
// production parser and token extraction, then runs discovery, verification
// and grouping in memory (the same analyzeFingerprints the worker uses). It
// never executes analysed source. Prints the analysis envelope and the top
// groups for manual labelling (docs/Data Model/duplication-grouping.md).
//
//   node scripts/duplication-grouping-review.mjs [--top N] <root> [<root> ...]
import fs from 'node:fs';
import path from 'node:path';
import { loadGrammars } from '../src/worker/parse/grammarLoader.js';
import { parseSource } from '../src/worker/parse/extractSymbols.js';
import { analyzeFingerprints } from '../src/worker/transform/duplication.js';
import { isGeneratedPath } from '../src/shared/files/fileHeuristics.js';

const args = process.argv.slice(2);
const topAt = args.indexOf('--top');
const top = topAt >= 0 ? Number(args.splice(topAt, 2)[1]) : 25;
const grammars = await loadGrammars({ languages: ['javascript'] });

const rows = [];
let files = 0;
const start = performance.now();
for (const root of args) {
  const paths = fs.readdirSync(root, { recursive: true }).map(String)
    .filter(p => /\.(js|mjs)$/.test(p) && !isGeneratedPath(p.replaceAll('\\', '/'))).sort();
  for (const rel of paths) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    const r = parseSource({ language: 'javascript', text, grammars });
    if (r.status !== 'parsed') continue;
    files++;
    const p = path.join(path.basename(path.resolve(root)), rel).replaceAll('\\', '/');
    for (const f of r.evidenceFingerprints) rows.push({ path: p, blobSha: p, language: 'javascript', hash: f.hash,
      algorithmVersion: f.algorithmVersion, startToken: f.startToken, endToken: f.endToken, startLine: f.startLine,
      endLine: f.endLine, tokens: r.duplicationTokens.slice(f.startToken, f.endToken) });
  }
}
const parsedMs = performance.now() - start;
const t0 = performance.now();
const result = analyzeFingerprints(rows);
const groupMs = performance.now() - t0;
console.log(JSON.stringify({
  files, windows: rows.length, parsedMs: Math.round(parsedMs), groupMs: Math.round(groupMs),
  analysis: result.analysis, grouping: result.grouping, groups: result.clusters.length,
  top: result.clusters.slice(0, top).map(c => ({ id: c.clusterId, sharedTokens: c.sharedTokens, instances: c.instanceCount,
    kinds: [...new Set(c.evidence.map(e => e.matchKind))],
    at: c.instances.map(i => `${i.path}:${i.startLine}-${i.endLine}`) })),
}, null, 2));
