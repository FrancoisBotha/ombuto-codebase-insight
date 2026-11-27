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

  it('Transform stores the inline test modules on metric_file (TSAFE-007)', () => {
    const rows = db
      .prepare('SELECT path, inline_test_modules, inline_test_start_line, inline_test_end_line FROM metric_file WHERE commit_sha = ? ORDER BY path')
      .all(COMMIT_A);
    const byPath = Object.fromEntries(rows.map((r) => [r.path, r]));
    expect(byPath['src/port.rs']).toMatchObject({ inline_test_modules: 1, inline_test_start_line: 3, inline_test_end_line: 7 });
    expect(byPath['src/prod.rs']).toMatchObject({ inline_test_modules: 0, inline_test_start_line: null, inline_test_end_line: null });
    expect(byPath['src/plain.rs'].inline_test_modules).toBe(0);
  });

  it('reads inline-tested files from metric_file, never from source text (NFR-044, TSAFE-007)', () => {
    const log = [];
    const recording = new Proxy(db, {
      get(target, prop) {
        if (prop === 'prepare' || prop === 'exec') {
          return (sql, ...rest) => {
            log.push(String(sql));
            return target[prop](sql, ...rest);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    expect(getQualityStats(recording, COMMIT_A).tests.inlineTestedFiles).toBe(1);
    expect(getUntestedFiles(recording, COMMIT_A).inlineTested).toEqual([{ path: 'src/port.rs', startLine: 3, endLine: 7, modules: 1 }]);
    expect(log.length).toBeGreaterThan(0);
    for (const sql of log) expect(sql).not.toMatch(/raw_blob_content/i);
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
