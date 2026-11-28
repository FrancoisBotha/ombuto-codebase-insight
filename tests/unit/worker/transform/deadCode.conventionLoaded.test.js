// QFP-001 (epic 51 FR-249): a file a framework loads by convention (an
// ENTRY_DIRS folder such as __mocks__, or an entry-file rule of
// classifyEntryPoint) gets no unreferenced_export and no export-level
// test_only_use finding. Normal source files keep both export- and file-level
// findings.
import { describe, it, expect } from 'vitest';
import { classifyEntryPoint, detectDeadCode } from '../../../../src/worker/transform/deadCode.js';

let nextId = 1;
const sym = (path, name) => ({ id: nextId++, path, kind: 'function', name, qualifiedName: name, parentId: null, isExported: 1, startLine: 1, visibility: null });
const file = (path, content) => ({ path, language: path.endsWith('.ts') ? 'typescript' : 'javascript', content, isGenerated: 0 });
const res = (fromPath, toPath, importedNames) => ({ fromPath, toPath, kind: 'static', importedNames, specifier: toPath });
const detect = ({ files, symbols = [], resolutions = [] }) =>
  detectDeadCode({ files, symbols, resolutions, paths: files.map((f) => f.path), readText: (p) => files.find((f) => f.path === p)?.content ?? null });

const LUCIDE_ICONS = [
  'Plus', 'Minus', 'X', 'Check', 'ChevronDown', 'ChevronUp', 'ChevronLeft', 'ChevronRight', 'Trash', 'Copy',
  'Lock', 'Unlock', 'Eye', 'EyeOff', 'Settings', 'Menu', 'Search',
];

describe('detectDeadCode: convention-loaded files (QFP-001)', () => {
  it('fixture: packages/ui/__mocks__/lucide-react.ts exporting 17 functions nobody imports has no finding', () => {
    const path = 'packages/ui/__mocks__/lucide-react.ts';
    expect(classifyEntryPoint(path)).toBe('Jest manual mock');
    const content = LUCIDE_ICONS.map((n) => `export function ${n}() { return null; }`).join('\n') + '\n';
    const symbols = LUCIDE_ICONS.map((n) => sym(path, n));
    expect(symbols).toHaveLength(17);
    const out = detect({ files: [file(path, content)], symbols });
    expect(out).toEqual([]);
  });

  it('a convention-directory file gets no unreferenced_export and no export-level test_only_use', () => {
    const mock = 'src/__mocks__/api.js';
    const files = [
      file(mock, 'export function fetchUser() {}\nexport function unused() {}\n'),
      file('src/__tests__/user.test.js', "import { fetchUser } from '../__mocks__/api';\nfetchUser();\n"),
      file('src/app.js', "import { fetchUser } from './__mocks__/api';\nfetchUser();\n"),
    ];
    const symbols = [sym(mock, 'fetchUser'), sym(mock, 'unused')];
    // fetchUser is reached by a test and production; add a test-only export too.
    const testOnly = sym(mock, 'onlyInTests');
    files[0].content += 'export function onlyInTests() {}\n';
    files[1].content += "import { onlyInTests } from '../__mocks__/api';\nonlyInTests();\n";
    symbols.push(testOnly);
    const out = detect({
      files,
      symbols,
      resolutions: [res('src/__tests__/user.test.js', mock, ['fetchUser', 'onlyInTests']), res('src/app.js', mock, ['fetchUser'])],
    });
    expect(out.filter((f) => f.path === mock)).toEqual([]);
  });

  it.each([
    ['ENTRY_DIRS folder', 'scripts/release.js'],
    ['ENTRY_DIRS folder (pages)', 'web/pages/about.js'],
    ['config file', 'vite.config.js'],
    ['entry-name pattern', 'src/Button.stories.js'],
    ['Next.js app-router file', 'app/dashboard/page.js'],
  ])('%s (%s) gets no export-level finding', (_label, path) => {
    expect(classifyEntryPoint(path)).not.toBeNull();
    const files = [file(path, 'export function lonely() {}\nexport function testsOnly() {}\n'), file('test/x.test.js', 'testsOnly();\n')];
    const symbols = [sym(path, 'lonely'), sym(path, 'testsOnly')];
    const out = detect({ files, symbols, resolutions: [res('test/x.test.js', path, ['testsOnly']), res('src/other.js', path, ['other'])] });
    expect(out.filter((f) => f.path === path && f.symbolId !== null)).toEqual([]);
  });

  it.each([
    ['Next.js middleware', 'middleware.ts'],
    ['Next.js instrumentation', 'src/instrumentation.ts'],
    ['Electron preload', 'src/preload.js'],
    ['pytest conftest', 'tests/conftest.js'],
    ['api folder', 'src/api/users.js'],
    ['api workspace package', 'packages/api/handler.js'],
    ['api route', 'web/pages/api/user.js'],
    ['mock module root', 'src/__mocks__/index.ts'],
  ])('%s (%s) gets no unreferenced_export and no export-level test_only_use', (_label, path) => {
    expect(classifyEntryPoint(path)).not.toBeNull();
    const files = [file(path, 'export function lonely() {}\nexport function testsOnly() {}\n'), file('test/x.test.js', 'testsOnly();\n')];
    const symbols = [sym(path, 'lonely'), sym(path, 'testsOnly')];
    const out = detect({ files, symbols, resolutions: [res('test/x.test.js', path, ['testsOnly'])] });
    expect(out.filter((f) => f.path === path)).toEqual([]);
  });

  it.each([['src/lib.js'], ['src/index.ts'], ['src/utils/mod.js']])('a module root (%s) other code imports still gets export-level findings', (path) => {
    expect(classifyEntryPoint(path)).toBe('index/main file');
    const files = [file(path, 'export function used() {}\nexport function dead() {}\n'), file('src/app.js', 'used();\n')];
    const symbols = [sym(path, 'used'), sym(path, 'dead')];
    const out = detect({ files, symbols, resolutions: [res('src/app.js', path, ['used'])] });
    expect(out.filter((f) => f.path === path).map((f) => [f.symbolId, f.reason])).toEqual([[symbols[1].id, 'unreferenced_export']]);
  });

  it('a normal source file with an unreferenced export is still reported', () => {
    const files = [file('src/util.js', 'export function used() {}\nexport function dead() {}\n'), file('src/app.js', "import { used } from './util';\nused();\n")];
    const symbols = [sym('src/util.js', 'used'), sym('src/util.js', 'dead')];
    const out = detect({ files, symbols, resolutions: [res('src/app.js', 'src/util.js', ['used'])] });
    expect(out.filter((f) => f.path === 'src/util.js')).toEqual([{ path: 'src/util.js', symbolId: symbols[1].id, reason: 'unreferenced_export', possibleDynamicUse: 0 }]);
  });

  it('a normal source file with an export-level test_only_use is still reported', () => {
    const files = [
      file('src/util.js', 'export function used() {}\nexport function helper() {}\n'),
      file('src/app.js', "import { used } from './util';\nused();\n"),
      file('src/util.test.js', "import { helper } from './util';\nhelper();\n"),
    ];
    const symbols = [sym('src/util.js', 'used'), sym('src/util.js', 'helper')];
    const out = detect({ files, symbols, resolutions: [res('src/app.js', 'src/util.js', ['used']), res('src/util.test.js', 'src/util.js', ['helper'])] });
    expect(out.filter((f) => f.path === 'src/util.js')).toEqual([{ path: 'src/util.js', symbolId: symbols[1].id, reason: 'test_only_use', possibleDynamicUse: 0 }]);
  });

  it('a normal unimported file is still reported', () => {
    const files = [file('src/orphan.js', 'export function orphan() {}\n')];
    const symbols = [sym('src/orphan.js', 'orphan')];
    const out = detect({ files, symbols });
    expect(out.map((f) => f.reason).sort()).toEqual(['unimported_file', 'unreferenced_export']);
  });
});
