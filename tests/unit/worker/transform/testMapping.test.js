// Test-to-source mapping (CQUAL-005, FR-046): is_test path conventions per
// ecosystem, has_test by naming convention and by import, and the exclusion
// of generated / vendored files. Fixtures are small in-memory repo trees.
import { describe, it, expect } from 'vitest';
import { isTestPath } from '../../../../src/worker/transform/fileMetrics.js';
import { mapTestsToSources, isSourceFile } from '../../../../src/worker/transform/testMapping.js';

/** Builds a mapping input from paths; language guessed from the extension. */
const LANG = {
  js: 'javascript',
  jsx: 'javascript',
  ts: 'typescript',
  tsx: 'tsx',
  py: 'python',
  go: 'go',
  rs: 'rust',
  java: 'java',
  cs: 'c_sharp',
  rb: 'ruby',
  md: 'markdown',
  json: 'json',
  sql: 'sql',
};
const file = (path, extra = {}) => ({ path, language: LANG[path.split('.').pop()] ?? null, isGenerated: false, ...extra });
const hasTest = (paths, { edges = [], generated = [] } = {}) =>
  mapTestsToSources({
    files: paths.map((p) => file(p, { isGenerated: generated.includes(p) })),
    importEdges: edges.map(([fromPath, toPath]) => ({ fromPath, toPath })),
  });

describe('is_test path conventions per ecosystem', () => {
  it.each([
    ['test/ folder', 'test/util.js'],
    ['tests/ folder', 'tests/util.py'],
    ['__tests__/ folder', 'src/__tests__/util.js'],
    ['spec/ folder', 'spec/models/user.rb'],
    ['*.test.*', 'src/util.test.ts'],
    ['*.spec.*', 'src/util.spec.js'],
    ['*_test.go', 'pkg/server/handler_test.go'],
    ['test_*.py', 'app/test_models.py'],
    ['*Tests.cs', 'src/App/OrderServiceTests.cs'],
    ['*Test.java', 'src/main/java/com/acme/OrderTest.java'],
    ['Rust tests/ dir', 'tests/integration.rs'],
  ])('%s: %s is a test file', (_label, p) => {
    expect(isTestPath(p)).toBe(true);
  });

  it.each(['src/Latest.java', 'src/Contest.cs', 'src/Attestation.java', 'src/main.rs', 'src/lib/order.go'])(
    '%s is not a test file (no case-insensitive "test" suffix false positives)',
    (p) => {
      expect(isTestPath(p)).toBe(false);
    },
  );
});

describe('has_test by naming convention', () => {
  it('JS/TS: foo.test.js and foo.spec.ts beside the source map to it', () => {
    const m = hasTest(['src/foo.js', 'src/foo.test.js', 'src/bar.ts', 'src/bar.spec.ts', 'src/baz.js']);
    expect(m.get('src/foo.js')).toBe(1);
    expect(m.get('src/bar.ts')).toBe(1);
    expect(m.get('src/baz.js')).toBe(0);
  });

  it('JS: __tests__/foo.js maps to the sibling folder foo.js', () => {
    const m = hasTest(['src/widgets/foo.jsx', 'src/widgets/__tests__/foo.jsx']);
    expect(m.get('src/widgets/foo.jsx')).toBe(1);
  });

  it('JS: a mirrored tests/ tree maps by folder overlap, choosing the closest same-named source', () => {
    const m = hasTest(['src/worker/transform.js', 'src/main/transform.js', 'tests/unit/worker/transform.test.js']);
    expect(m.get('src/worker/transform.js')).toBe(1);
    expect(m.get('src/main/transform.js')).toBe(0);
  });

  it('Go: foo_test.go maps to foo.go in the same package', () => {
    const m = hasTest(['pkg/server/handler.go', 'pkg/server/handler_test.go', 'pkg/server/router.go']);
    expect(m.get('pkg/server/handler.go')).toBe(1);
    expect(m.get('pkg/server/router.go')).toBe(0);
  });

  it('Python: test_foo.py and foo_test.py map to foo.py', () => {
    const m = hasTest(['app/models.py', 'tests/test_models.py', 'app/views.py', 'app/views_test.py', 'app/forms.py']);
    expect(m.get('app/models.py')).toBe(1);
    expect(m.get('app/views.py')).toBe(1);
    expect(m.get('app/forms.py')).toBe(0);
  });

  it('C#: FooTests.cs in a Foo.Tests project maps to Foo.cs', () => {
    const m = hasTest(['src/Shop/OrderService.cs', 'tests/Shop.Tests/OrderServiceTests.cs', 'src/Shop/Cart.cs']);
    expect(m.get('src/Shop/OrderService.cs')).toBe(1);
    expect(m.get('src/Shop/Cart.cs')).toBe(0);
  });

  it('Java: FooTest.java under src/test maps to Foo.java under src/main', () => {
    const m = hasTest([
      'src/main/java/com/acme/Order.java',
      'src/test/java/com/acme/OrderTest.java',
      'src/main/java/com/acme/Invoice.java',
    ]);
    expect(m.get('src/main/java/com/acme/Order.java')).toBe(1);
    expect(m.get('src/main/java/com/acme/Invoice.java')).toBe(0);
  });

  it('Rust: tests/foo.rs maps to src/foo.rs', () => {
    const m = hasTest(['src/parser.rs', 'tests/parser.rs', 'src/lexer.rs']);
    expect(m.get('src/parser.rs')).toBe(1);
    expect(m.get('src/lexer.rs')).toBe(0);
  });

  it('does not map across language families (a Python test never covers a JS file)', () => {
    const m = hasTest(['src/models.js', 'tests/test_models.py']);
    expect(m.get('src/models.js')).toBe(0);
  });

  it('maps JS tests to TS sources (one family)', () => {
    const m = hasTest(['src/store.ts', 'tests/store.test.js']);
    expect(m.get('src/store.ts')).toBe(1);
  });
});

describe('has_test by import (metric_import_edge)', () => {
  it('a source file imported by a test file has a test, whatever its name', () => {
    const m = hasTest(['src/util/strings.js', 'src/app.js', 'tests/app.test.js'], {
      edges: [
        ['tests/app.test.js', 'src/util/strings.js'],
        ['src/app.js', 'src/util/strings.js'],
      ],
    });
    expect(m.get('src/util/strings.js')).toBe(1);
    expect(m.get('src/app.js')).toBe(1); // by name
  });

  it('an import from a non-test file does not count', () => {
    const m = hasTest(['src/a.js', 'src/b.js'], { edges: [['src/a.js', 'src/b.js']] });
    expect(m.get('src/b.js')).toBe(0);
  });
});

describe('has_test exclusions and NULL', () => {
  it('is NULL (not analysed) for test files, non-source files and generated / vendored files', () => {
    const m = hasTest(['src/a.js', 'src/a.test.js', 'README.md', 'package.json', 'vendor/lib/x.js', 'src/gen.js'], {
      generated: ['src/gen.js'],
    });
    expect(m.get('src/a.js')).toBe(1);
    expect(m.get('src/a.test.js')).toBeNull();
    expect(m.get('README.md')).toBeNull();
    expect(m.get('package.json')).toBeNull();
    expect(m.get('vendor/lib/x.js')).toBeNull();
    expect(m.get('src/gen.js')).toBeNull();
  });

  it('generated or vendored test files do not map to sources, by name or by import', () => {
    const m = hasTest(['src/a.js', 'node_modules/pkg/a.test.js', 'src/b.js', 'dist/b.test.js'], {
      edges: [['node_modules/pkg/a.test.js', 'src/a.js']],
      generated: ['dist/b.test.js'],
    });
    expect(m.get('src/a.js')).toBe(0);
    expect(m.get('src/b.js')).toBe(0);
  });

  it('isSourceFile: programming-language, non-test, non-generated files only', () => {
    expect(isSourceFile(file('src/a.ts'))).toBe(true);
    expect(isSourceFile(file('src/a.test.ts'))).toBe(false);
    expect(isSourceFile(file('docs/a.md'))).toBe(false);
    expect(isSourceFile(file('db/schema.sql'))).toBe(false);
    expect(isSourceFile(file('vendor/a.go'))).toBe(false);
    expect(isSourceFile(file('src/a.go', { isGenerated: true }))).toBe(false);
  });
});
