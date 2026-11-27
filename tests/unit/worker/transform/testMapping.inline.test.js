// Rust inline test modules count as tests (TSAFE-004, epic 40 §4.4): a Rust
// source file with at least one rustTestRegions range has has_test = 1 with
// or without a separate test file, and the reason is 'inline'.
import { describe, it, expect } from 'vitest';
import { mapTestsToSources, testReasons } from '../../../../src/worker/transform/testMapping.js';

const REGION = [{ startLine: 5, endLine: 9 }];
const rs = (path, inlineTestRegions) => ({ path, language: 'rust', isGenerated: false, ...(inlineTestRegions ? { inlineTestRegions } : {}) });

describe('mapTestsToSources · Rust inline tests', () => {
  it('returns 1 for a Rust source file with an inline test region and no separate test file', () => {
    expect(mapTestsToSources({ files: [rs('src/port.rs', REGION)] }).get('src/port.rs')).toBe(1);
  });

  it('returns 1 when a separate test file also maps to it', () => {
    const files = [rs('src/port.rs', REGION), rs('tests/port.rs')];
    expect(mapTestsToSources({ files }).get('src/port.rs')).toBe(1);
  });

  it('returns 0 for a Rust source file with no regions (empty list or missing) and no test file', () => {
    const map = mapTestsToSources({ files: [rs('src/a.rs', []), rs('src/b.rs')] });
    expect(map.get('src/a.rs')).toBe(0);
    expect(map.get('src/b.rs')).toBe(0);
  });

  it('ignores regions on non-Rust, test, generated and vendored files', () => {
    const files = [
      { path: 'src/a.js', language: 'javascript', isGenerated: false, inlineTestRegions: REGION },
      rs('tests/cli.rs', REGION),
      { ...rs('src/gen.rs', REGION), isGenerated: true },
      rs('vendor/dep/src/lib.rs', REGION),
    ];
    const map = mapTestsToSources({ files });
    expect(map.get('src/a.js')).toBe(0);
    expect(map.get('tests/cli.rs')).toBeNull();
    expect(map.get('src/gen.rs')).toBeNull();
    expect(map.get('vendor/dep/src/lib.rs')).toBeNull();
  });
});

describe('testReasons', () => {
  it('names why each source file is tested: naming, import and / or inline', () => {
    const files = [
      rs('src/port.rs', REGION),
      rs('src/both.rs', REGION),
      rs('src/util.rs'),
      rs('src/lonely.rs'),
      rs('tests/both.rs'),
      rs('tests/cli.rs'),
    ];
    const reasons = testReasons({ files, importEdges: [{ fromPath: 'tests/cli.rs', toPath: 'src/util.rs' }] });
    expect(reasons.get('src/port.rs')).toEqual(['inline']);
    expect(reasons.get('src/both.rs')).toEqual(['naming', 'inline']);
    expect(reasons.get('src/util.rs')).toEqual(['import']);
    expect(reasons.get('src/lonely.rs')).toEqual([]);
    expect(reasons.has('tests/cli.rs')).toBe(false);
  });

  it('agrees with mapTestsToSources: 1 exactly when there is a reason', () => {
    const files = [rs('src/port.rs', REGION), rs('src/lonely.rs'), rs('tests/both.rs'), rs('src/both.rs')];
    const reasons = testReasons({ files });
    for (const [p, v] of mapTestsToSources({ files })) {
      if (v === null) expect(reasons.has(p)).toBe(false);
      else expect(v).toBe(reasons.get(p).length > 0 ? 1 : 0);
    }
  });
});
