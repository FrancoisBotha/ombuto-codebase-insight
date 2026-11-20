// Test-to-source links (STAPI-005, epic 20 FR-139): which test file maps to
// which source file, by naming convention and by import, under the Epic 07
// rules (CQUAL-005). The test map diagram draws these links; has_test is the
// same rules reduced to "some link exists", so both agree.
import { describe, it, expect } from 'vitest';
import { testSourceLinks, mapTestsToSources } from '../../../../src/worker/transform/testMapping.js';

const LANG = { js: 'javascript', ts: 'typescript', py: 'python', md: 'markdown' };
const file = (path, isGenerated = false) => ({ path, language: LANG[path.split('.').pop()] ?? null, isGenerated });

const FILES = [
  file('src/orders/service.js'),
  file('src/orders/repo.js'),
  file('src/orders/legacy.js'),
  file('src/orders/bundle.min.js', true),
  file('src/orders/README.md'),
  file('src/billing/invoice.py'),
  file('tests/orders/service.test.js'),
  file('tests/test_invoice.py'),
  file('tests/gen/bundle.test.js', true),
];
const EDGES = [
  { fromPath: 'tests/orders/service.test.js', toPath: 'src/orders/service.js' },
  { fromPath: 'tests/orders/service.test.js', toPath: 'src/orders/repo.js' },
  { fromPath: 'tests/orders/service.test.js', toPath: 'src/orders/README.md' },
  { fromPath: 'src/orders/service.js', toPath: 'src/orders/legacy.js' },
];

describe('testSourceLinks', () => {
  it('links each test file to the source files it maps to by name or imports, sorted by test then source', () => {
    expect(testSourceLinks({ files: FILES, importEdges: EDGES })).toEqual([
      { testPath: 'tests/orders/service.test.js', sourcePath: 'src/orders/repo.js', byName: false, byImport: true },
      { testPath: 'tests/orders/service.test.js', sourcePath: 'src/orders/service.js', byName: true, byImport: true },
      { testPath: 'tests/test_invoice.py', sourcePath: 'src/billing/invoice.py', byName: true, byImport: false },
    ]);
  });

  it('never links to non-source files, from source files, or from generated tests', () => {
    const links = testSourceLinks({ files: FILES, importEdges: EDGES });
    expect(links.some((l) => l.sourcePath === 'src/orders/README.md')).toBe(false);
    expect(links.some((l) => l.sourcePath === 'src/orders/legacy.js')).toBe(false);
    expect(links.some((l) => l.testPath === 'tests/gen/bundle.test.js')).toBe(false);
  });

  it('agrees with has_test: a source file has a test exactly when some link reaches it', () => {
    const linked = new Set(testSourceLinks({ files: FILES, importEdges: EDGES }).map((l) => l.sourcePath));
    for (const [p, v] of mapTestsToSources({ files: FILES, importEdges: EDGES })) {
      if (v === null) expect(linked.has(p)).toBe(false);
      else expect(v).toBe(linked.has(p) ? 1 : 0);
    }
  });
});
