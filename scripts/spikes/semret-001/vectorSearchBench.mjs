// SEMRET-001 storage and query-latency bench (AC4): brute-force cosine in JS
// (what the pipeline worker would do) against sqlite-vec's vec0 table.
//
//   node scripts/spikes/semret-001/vectorSearchBench.mjs [--dims 768] [--sizes 1000,10000,50000,150000]
//
// sqlite-vec is NOT a dependency of the app. The bench loads its Windows
// extension from SQLITE_VEC_PATH, default
// %LOCALAPPDATA%\semret-001-sqlite-vec\node_modules\sqlite-vec-windows-x64\vec0.dll
// (installed there with `npm install sqlite-vec` in that folder, outside the
// repo). Vectors are seeded random unit vectors: both mechanisms scan every
// row, so latency does not depend on the content.
//
// The chunk table mirrors what epic 16 ticket 3 would add (blob, line range,
// model id, vector BLOB); the name is a spike name, not a schema proposal.
import Database from 'better-sqlite3';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalise, quantiseInt8, summariseMs, topK } from './vectorMath.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const RESULTS = path.join(here, 'results.json');
const args = process.argv.slice(2);
const arg = (name, dflt) => (args.includes(name) ? args[args.indexOf(name) + 1] : dflt);
const DIMS = Number(arg('--dims', '768'));
const SIZES = arg('--sizes', '1000,10000,50000,150000').split(',').map(Number);
const QUERIES = 30;
const K = 10;
const VEC_PATH =
  process.env.SQLITE_VEC_PATH ??
  path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), 'semret-001-sqlite-vec/node_modules/sqlite-vec-windows-x64/vec0.dll');

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomUnit(rand, dims) {
  const v = new Float32Array(dims);
  for (let i = 0; i < dims; i++) v[i] = rand() * 2 - 1;
  return normalise(v);
}

const blobOf = (f32) => Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength);
const sha = (i) => i.toString(16).padStart(40, '0');

function fileBytes(db, file) {
  db.pragma('wal_checkpoint(TRUNCATE)');
  return fs.statSync(file).size;
}

function measure(n, dir) {
  const rand = prng(n);
  const vectors = Array.from({ length: n }, () => randomUnit(rand, DIMS));
  const queries = Array.from({ length: QUERIES }, () => randomUnit(rand, DIMS));
  const row = { chunks: n, dims: DIMS };

  // --- storage: metadata only, + float32 BLOB, + int8 BLOB ---
  const sizes = {};
  for (const variant of ['meta', 'f32', 'int8']) {
    const file = path.join(dir, `${variant}-${n}.db`);
    const db = new Database(file);
    db.exec(`CREATE TABLE spike_chunk (
      chunk_id INTEGER PRIMARY KEY,
      blob_sha TEXT NOT NULL,
      start_line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      model_id TEXT NOT NULL,
      vector BLOB
    )`);
    const ins = db.prepare('INSERT INTO spike_chunk (blob_sha, start_line, end_line, model_id, vector) VALUES (?, ?, ?, ?, ?)');
    db.transaction(() => {
      vectors.forEach((v, i) => {
        let blob = null;
        if (variant === 'f32') blob = blobOf(v);
        if (variant === 'int8') {
          const q = quantiseInt8(v);
          blob = Buffer.concat([Buffer.from(new Float32Array([q.scale]).buffer), Buffer.from(q.values.buffer)]);
        }
        ins.run(sha(Math.floor(i / 8)), (i % 8) * 20 + 1, (i % 8) * 20 + 20, 'model-id-q8_0', blob);
      });
    })();
    db.exec('VACUUM');
    sizes[variant] = fileBytes(db, file);

    if (variant === 'f32') {
      // Brute force, cold: read every vector from SQLite into one matrix.
      const t0 = performance.now();
      const rows = db.prepare('SELECT chunk_id, vector FROM spike_chunk').raw().all();
      const matrix = new Float32Array(rows.length * DIMS);
      rows.forEach(([, b], i) => matrix.set(new Float32Array(b.buffer, b.byteOffset, DIMS), i * DIMS));
      const loadMs = performance.now() - t0;
      const ms = queries.map((q) => {
        const t = performance.now();
        topK(matrix, DIMS, q, K);
        return performance.now() - t;
      });
      row.bruteForce = { ...summariseMs(ms), loadMs: round(loadMs), residentMb: round(matrix.byteLength / 1024 ** 2) };
      row._bruteTop = topK(matrix, DIMS, queries[0], K).map((t) => t.index + 1);
    }
    db.close();
  }
  row.storage = {
    metadataBytesPerChunk: Math.round(sizes.meta / n),
    bytesPerChunk: Math.round(sizes.f32 / n),
    int8BytesPerChunk: Math.round(sizes.int8 / n),
    float32DbMb: round(sizes.f32 / 1024 ** 2),
    int8DbMb: round(sizes.int8 / 1024 ** 2),
  };

  // --- sqlite-vec vec0 ---
  const vfile = path.join(dir, `vec-${n}.db`);
  const vdb = new Database(vfile);
  vdb.loadExtension(VEC_PATH);
  row.sqliteVecVersion = vdb.prepare('SELECT vec_version() AS v').get().v;
  vdb.exec(`CREATE VIRTUAL TABLE vec_chunk USING vec0(embedding float[${DIMS}] distance_metric=cosine)`);
  const vins = vdb.prepare('INSERT INTO vec_chunk (rowid, embedding) VALUES (?, ?)');
  const ti = performance.now();
  vdb.transaction(() => vectors.forEach((v, i) => vins.run(BigInt(i + 1), blobOf(v))))();
  const insertMs = performance.now() - ti;
  vdb.exec('VACUUM');
  const vbytes = fileBytes(vdb, vfile);
  const knn = vdb.prepare('SELECT rowid, distance FROM vec_chunk WHERE embedding MATCH ? AND k = ?');
  const vms = queries.map((q) => {
    const t = performance.now();
    knn.all(blobOf(q), K);
    return performance.now() - t;
  });
  const vecTop = knn.all(blobOf(queries[0]), K).map((r) => Number(r.rowid));
  row.sqliteVec = { ...summariseMs(vms), insertMs: round(insertMs), bytesPerChunk: Math.round(vbytes / n), dbMb: round(vbytes / 1024 ** 2) };
  row.top10Agreement = row._bruteTop.filter((id) => vecTop.includes(id)).length / K;
  delete row._bruteTop;
  vdb.close();
  return row;
}

function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'semret-001-vec-'));
  try {
    const rows = [];
    for (const n of SIZES) {
      log(`n=${n} dims=${DIMS}`);
      const r = measure(n, dir);
      log(JSON.stringify(r));
      rows.push(r);
    }
    const results = fs.existsSync(RESULTS) ? JSON.parse(fs.readFileSync(RESULTS, 'utf8')) : {};
    results.vectorSearch = {
      dims: DIMS,
      sizes: SIZES,
      k: K,
      queries: QUERIES,
      note: 'brute force = JS scan of a Float32Array loaded once from SQLite BLOBs (loadMs is that one-off read); sqlite-vec = vec0 virtual table KNN (also an exhaustive scan in 0.1.x). Sizes in chunks; at the measured ~0.087 chunks/line, 10k chunks ≈ 115k lines and 150k chunks ≈ 1.7M lines.',
      rows,
    };
    fs.writeFileSync(RESULTS, `${JSON.stringify(results, null, 2)}\n`);
    log('wrote', RESULTS);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main();
