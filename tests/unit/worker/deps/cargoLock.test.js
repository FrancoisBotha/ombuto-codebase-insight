// Cargo.lock parser (DEPHL-001, FR-049): local crates are skipped, their
// dependencies are direct, dev-dependencies come from the sibling Cargo.toml.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseCargoLock } from '../../../../src/worker/deps/lockfiles/cargoLock.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles/cargo');
const read = (name) => fs.readFileSync(path.join(FIX, name), 'utf8');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

describe('parseCargoLock', () => {
  it('reads a v3 fixture, marking dev-dependencies from Cargo.toml', () => {
    const entries = parseCargoLock(read('Cargo.lock'), { path: 'Cargo.lock', manifestText: read('Cargo.toml') });
    expect(rows(entries)).toEqual([
      ['cfg-if', '1.0.0', false, true],
      ['fastrand', '2.0.1', false, true],
      ['log', '0.4.20', true, false],
      ['proc-macro2', '1.0.70', false, false],
      ['quote', '1.0.33', false, false],
      ['serde', '1.0.193', true, false],
      ['serde_derive', '1.0.193', false, false],
      ['syn', '2.0.39', false, false],
      ['tempfile', '3.8.1', true, true],
      ['unicode-ident', '1.0.12', false, false],
    ]);
  });

  it('still marks direct dependencies without a Cargo.toml (none dev)', () => {
    const entries = parseCargoLock(read('Cargo.lock'), { path: 'Cargo.lock', manifestText: null });
    expect(entries.filter((e) => e.isDirect).map((e) => e.package)).toEqual(['log', 'serde', 'tempfile']);
    expect(entries.some((e) => e.isDev)).toBe(false);
  });

  it('resolves versioned dependency references when a crate has two versions', () => {
    const lock = [
      'version = 3',
      '[[package]]',
      'name = "app"',
      'version = "0.1.0"',
      'dependencies = ["rand 0.8.5", "other"]',
      '[[package]]',
      'name = "other"',
      'version = "1.0.0"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      'dependencies = ["rand 0.7.3 (registry+https://github.com/rust-lang/crates.io-index)"]',
      '[[package]]',
      'name = "rand"',
      'version = "0.7.3"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
      '[[package]]',
      'name = "rand"',
      'version = "0.8.5"',
      'source = "registry+https://github.com/rust-lang/crates.io-index"',
    ].join('\n');
    expect(rows(parseCargoLock(lock, { path: 'Cargo.lock' }))).toEqual([
      ['other', '1.0.0', true, false],
      ['rand', '0.7.3', false, false],
      ['rand', '0.8.5', true, false],
    ]);
  });

  it('throws on a malformed lockfile', () => {
    expect(() => parseCargoLock('[[package]]\nname = "x\n', { path: 'Cargo.lock' })).toThrow();
  });
});
