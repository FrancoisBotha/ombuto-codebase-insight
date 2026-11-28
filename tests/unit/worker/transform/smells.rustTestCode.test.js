// Herdr-shaped Rust test-code fixtures (TSAFE-001, epic 40 §4.1). Fixtures in
// tests/fixtures/smells/rust-test-code/:
//
//   src/port.rs          one production unwrap (line 2) and two inside a
//                        #[cfg(test)] mod tests (lines 12 and 15)
//   tests/cli.rs         a Cargo integration test file (unwrap on lines 5, 6)
//   src/many_unwraps.rs  production code with 40 unwrap calls (lines 3-42)
//   src/runtime.rs       a #[cfg(not(test))] module: production code (unwrap, line 4)
//
// Source fixture names avoid test-like names (*_test.rs, *_tests.rs), which
// isTestPath would treat as test files.
//
// Each block asserts the behaviour the epic wants once its owning ticket
// lands. A behaviour not built yet is `it.fails` with the owning ticket id in
// its name; the comment above it says what happens today. The owning ticket
// turns `it.fails` into `it` (and may move the assertion to the function it
// changes, keeping the fixture). Plain `it` blocks are controls that must
// hold before and after the epic.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { detectSmells } from '../../../../src/worker/transform/smells.js';
import { mapTestsToSources } from '../../../../src/worker/transform/testMapping.js';
import { isTestPath } from '../../../../src/worker/transform/fileMetrics.js';
import { rustTestRegions } from '../../../../src/worker/transform/rustTestRegions.js';
import { SUBSCORE_PROVIDERS } from '../../../../src/worker/report/providers.js';
import { openInsightDb } from '../../../../src/shared/db/insightDb.js';

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../fixtures/smells/rust-test-code');
const read = (rel) => fs.readFileSync(path.join(FIXTURES, rel), 'utf8');
const unwrapLines = (rel) =>
  detectSmells({ path: rel, language: 'rust', content: read(rel) })
    .filter((s) => s.ruleId === 'rust/unwrap')
    .map((s) => s.line);

describe('fixture shape', () => {
  it('port.rs holds unwrap calls inside a #[cfg(test)] mod tests', () => {
    // A Windows checkout with core.autocrlf=true gives the fixtures CRLF endings.
    const lines = read('src/port.rs').split(/\r?\n/);
    expect(lines[4]).toBe('#[cfg(test)]');
    expect(lines[5]).toBe('mod tests {');
    expect(lines[11]).toContain('.unwrap()');
    expect(lines[14]).toContain('.unwrap()');
  });

  it('tests/cli.rs is a test path', () => {
    expect(isTestPath('tests/cli.rs')).toBe(true);
  });

  it('runtime.rs holds a #[cfg(not(test))] module', () => {
    expect(read('src/runtime.rs').split(/\r?\n/)[0]).toBe('#[cfg(not(test))]');
  });
});

describe('smells skip test code (TSAFE-003)', () => {
  it('TSAFE-003: drops unwrap findings inside the #[cfg(test)] module, keeps production ones', () => {
    expect(unwrapLines('src/port.rs')).toEqual([2]);
  });

  // The test-path skip lives in Transform step 8, which does not call
  // detectSmells for a path isTestPath accepts; the tests/cli.rs assertion moved
  // to tests/unit/worker/transformSmells.test.js ("skips test code (TSAFE-003)").

  it('keeps findings in a #[cfg(not(test))] module (production code)', () => {
    expect(unwrapLines('src/runtime.rs')).toEqual([4]);
  });

  it('still lists all 40 unwrap occurrences of a production file', () => {
    expect(unwrapLines('src/many_unwraps.rs')).toEqual(Array.from({ length: 40 }, (_, i) => i + 3));
  });
});

describe('inline tests count as tests (TSAFE-004)', () => {
  const hasTest = (rel) =>
    mapTestsToSources({
      files: [{ path: rel, language: 'rust', isGenerated: false, inlineTestRegions: rustTestRegions(read(rel)) }],
    }).get(rel);

  it('TSAFE-004: marks a Rust file with a #[cfg(test)] module as tested', () => {
    expect(hasTest('src/port.rs')).toBe(1);
  });

  it('does not mark a file whose only cfg module is #[cfg(not(test))] as tested', () => {
    expect(hasTest('src/runtime.rs')).toBe(0);
  });
});

describe('per-file-rule scoring (TSAFE-005)', () => {
  const SHA = 'c'.repeat(40);
  let dirs = [];

  beforeAll(() => {
    dirs = [fs.mkdtempSync(path.join(os.tmpdir(), 'tsafe-repo-')), fs.mkdtempSync(path.join(os.tmpdir(), 'tsafe-ud-'))];
  });
  afterAll(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });

  /**
   * The quality score and smell pairs the quality provider computes for one
   * tested source file holding `findings`. Since XLAP-026 smells are not scored
   * (the antipatterns part replaced them), so any count leaves the score alone.
   */
  const smellsPart = (findings) => {
    const [repoDir, userDataPath] = dirs;
    const db = openInsightDb(repoDir, { userDataPath });
    try {
      db.prepare('DELETE FROM raw_snapshot').run();
      db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, 1, 1)').run(SHA, 'main');
      const ins = db.prepare('INSERT INTO metric_smell (commit_sha, path, line, language, rule_id, severity, message) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const s of findings) ins.run(SHA, 'src/many_unwraps.rs', s.line, s.language, s.ruleId, s.severity, s.message);
      const files = [{ path: 'src/many_unwraps.rs', loc: 44, isTest: false, hasTest: 1, todoCount: 0 }];
      const quality = SUBSCORE_PROVIDERS.find((p) => p.key === 'quality');
      const r = quality.compute({ db, commitSha: SHA, files });
      return { score: r.score, smellPairs: r.detail.smell_pairs, scoredParts: Object.keys(r.detail.parts) };
    } finally {
      db.close();
    }
  };

  // Before TSAFE-005: 0 for 40 findings (40 warning points per file against a
  // limit of 2) and 50 for 1. The it.fails marker was flipped in TSAFE-007.
  it('TSAFE-005: a file with 40 unwrap calls contributes the same score points as one with 1', () => {
    const all = detectSmells({ path: 'src/many_unwraps.rs', language: 'rust', content: read('src/many_unwraps.rs') });
    expect(all).toHaveLength(40);
    const many = smellsPart(all);
    expect(many).toEqual(smellsPart(all.slice(0, 1)));
    expect(many.smellPairs).toBe(1);
    expect(many.scoredParts).not.toContain('smells');
  });
});
