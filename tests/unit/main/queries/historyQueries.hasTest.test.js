// FLOW-005 (epic 27 FR-170): getHotspots carries each file's has_test as
// hasTest (true / false, null when not analysed) for the Hotspots untested mark.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getHotspots } from '../../../../src/main/queries/historyQueries.js';
import { makeTempDb, seedCommit, seedMetrics, COMMIT_A } from './seedInsightDb.js';

const FILES = [
  { path: 'README.md', content: '# Title\n' },
  { path: 'src/app.js', content: 'function a() {}\n' },
  { path: 'src/util.js', content: 'function b() {}\n' },
  { path: 'src/gen.js', content: 'function c() {}\n' },
];

describe('getHotspots hasTest (FLOW-005)', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
  });
  afterEach(() => t.cleanup());

  it('maps metric_file.has_test to hasTest', async () => {
    const { runId } = seedCommit(t.db, { commitSha: COMMIT_A, files: FILES });
    await seedMetrics(t.db, COMMIT_A, { runId });
    t.db.prepare('UPDATE metric_file SET has_test = 1 WHERE commit_sha = ? AND path = ?').run(COMMIT_A, 'src/util.js');
    t.db.prepare('UPDATE metric_file SET has_test = 0 WHERE commit_sha = ? AND path = ?').run(COMMIT_A, 'src/app.js');
    t.db.prepare('UPDATE metric_file SET has_test = NULL WHERE commit_sha = ? AND path = ?').run(COMMIT_A, 'README.md');
    t.db.prepare('UPDATE metric_file SET has_test = NULL WHERE commit_sha = ? AND path = ?').run(COMMIT_A, 'src/gen.js');
    // The complexity metric lists every source file; README.md is docs and is left out (SCORE-006).
    const byPath = new Map(getHotspots(t.db, COMMIT_A, { metric: 'complexity' }).files.map((f) => [f.path, f]));
    expect(byPath.get('src/util.js').hasTest).toBe(true);
    expect(byPath.get('src/app.js').hasTest).toBe(false);
    expect(byPath.get('src/gen.js').hasTest).toBeNull();
    expect(byPath.has('README.md')).toBe(false);
  });
});
