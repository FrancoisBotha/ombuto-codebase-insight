// The origin-note query (epic 32 §3, §8, PIPE-006): the open commit's run
// stage_switches, the commit dates of their origins, and the embedding
// coverage counted from raw_code_chunk against the commit's blobs.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getEmbedCoverage, getRunOrigin } from '../../../../src/main/queries/originQueries.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A, COMMIT_B } from './seedInsightDb.js';

const MODEL = 'test-embed';

function addChunk(db, blobSha, path, modelId = MODEL) {
  db.prepare(
    `INSERT INTO raw_code_chunk (blob_sha, path, start_line, end_line, symbol_name, chunk_kind, model_id, dimensions, vector)
     VALUES (?, ?, 1, 2, NULL, 'window', ?, 2, ?)`,
  ).run(blobSha, path, modelId, Buffer.alloc(8));
}

function setSwitches(db, runId, switches) {
  db.prepare('UPDATE pipeline_run SET stage_switches = ? WHERE id = ?').run(JSON.stringify(switches), runId);
}

const FILES = [
  { path: 'src/a.js', lines: 3 },
  { path: 'src/b.js', lines: 3 },
  { path: 'src/c.js', lines: 3 },
  { path: 'src/d.js', lines: 3 },
  { path: 'logo.png', binary: true },
  { path: 'dist/app.min.js', lines: 1, generated: true },
];
const blobOf = (commit, p) => fakeBlobSha(`${commit}:${p}`);

describe('getEmbedCoverage', () => {
  let t;
  beforeEach(() => { t = makeTempDb(); });
  afterEach(() => t.cleanup());

  it("counts the commit's embeddable files that have raw_code_chunk rows", () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
    addChunk(t.db, blobOf(COMMIT_A, 'src/a.js'), 'src/a.js');
    addChunk(t.db, blobOf(COMMIT_A, 'src/a.js'), 'src/a.js'); // two chunks, one file
    addChunk(t.db, blobOf(COMMIT_A, 'src/b.js'), 'src/b.js');
    addChunk(t.db, blobOf(COMMIT_A, 'src/c.js'), 'src/c.js');
    // Binary and generated files are never embedded, so they don't count.
    expect(getEmbedCoverage(t.db, COMMIT_A)).toEqual({ covered: 3, total: 4, pct: 75 });
  });

  it('counts only the given embedding model when one is passed', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
    addChunk(t.db, blobOf(COMMIT_A, 'src/a.js'), 'src/a.js', MODEL);
    addChunk(t.db, blobOf(COMMIT_A, 'src/b.js'), 'src/b.js', 'other-model');
    expect(getEmbedCoverage(t.db, COMMIT_A, { modelId: MODEL })).toEqual({ covered: 1, total: 4, pct: 25 });
    expect(getEmbedCoverage(t.db, COMMIT_A)).toEqual({ covered: 2, total: 4, pct: 50 });
  });

  it('is 100% when every file is embedded and null for a commit with no files', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES.slice(0, 2) });
    for (const f of FILES.slice(0, 2)) addChunk(t.db, blobOf(COMMIT_A, f.path), f.path);
    expect(getEmbedCoverage(t.db, COMMIT_A)).toEqual({ covered: 2, total: 2, pct: 100 });
    expect(getEmbedCoverage(t.db, COMMIT_B)).toBeNull();
  });

  it('rounds down, so a missing file never reads as 100%', () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ path: `f${i}.js`, lines: 1 }));
    seedCommit(t.db, { commitSha: COMMIT_A, files: many });
    for (const f of many.slice(0, 199)) addChunk(t.db, blobOf(COMMIT_A, f.path), f.path);
    expect(getEmbedCoverage(t.db, COMMIT_A)).toEqual({ covered: 199, total: 200, pct: 99 });
  });
});

describe('getRunOrigin', () => {
  let t;
  beforeEach(() => { t = makeTempDb(); });
  afterEach(() => t.cleanup());

  it("returns the open commit's run stage_switches ('{}' for an old run) and no coverage", () => {
    const { runId } = seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
    expect(getRunOrigin(t.db, COMMIT_A)).toEqual({ runId, commitSha: COMMIT_A, stageSwitches: {}, commits: {}, embedCoverage: null });
    expect(getRunOrigin(t.db, COMMIT_B)).toBeNull();
  });

  it('adds the commit date of each origin commit and the coverage while embed_code was off', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, committedAt: 1_700_000_000, files: FILES });
    const { runId } = seedCommit(t.db, { commitSha: COMMIT_B, committedAt: 1_700_200_000, files: FILES });
    addChunk(t.db, blobOf(COMMIT_B, 'src/a.js'), 'src/a.js');
    const switches = {
      dependencies: { state: 'carried', fromCommit: COMMIT_A },
      embed_code: { state: 'off', fromCommit: COMMIT_A },
      extract_history: { state: 'ran', fromCommit: null },
    };
    setSwitches(t.db, runId, switches);
    expect(getRunOrigin(t.db, COMMIT_B, { modelId: MODEL })).toEqual({
      runId,
      commitSha: COMMIT_B,
      stageSwitches: switches,
      commits: { [COMMIT_A]: 1_700_000_000 },
      embedCoverage: { covered: 1, total: 4, pct: 25 },
    });
  });

  it('reads the latest finished run of the commit, not one still running', () => {
    const { runId } = seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
    setSwitches(t.db, runId, { dependencies: { state: 'carried', fromCommit: COMMIT_B } });
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES, runStatus: 'running' });
    expect(getRunOrigin(t.db, COMMIT_A).runId).toBe(runId);
  });
});
