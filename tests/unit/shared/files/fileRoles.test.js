// File role classifier (STRAC-001, epic 48 FR-234): exactly one role per file,
// the first role in the FR-234 order that matches.
import { describe, it, expect } from 'vitest';
import { FILE_ROLES, fileRole } from '../../../../src/shared/files/fileRoles.js';
import { LOCKFILE_NAMES } from '../../../../src/shared/files/fileHeuristics.js';

const role = (path, extra = {}) => fileRole({ path, ...extra });

describe('fileRoles · FILE_ROLES', () => {
  it('lists the nine roles in FR-234 order and is frozen', () => {
    expect(FILE_ROLES).toEqual(['generated', 'lockfile', 'snapshot', 'test', 'manifest', 'source', 'docs', 'config', 'data']);
    expect(Object.isFrozen(FILE_ROLES)).toBe(true);
  });

  it('every result is one of FILE_ROLES', () => {
    for (const p of ['src/a.ts', 'README.md', 'x.snap', 'package.json', 'yarn.lock', 'tests/a.js', 'data.bin', '.npmrc']) {
      expect(FILE_ROLES).toContain(role(p));
    }
  });
});

describe('fileRoles · order of tests', () => {
  it('generated (the isGenerated flag) wins over everything', () => {
    expect(role('src/a.ts', { isGenerated: true })).toBe('generated');
    expect(role('package-lock.json', { isGenerated: 1 })).toBe('generated');
    expect(role('tests/a.test.js', { isGenerated: true })).toBe('generated');
  });

  it('only the flag makes a file generated, not the path', () => {
    expect(role('dist/app.min.js')).not.toBe('generated');
    expect(role('src/a.ts', { isGenerated: false })).toBe('source');
    expect(role('src/a.ts', { isGenerated: 0 })).toBe('source');
  });

  it('lockfile beats snapshot, test and manifest', () => {
    expect(role('tests/package-lock.json')).toBe('lockfile');
    expect(role('__snapshots__/yarn.lock')).toBe('lockfile');
  });

  it('snapshot beats test', () => {
    expect(role('src/__tests__/__snapshots__/Foo.test.tsx.snap')).toBe('snapshot');
    expect(role('tests/__snapshots__/foo.js')).toBe('snapshot');
  });

  it('test beats manifest and source', () => {
    expect(role('tests/fixtures/package.json')).toBe('test');
    expect(role('src/__mocks__/fs.js', { language: 'javascript' })).toBe('test');
  });

  it('manifest beats source', () => {
    expect(role('Gemfile', { language: 'ruby' })).toBe('manifest');
    expect(role('app/build.gradle.kts', { language: 'kotlin' })).toBe('manifest');
  });

  it('source beats docs/config; docs beats config; data is the fallback', () => {
    expect(role('src/index.ts', { language: 'typescript' })).toBe('source');
    expect(role('docs/guide.md')).toBe('docs');
    expect(role('config/app.yml')).toBe('config');
    expect(role('assets/font.cmap')).toBe('data');
  });
});

describe('fileRoles · lockfile and manifest', () => {
  it('every LOCKFILE_NAMES entry is a lockfile, in any folder', () => {
    for (const name of LOCKFILE_NAMES) {
      expect(role(name)).toBe('lockfile');
      expect(role(`website/${name}`)).toBe('lockfile');
    }
    expect(role('package-lock.json')).toBe('lockfile');
    expect(role('yarn.lock')).toBe('lockfile');
  });

  it('package manifests are manifest, at the root or nested', () => {
    const names = [
      'package.json',
      'Cargo.toml',
      'go.mod',
      'pyproject.toml',
      'requirements.txt',
      'Gemfile',
      'pom.xml',
      'build.gradle',
      'build.gradle.kts',
      'composer.json',
      'App.csproj',
    ];
    for (const name of names) {
      expect(role(name)).toBe('manifest');
      expect(role(`packages/ui/${name}`)).toBe('manifest');
    }
    expect(role('src\\Api\\Api.csproj')).toBe('manifest');
  });

  it('a similar name is not a manifest', () => {
    expect(role('src/package.json.ts', { language: 'typescript' })).toBe('source');
    expect(role('tsconfig.json')).toBe('config');
    expect(role('notes/requirements.md')).toBe('docs');
  });
});

describe('fileRoles · test and snapshot', () => {
  it('a __mocks__, __fixtures__, fixtures or testdata segment is test', () => {
    expect(role('src/__mocks__/api.ts', { language: 'typescript' })).toBe('test');
    expect(role('src/__fixtures__/user.json')).toBe('test');
    expect(role('pkg/fixtures/sample.pdf')).toBe('test');
    expect(role('internal/parser/testdata/input.go', { language: 'go' })).toBe('test');
  });

  it('a path isTestPath accepts is test', () => {
    expect(role('packages/converter/__tests__/index.test.ts', { language: 'typescript' })).toBe('test');
    expect(role('packages/generator/__tests__/utils.ts', { language: 'typescript' })).toBe('test');
    expect(role('src/foo.spec.js', { language: 'javascript' })).toBe('test');
    expect(role('pkg/foo_test.go', { language: 'go' })).toBe('test');
    expect(role('Api.Tests/FooTests.cs', { language: 'c_sharp' })).toBe('test');
  });

  it('a file merely named like a test folder is not test', () => {
    expect(role('src/fixtures.ts', { language: 'typescript' })).toBe('source');
    expect(role('src/testdata.py', { language: 'python' })).toBe('source');
  });

  it('*.snap and anything under __snapshots__/ is snapshot', () => {
    expect(role('src/Foo.test.tsx.snap')).toBe('snapshot');
    expect(role('ui/__snapshots__/Designer.test.tsx.snap')).toBe('snapshot');
    expect(role('ui/__snapshots__/image.png')).toBe('snapshot');
  });
});

describe('fileRoles · source, docs, config, data', () => {
  it('a programming-language file outside test folders is source', () => {
    expect(role('src/a.ts', { language: 'typescript' })).toBe('source');
    expect(role('src/a.js', { language: 'javascript' })).toBe('source');
    expect(role('app/main.py', { language: 'python' })).toBe('source');
    expect(role('ui/src/Designer/index.tsx', { language: 'tsx' })).toBe('source');
  });

  it('falls back to the language of the path when no language is given', () => {
    expect(role('src/a.ts')).toBe('source');
    expect(role('lib/x.rb')).toBe('source');
  });

  it('the given language decides when present', () => {
    expect(role('src/a.ts', { language: 'json' })).not.toBe('source');
  });

  it('markdown, text, rst and adoc are docs', () => {
    expect(role('README.md')).toBe('docs');
    expect(role('docs/intro.mdx')).toBe('docs');
    expect(role('NOTES.txt')).toBe('docs');
    expect(role('docs/index.rst')).toBe('docs');
    expect(role('docs/manual.adoc')).toBe('docs');
  });

  it('json, yaml, toml, ini, xml and dotfiles are config', () => {
    expect(role('.github/workflows/ci.yml')).toBe('config');
    expect(role('tsconfig.json')).toBe('config');
    expect(role('rustfmt.toml')).toBe('config');
    expect(role('setup.cfg')).toBe('config');
    expect(role('app.ini')).toBe('config');
    expect(role('web.config.xml')).toBe('config');
    expect(role('.gitignore')).toBe('config');
    expect(role('.vscode/settings.json')).toBe('config');
    expect(role('.editorconfig')).toBe('config');
  });

  it('a .cmap or extension-less data file is data', () => {
    expect(role('website/static/cmaps/UniJIS-UTF16-H.cmap')).toBe('data');
    expect(role('assets/cmaps/Adobe-Japan1-UCS2')).toBe('data');
    expect(role('assets/logo.png')).toBe('data');
  });

  it('is pure: same input, same output, no mutation', () => {
    const input = Object.freeze({ path: 'src/a.ts', language: 'typescript', isGenerated: false });
    expect(fileRole(input)).toBe(fileRole(input));
  });

  it('an empty or missing path is data', () => {
    expect(fileRole({ path: '' })).toBe('data');
    expect(fileRole({})).toBe('data');
  });
});
