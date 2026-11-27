// Inline-tested files on the Tests tab (TSAFE-006, epic 40 §4.6): Rust source
// files whose has_test = 1 comes from an inline #[cfg(test)] module are listed
// apart (getUntestedFiles.inlineTested) and counted in the stat strip
// (getQualityStats.tests.inlineTestedFiles). The help chatbot's screen context
// states the same rules as the screen: test code is not checked for smells,
// each rule counts once per file, and inline tests count as tests.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getQualityStats, getUntestedFiles } from '../../../../src/main/queries/qualityQueries.js';
import { buildScreenContext } from '../../../../src/main/help/screenContext.js';
import { invalidateDuplicationCaches } from '../../../../src/main/queries/duplicationQueries.js';
import { makeTempDb, seedCommit, seedMetrics, COMMIT_A } from './seedInsightDb.js';

const lines = (arr) => `${arr.join('\n')}\n`;

const FILES = [
  // Inline test module (lines 3-7): tested by inline tests.
  { path: 'src/port.rs', language: 'rust', content: lines(['pub fn port() -> u16 { 80 }', '', '#[cfg(test)]', 'mod tests {', '    #[test]', '    fn p() { assert_eq!(super::port(), 80); }', '}']) },
  // Production-only cfg: not a test module, so untested.
  { path: 'src/prod.rs', language: 'rust', content: lines(['#[cfg(not(test))]', 'mod real {', '    pub fn f() {}', '}']) },
  // No tests at all.
  { path: 'src/plain.rs', language: 'rust', content: lines(['pub fn plain() {}']) },
  { path: 'src/main.rs', language: 'rust', content: lines(['mod port;', 'mod prod;', 'mod plain;', 'fn main() {}']) },
];

async function seed(db) {
  const { runId } = seedCommit(db, { commitSha: COMMIT_A, files: FILES, stages: { transform: { status: 'done' } } });
  db.prepare("UPDATE raw_blob SET parse_status = 'parsed' WHERE is_generated = 0").run();
  await seedMetrics(db, COMMIT_A, { runId });
}

describe('qualityQueries · inline-tested files (TSAFE-006)', () => {
  let t;
  let db;
  beforeEach(async () => {
    t = makeTempDb();
    db = t.db;
    invalidateDuplicationCaches();
    await seed(db);
  });
  afterEach(() => t.cleanup());

  it('counts files tested by inline tests in the stat strip', () => {
    const s = getQualityStats(db, COMMIT_A);
    expect(s.tests.inlineTestedFiles).toBe(1);
  });

  it('lists inline-tested files on the Tests tab with the test module lines', () => {
    const r = getUntestedFiles(db, COMMIT_A);
    expect(r.inlineTestedFiles).toBe(1);
    expect(r.inlineTested).toEqual([{ path: 'src/port.rs', startLine: 3, endLine: 7, modules: 1 }]);
    expect(r.files.map((f) => f.path)).not.toContain('src/port.rs');
    expect(r.files.map((f) => f.path)).toContain('src/plain.rs');
    expect(r.files.map((f) => f.path)).toContain('src/prod.rs');
  });

  it('screen context states the Type Safety rules and inline tests', () => {
    const types = buildScreenContext(db, { screen: 'quality', tab: 'types' }, { commitSha: COMMIT_A });
    expect(types.text).toMatch(/Test files and Rust #\[cfg\(test\)\] modules are not checked/);
    expect(types.text).toMatch(/once per file/);
    const tests = buildScreenContext(db, { screen: 'quality', tab: 'tests' }, { commitSha: COMMIT_A });
    expect(tests.text).toMatch(/inline tests/i);
    expect(tests.text).toContain('src/port.rs');
  });
});
