// pnpm-lock.yaml parser (DEPHL-001, FR-049): lockfile v9 (importers +
// snapshots, dev by reachability) and v6/v5 (`dev:` flags on packages).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parsePnpmLock } from '../../../../src/worker/deps/lockfiles/pnpmLock.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles/pnpm');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

const EXPECTED = [
  ['@types/node', '20.10.0', true, true],
  ['debug', '4.3.4', true, false],
  ['ms', '2.1.2', false, false],
  ['ms', '2.1.3', true, false],
  ['undici-types', '5.26.5', false, true],
];

describe('parsePnpmLock', () => {
  it('reads a v9 fixture with importers and snapshots', () => {
    const text = fs.readFileSync(path.join(FIX, 'pnpm-lock.yaml'), 'utf8');
    expect(rows(parsePnpmLock(text, { path: 'pnpm-lock.yaml' }))).toEqual(EXPECTED);
  });

  it('reads a v6 lockfile with dev flags and peer suffixes', () => {
    const v6 = [
      "lockfileVersion: '6.0'",
      '',
      'dependencies:',
      '  debug:',
      '    specifier: ^4.3.4',
      '    version: 4.3.4(supports-color@8.1.1)',
      '  ms:',
      '    specifier: ^2.1.3',
      '    version: 2.1.3',
      '',
      'devDependencies:',
      "  '@types/node':",
      '    specifier: ^20.10.0',
      '    version: 20.10.0',
      '',
      'packages:',
      '',
      '  /@types/node@20.10.0:',
      '    resolution: {integrity: sha512-x}',
      '    dependencies:',
      '      undici-types: 5.26.5',
      '    dev: true',
      '',
      '  /debug@4.3.4(supports-color@8.1.1):',
      '    resolution: {integrity: sha512-y}',
      "    engines: {node: '>=6.0'}",
      '    dependencies:',
      '      ms: 2.1.2',
      '    dev: false',
      '',
      '  /ms@2.1.2:',
      '    resolution: {integrity: sha512-z}',
      '    dev: false',
      '',
      '  /ms@2.1.3:',
      '    resolution: {integrity: sha512-w}',
      '    dev: false',
      '',
      '  /undici-types@5.26.5:',
      '    resolution: {integrity: sha512-v}',
      '    dev: true',
      '',
    ].join('\n');
    expect(rows(parsePnpmLock(v6, { path: 'pnpm-lock.yaml' }))).toEqual(EXPECTED);
  });

  it('reads a v5 lockfile with slash-separated keys', () => {
    const v5 = [
      'lockfileVersion: 5.4',
      '',
      'specifiers:',
      '  debug: ^4.3.4',
      '',
      'dependencies:',
      '  debug: 4.3.4',
      '',
      'packages:',
      '',
      '  /debug/4.3.4:',
      '    resolution: {integrity: sha512-y}',
      '    dependencies:',
      '      ms: 2.1.2',
      '    dev: false',
      '',
      '  /ms/2.1.2:',
      '    resolution: {integrity: sha512-z}',
      '    dev: false',
      '',
    ].join('\n');
    expect(rows(parsePnpmLock(v5, { path: 'pnpm-lock.yaml' }))).toEqual([
      ['debug', '4.3.4', true, false],
      ['ms', '2.1.2', false, false],
    ]);
  });

  it('throws on a malformed lockfile', () => {
    expect(() => parsePnpmLock('packages:\n  - [unclosed\n', { path: 'pnpm-lock.yaml' })).toThrow();
    expect(() => parsePnpmLock('just: some yaml\n', { path: 'pnpm-lock.yaml' })).toThrow();
  });
});
