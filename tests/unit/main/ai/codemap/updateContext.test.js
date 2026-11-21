// CMAP-002 (epic 26 §3, FR-166): update mode. The latest stored map, the
// files that changed since it, and the affected flows: previous flows whose
// entry_point reaches a changed file according to metric_flow_entry_file
// (blast radius).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { latestCodeMap, changedFiles, selectAffectedFlows } from '../../../../../src/main/ai/codemap/updateContext.js';
import { makeTempDb, seedCommit, COMMIT_A, COMMIT_B } from '../../queries/seedInsightDb.js';
import { seedFlowFixture, FILES, HTTP, MAIN, CLI, API } from './codemapFixture.js';

let t;
let db;
beforeEach(() => {
  t = makeTempDb();
  db = t.db;
});
afterEach(() => t.cleanup());

const sameBlobs = Object.fromEntries(FILES.map((p) => [p, `blob-${p}`]));

/** Previous commit B: the same files and blobs, except the given changes. */
function seedPrevious({ changed = [], removed = [], added = [] } = {}) {
  seedCommit(db, {
    commitSha: COMMIT_B,
    files: [...FILES.filter((p) => !added.includes(p)), ...removed].map((p) => ({
      path: p,
      content: `// old ${p}\n`,
      sha: changed.includes(p) ? `old-${p}` : sameBlobs[p] ?? `blob-${p}`,
    })),
  });
}

const PREVIOUS_MAP = {
  flows: [
    { id: 'startup', name: 'Start up', entry_point: MAIN },
    { id: 'sync', name: 'CLI sync', entry_point: CLI },
    { id: 'api', name: 'Public API', entry_point: API },
    { id: 'lost', name: 'Unanchored', entry_point: 'main:gone.js#<module>' },
    { id: 'none', name: 'No entry point' },
  ],
};

describe('changed files since the previous map', () => {
  it('diffs the analysed trees when the previous commit is still stored', () => {
    seedFlowFixture(db, { blobs: sameBlobs });
    seedPrevious({ changed: ['src/users.js'], removed: ['src/old.js'], added: ['lib/util.py'] });
    expect(changedFiles(db, COMMIT_A, { previousCommit: COMMIT_B })).toEqual(['lib/util.py', 'src/old.js', 'src/users.js']);
  });

  it('falls back to every file of the changed and new modules without the previous tree', () => {
    seedFlowFixture(db, { blobs: sameBlobs });
    const files = changedFiles(db, COMMIT_A, { previousCommit: 'f'.repeat(40), stale: { changed: ['lib'], added: ['bin'], removed: ['old'] } });
    expect(files).toEqual(['bin/cli.py', 'lib/util.py']);
  });

  it('leaves out excluded paths', () => {
    seedFlowFixture(db, { blobs: sameBlobs });
    seedPrevious({ changed: ['src/users.js', 'lib/util.py'] });
    expect(changedFiles(db, COMMIT_A, { previousCommit: COMMIT_B, excluded: ['lib/'] })).toEqual(['src/users.js']);
  });
});

describe('affected flows: blast radius from metric_flow_entry_file (AC11, AC12)', () => {
  it('selects the previous flows whose entry point reaches a changed file', () => {
    seedFlowFixture(db);
    const affected = selectAffectedFlows(db, COMMIT_A, PREVIOUS_MAP, ['src/users.js']);
    // MAIN reaches users.js; HTTP does too but no previous flow starts there; CLI and API do not.
    expect(affected).toEqual([{ id: 'startup', name: 'Start up', entryPoint: MAIN, files: ['src/users.js'] }]);
  });

  it('lists every changed file the entry point reaches, in flow order', () => {
    seedFlowFixture(db);
    const affected = selectAffectedFlows(db, COMMIT_A, PREVIOUS_MAP, ['src/db.js', 'lib/util.py', 'src/fmt.js']);
    expect(affected).toEqual([
      { id: 'startup', name: 'Start up', entryPoint: MAIN, files: ['src/db.js', 'src/fmt.js'] },
      { id: 'sync', name: 'CLI sync', entryPoint: CLI, files: ['lib/util.py'] },
      { id: 'api', name: 'Public API', entryPoint: API, files: ['src/db.js', 'src/fmt.js'] },
    ]);
  });

  it('selects nothing without changed files, a previous map or flow data', () => {
    seedFlowFixture(db);
    expect(selectAffectedFlows(db, COMMIT_A, PREVIOUS_MAP, [])).toEqual([]);
    expect(selectAffectedFlows(db, COMMIT_A, null, ['src/users.js'])).toEqual([]);
    expect(selectAffectedFlows(db, COMMIT_A, { flows: 'bad' }, ['src/users.js'])).toEqual([]);
    expect(selectAffectedFlows(db, COMMIT_B, PREVIOUS_MAP, ['src/users.js'])).toEqual([]);
    expect(selectAffectedFlows(db, COMMIT_A, { flows: [{ id: 'h', name: 'H', entry_point: HTTP }] }, ['README.md'])).toEqual([]);
  });
});

describe('the latest stored map', () => {
  function insertMap({ commit = COMMIT_A, status = 'ok', createdAt, map = { flows: [] }, lock = { commit: COMMIT_A, fingerprints: {} } }) {
    db.prepare(
      `INSERT INTO ai_code_map (commit_sha, mode, provider, model, created_at, duration_ms, worktree_dirty, status, map_json, lock_json, validation_json)
       VALUES (?, 'full', 'cli:claude', 'Claude Code', ?, 1, 0, ?, ?, ?, '{}')`,
    ).run(commit, createdAt, status, JSON.stringify(map), JSON.stringify(lock));
  }

  it('is the newest successful map, parsed; null when there is none', () => {
    seedFlowFixture(db);
    expect(latestCodeMap(db)).toBeNull();
    insertMap({ createdAt: 10, map: { flows: [{ id: 'a' }] } });
    insertMap({ createdAt: 20, map: { flows: [{ id: 'b' }] } });
    insertMap({ createdAt: 30, status: 'failed', map: { flows: [{ id: 'c' }] } });
    const latest = latestCodeMap(db);
    expect(latest).toMatchObject({ commitSha: COMMIT_A, createdAt: 20, map: { flows: [{ id: 'b' }] }, lock: { commit: COMMIT_A } });
    expect(typeof latest.id).toBe('number');
  });
});
