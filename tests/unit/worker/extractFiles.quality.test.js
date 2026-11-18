// Extract files writes raw_fingerprint and raw_todo per blob (CQUAL-001,
// FR-042, NFR-012): parsed source blobs get rows keyed by blob_sha;
// generated, vendored and binary blobs get none; a blob already fingerprinted
// by an earlier run is not fingerprinted again.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';

const SOURCE_JS = `// TODO: split this function
export function total(items, rate) {
  let sum = 0;
  for (const item of items) {
    if (item.price > 10 && item.qty > 0) {
      sum += item.price * item.qty * rate; // FIXME rounding
    } else {
      sum += item.price;
    }
  }
  const label = "HACK: not a comment";
  return { sum, count: items.length, label };
}
`;

const SOURCE_PY = `# XXX: python todo
def total(items, rate):
    total = 0
    for item in items:
        if item.price > 10 and item.qty > 0:
            total += item.price * item.qty * rate
        else:
            total += item.price
    return total
`;

const FILES = {
  'src/total.js': SOURCE_JS,
  'src/total.py': SOURCE_PY,
  // Same content as src/total.js would share its blob, so vary it a little.
  'vendor/lib/total.js': `${SOURCE_JS}// vendored copy\n`,
  'third_party/total.py': `${SOURCE_PY}# third party\n`,
  'dist/bundle.min.js': `// TODO generated\n${'function a(){if(1){}}'.repeat(200)}\n`,
};
const BINARY_FILE = 'assets/blob.bin';

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-quality-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  fs.mkdirSync(path.join(dir, path.dirname(BINARY_FILE)), { recursive: true });
  fs.writeFileSync(path.join(dir, BINARY_FILE), Buffer.concat([Buffer.from([0x00, 0x01]), Buffer.from('// TODO in binary\n')]));
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  const headSha = (await git.revparse(['HEAD'])).trim();
  const lsTree = await git.raw(['ls-tree', '-r', '-z', 'HEAD']);
  const blobs = new Map();
  for (const rec of lsTree.split('\0').filter(Boolean)) {
    const [meta, p] = rec.split('\t');
    blobs.set(p, meta.split(' ')[2]);
  }
  return { dir, headSha, blobs };
}

describe('extractFiles · raw_fingerprint and raw_todo', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;

  beforeAll(async () => {
    fixture = await makeFixtureRepo();
    grammars = await loadGrammars({ languages: ['javascript', 'python'] });
  });
  afterAll(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

  beforeEach(() => {
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
  });
  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
  });

  const run = () =>
    runPipeline({
      db,
      stages: [{ id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) }],
      post: () => {},
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.headSha, branch: 'main' },
    });
  const sha = (p) => fixture.blobs.get(p);
  const fingerprintsOf = (p) => db.prepare('SELECT hash, start_line, end_line FROM raw_fingerprint WHERE blob_sha = ? ORDER BY start_line, hash').all(sha(p));
  const todosOf = (p) => db.prepare('SELECT line, tag, text FROM raw_todo WHERE blob_sha = ? ORDER BY line').all(sha(p));

  it('writes raw_fingerprint rows per parsed blob with hash, start_line and end_line', () => {
    expect(run().status).toBe('done');
    for (const p of ['src/total.js', 'src/total.py']) {
      const fps = fingerprintsOf(p);
      expect(fps.length, p).toBeGreaterThan(0);
      for (const f of fps) {
        expect(Number.isInteger(f.hash)).toBe(true);
        expect(f.start_line).toBeGreaterThanOrEqual(1);
        expect(f.end_line).toBeGreaterThanOrEqual(f.start_line);
      }
    }
  });

  it('writes raw_todo rows for comment tags only, with tag, trimmed text and line', () => {
    run();
    expect(todosOf('src/total.js')).toEqual([
      { line: 1, tag: 'TODO', text: 'split this function' },
      { line: 6, tag: 'FIXME', text: 'rounding' },
    ]);
    expect(todosOf('src/total.py')).toEqual([{ line: 1, tag: 'XXX', text: 'python todo' }]);
  });

  it('generated, vendored and binary blobs produce no raw_fingerprint or raw_todo rows', () => {
    run();
    for (const p of ['vendor/lib/total.js', 'third_party/total.py', 'dist/bundle.min.js', BINARY_FILE]) {
      expect(fingerprintsOf(p), p).toEqual([]);
      expect(todosOf(p), p).toEqual([]);
    }
  });

  it('rows are keyed by blob_sha: re-analysis does not re-fingerprint an unchanged blob', () => {
    const first = run();
    const before = { fps: fingerprintsOf('src/total.js'), todos: todosOf('src/total.js') };
    // Tamper with the stored rows: if the blob were fingerprinted again, the
    // marker rows would be replaced by freshly computed ones.
    db.prepare('UPDATE raw_fingerprint SET hash = -1 WHERE blob_sha = ? AND start_line = ? AND hash = ?').run(
      sha('src/total.js'),
      before.fps[0].start_line,
      before.fps[0].hash,
    );
    const second = run();
    expect(second.status).toBe('done');
    const after = fingerprintsOf('src/total.js');
    expect(after.length).toBe(before.fps.length);
    expect(after.some((f) => f.hash === -1)).toBe(true);
    expect(todosOf('src/total.js')).toEqual(before.todos);
    expect(second.stages[0].rowsWritten).toBe(first.stages[0].rowsWritten);
  });
});
