// NuGet packages.lock.json parser (DEPHL-002, FR-049): every target framework
// is read, project references are skipped, "Direct" marks direct packages.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseNugetLock } from '../../../../src/worker/deps/lockfiles/nugetLock.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles/nuget');
const read = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

describe('parseNugetLock', () => {
  it('reads the fixture across target frameworks, skipping project references', () => {
    const entries = parseNugetLock(read('packages.lock.json'), { path: 'src/Demo/packages.lock.json' });
    expect(rows(entries)).toEqual([
      ['Microsoft.Extensions.Logging', '8.0.0', false, false],
      ['Newtonsoft.Json', '13.0.3', true, false],
      ['Serilog', '3.1.1', true, false],
      ['System.Text.Json', '6.0.0', false, false],
      ['System.Text.Json', '8.0.0', false, false],
      ['xunit', '2.6.2', true, false],
      ['xunit.core', '2.6.2', false, false],
    ]);
  });

  it('marks every package dev in a test project (references Microsoft.NET.Test.Sdk)', () => {
    const lock = JSON.stringify({
      version: 1,
      dependencies: {
        'net8.0': {
          'Microsoft.NET.Test.Sdk': { type: 'Direct', requested: '[17.8.0, )', resolved: '17.8.0' },
          xunit: { type: 'Direct', requested: '[2.6.2, )', resolved: '2.6.2' },
          'Microsoft.CodeCoverage': { type: 'Transitive', resolved: '17.8.0' },
        },
      },
    });
    expect(rows(parseNugetLock(lock, { path: 'tests/packages.lock.json' }))).toEqual([
      ['Microsoft.CodeCoverage', '17.8.0', false, true],
      ['Microsoft.NET.Test.Sdk', '17.8.0', true, true],
      ['xunit', '2.6.2', true, true],
    ]);
  });

  it('reads an empty lockfile as no entries', () => {
    expect(parseNugetLock('{"version": 1, "dependencies": {}}', { path: 'packages.lock.json' })).toEqual([]);
  });

  it('throws on a malformed lockfile', () => {
    expect(() => parseNugetLock('{"version": 1, "dependencies": ', { path: 'packages.lock.json' })).toThrow();
    expect(() => parseNugetLock('{"version": 1, "dependencies": []}', { path: 'packages.lock.json' })).toThrow(/packages\.lock\.json/);
  });
});
