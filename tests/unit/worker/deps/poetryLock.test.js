// poetry.lock parser (DEPHL-001, FR-049): direct deps from the sibling
// pyproject.toml, dev from category/groups or by reachability.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parsePoetryLock } from '../../../../src/worker/deps/lockfiles/poetryLock.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles/poetry');
const read = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

describe('parsePoetryLock', () => {
  it('reads a lock-version 2.0 fixture using pyproject.toml for direct and dev', () => {
    const entries = parsePoetryLock(read('poetry.lock'), { path: 'poetry.lock', manifestText: read('pyproject.toml') });
    expect(rows(entries)).toEqual([
      ['certifi', '2023.11.17', false, false],
      ['charset-normalizer', '3.3.2', false, false],
      ['colorama', '0.4.6', false, true],
      ['idna', '3.6', false, false],
      ['iniconfig', '2.0.0', false, true],
      ['packaging', '23.2', false, true],
      ['pluggy', '1.3.0', false, true],
      ['pytest', '7.4.3', true, true],
      ['requests', '2.31.0', true, false],
      ['urllib3', '2.1.0', false, false],
    ]);
  });

  it('uses the category field of older lockfiles and PEP 621 project dependencies', () => {
    const lock = [
      '[[package]]',
      'name = "Flask"',
      'version = "2.0.3"',
      'category = "main"',
      'optional = false',
      '',
      '[[package]]',
      'name = "black"',
      'version = "22.3.0"',
      'category = "dev"',
      'optional = false',
      '',
      '[metadata]',
      'lock-version = "1.1"',
    ].join('\n');
    const pyproject = ['[project]', 'name = "svc"', 'dependencies = ["flask>=2.0"]', '', '[dependency-groups]', 'dev = ["black"]'].join('\n');
    expect(rows(parsePoetryLock(lock, { path: 'poetry.lock', manifestText: pyproject }))).toEqual([
      ['black', '22.3.0', true, true],
      ['flask', '2.0.3', true, false],
    ]);
  });

  it('throws on a malformed lockfile', () => {
    expect(() => parsePoetryLock('[[package]\nname = "x"\n', { path: 'poetry.lock' })).toThrow();
  });
});
