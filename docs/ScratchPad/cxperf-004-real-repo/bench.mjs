// CXPERF-004 closeout bench: times getComplexity on a copy of the real dcaeaf
// insight.db and compares its output with the pre-CXPERF-001 implementation.
// Usage: node bench.mjs <worktree> <dbPath> [--skip-old]
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const [, , worktree, dbPath, flag] = process.argv;
const require = createRequire(path.join(worktree, 'package.json'));
const Database = require('better-sqlite3');
const imp = (p) => import(pathToFileURL(p).href);
const NEW = await imp(path.join(worktree, 'src/main/queries/complexityQueries.js'));
const TREND = await imp(path.join(worktree, 'src/main/queries/trendQueries.js'));
const OLD = await imp(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), 'oldComplexityQueries.mjs'));

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
const sha = db.prepare('SELECT commit_sha FROM raw_snapshot ORDER BY analysed_at DESC, rowid DESC LIMIT 1').get().commit_sha;
console.log('node', process.version, 'sqlite', db.prepare('select sqlite_version() v').get().v, 'commit', sha);

const time = (fn) => {
  const t0 = process.hrtime.bigint();
  const r = fn();
  return { r, ms: Number(process.hrtime.bigint() - t0) / 1e6 };
};
const best3 = (fn) => {
  const runs = [time(fn), time(fn), time(fn)];
  return { r: runs[0].r, runs: runs.map((x) => +x.ms.toFixed(1)), best: +Math.min(...runs.map((x) => x.ms)).toFixed(1) };
};

const cases = [
  { name: 'screen 10/20', opts: { warn: 10, critical: 20, limit: 100 } },
  { name: 'screen 15/30', opts: { warn: 15, critical: 30, limit: 100 } },
  { name: 'help 10/20', opts: { warn: 10, critical: 20, limit: 50, moduleLimit: 10 } },
  { name: 'help 15/30', opts: { warn: 15, critical: 30, limit: 50, moduleLimit: 10 } },
];
const out = {};
for (const c of cases) {
  const b = best3(() => NEW.getComplexity(db, sha, c.opts));
  out[c.name] = b.r;
  console.log(`NEW ${c.name}: runs ${b.runs.join(', ')} ms -> best ${b.best} ms`);
}
const d = best3(() => TREND.getComplexityDeltas(db, sha, {}));
console.log(`getComplexityDeltas: runs ${d.runs.join(', ')} ms -> best ${d.best} ms (${d.r?.rows?.length ?? JSON.stringify(d.r).slice(0, 80)})`);

for (const name of ['screen 10/20', 'screen 15/30']) {
  const r = out[name];
  console.log(`\n== ${name} ==`);
  console.log('stats', JSON.stringify(r.stats));
  console.log('modules top 5', JSON.stringify(r.modules.slice(0, 5)));
  console.log('topFunctions top 5', JSON.stringify(r.topFunctions.slice(0, 5).map((f) => [f.qualifiedName ?? f.name, f.path, f.startLine, f.cyclomatic, f.cognitive, f.severity])));
}

if (flag !== '--skip-old') {
  for (const c of cases.slice(0, 2)) {
    const o = time(() => OLD.getComplexity(db, sha, c.opts));
    const same = isDeepStrictEqual(o.r, out[c.name]);
    console.log(`\nOLD ${c.name}: ${o.ms.toFixed(0)} ms (single run); identical to new: ${same}`);
    if (!same) {
      for (const k of Object.keys(o.r)) {
        if (!isDeepStrictEqual(o.r[k], out[c.name][k])) console.log('  differs:', k);
      }
    }
  }
}
db.close();
