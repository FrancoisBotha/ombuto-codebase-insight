// go.sum parser (DEPHL-002, FR-049): hash lines collapse to one entry per
// module version, direct dependencies come from the sibling go.mod.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseGoSum, readGoMod } from '../../../../src/worker/deps/lockfiles/goSum.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles/go');
const read = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);
const H = 'h1:J7Y8YcW2NihsgmVo/mv3lAwl/skON4iLHjSsI+c5H38=';

describe('parseGoSum', () => {
  it('reads the fixture, marking direct requirements from go.mod', () => {
    const entries = parseGoSum(read('go.sum'), { path: 'go.sum', manifestText: read('go.mod') });
    expect(rows(entries)).toEqual([
      ['github.com/davecgh/go-spew', 'v1.1.1', false, false],
      ['github.com/google/uuid', 'v1.4.0', true, false],
      ['github.com/pkg/errors', 'v0.9.1', true, false],
      ['github.com/pmezard/go-difflib', 'v1.0.0', false, false],
      ['github.com/stretchr/testify', 'v1.8.4', true, false],
      // Only a /go.mod hash, but go.mod requires it: kept.
      ['golang.org/x/sync', 'v0.5.0', false, false],
      ['gopkg.in/yaml.v3', 'v3.0.1', false, false],
    ]);
  });

  it('collapses the module and /go.mod hash lines to one entry per module version', () => {
    const text = [`example.com/a v1.2.3 ${H}`, `example.com/a v1.2.3/go.mod ${H}`, `example.com/a v1.2.3/go.mod ${H}`].join('\n');
    expect(rows(parseGoSum(text, { path: 'go.sum' }))).toEqual([['example.com/a', 'v1.2.3', false, false]]);
  });

  it('drops versions that only have a /go.mod hash and are not required by go.mod', () => {
    const entries = parseGoSum(read('go.sum'), { path: 'go.sum', manifestText: null });
    const names = entries.map((e) => `${e.package}@${e.version}`);
    expect(names).not.toContain('github.com/davecgh/go-spew@v1.1.0');
    expect(names).not.toContain('github.com/stretchr/objx@v0.5.0');
    expect(names).not.toContain('golang.org/x/sync@v0.5.0');
    expect(entries).toHaveLength(6);
    expect(entries.some((e) => e.isDirect || e.isDev)).toBe(false);
  });

  it('keeps +incompatible and pseudo-versions as written', () => {
    const text = [
      `github.com/docker/docker v24.0.7+incompatible ${H}`,
      `golang.org/x/exp v0.0.0-20231110203233-9a3e6036ecaa ${H}`,
    ].join('\r\n');
    expect(rows(parseGoSum(text, { path: 'go.sum' }))).toEqual([
      ['github.com/docker/docker', 'v24.0.7+incompatible', false, false],
      ['golang.org/x/exp', 'v0.0.0-20231110203233-9a3e6036ecaa', false, false],
    ]);
  });

  it('throws on a malformed go.sum', () => {
    expect(() => parseGoSum('github.com/pkg/errors v0.9.1\n', { path: 'go.sum' })).toThrow(/go\.sum/);
    expect(() => parseGoSum('{"not": "go.sum"}\n', { path: 'go.sum' })).toThrow();
  });
});

describe('readGoMod', () => {
  it('reads single-line and block requires, flagging // indirect', () => {
    const mod = readGoMod(read('go.mod'));
    expect(mod.get('github.com/pkg/errors')).toEqual({ version: 'v0.9.1', indirect: false });
    expect(mod.get('golang.org/x/sync')).toEqual({ version: 'v0.5.0', indirect: true });
    expect(mod.has('example.com/new')).toBe(false);
  });

  it('returns null without a go.mod', () => {
    expect(readGoMod(null)).toBeNull();
  });
});
