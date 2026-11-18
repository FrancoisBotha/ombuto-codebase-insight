// package-lock.json parser (DEPHL-001, FR-049): lockfile v2/v3 `packages`
// and v1 nested `dependencies`, direct/dev from the root entry or the sibling
// package.json.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parsePackageLock } from '../../../../src/worker/deps/lockfiles/packageLock.js';

const DIR = path.resolve(__dirname, '../../../fixtures/lockfiles/npm');
const read = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

describe('parsePackageLock', () => {
  it('reads a lockfile v3 fixture with nested versions, direct and dev flags', () => {
    const entries = parsePackageLock(read('package-lock.json'), { path: 'package-lock.json', manifestText: read('package.json') });
    expect(rows(entries)).toEqual([
      ['@types/node', '20.10.0', true, true],
      ['debug', '4.3.4', true, false],
      ['ms', '2.1.2', false, false],
      ['ms', '2.1.3', true, false],
      ['undici-types', '5.26.5', false, true],
    ]);
  });

  it('takes direct dependencies from the root entry when package.json is missing', () => {
    const entries = parsePackageLock(read('package-lock.json'), { path: 'package-lock.json', manifestText: null });
    expect(entries.filter((e) => e.isDirect).map((e) => e.package)).toEqual(['@types/node', 'debug', 'ms']);
  });

  it('reads a lockfile v1 with nested dependencies, using package.json for direct ones', () => {
    const v1 = JSON.stringify({
      name: 'demo-app',
      lockfileVersion: 1,
      requires: true,
      dependencies: {
        '@types/node': { version: '20.10.0', dev: true, requires: { 'undici-types': '~5.26.4' } },
        debug: {
          version: '4.3.4',
          requires: { ms: '2.1.2' },
          dependencies: { ms: { version: '2.1.2' } },
        },
        ms: { version: '2.1.3' },
        'undici-types': { version: '5.26.5', dev: true },
      },
    });
    const entries = parsePackageLock(v1, { path: 'package-lock.json', manifestText: read('package.json') });
    expect(rows(entries)).toEqual([
      ['@types/node', '20.10.0', true, true],
      ['debug', '4.3.4', true, false],
      ['ms', '2.1.2', false, false],
      ['ms', '2.1.3', true, false],
      ['undici-types', '5.26.5', false, true],
    ]);
  });

  it('skips workspace links and throws on malformed JSON', () => {
    const lock = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'root', workspaces: ['packages/*'] },
        'node_modules/lib-a': { resolved: 'packages/lib-a', link: true },
        'packages/lib-a': { name: 'lib-a', version: '1.0.0' },
      },
    });
    expect(parsePackageLock(lock, { path: 'package-lock.json' })).toEqual([]);
    expect(() => parsePackageLock('{ "lockfileVersion": 3, ', { path: 'package-lock.json' })).toThrow();
  });
});
