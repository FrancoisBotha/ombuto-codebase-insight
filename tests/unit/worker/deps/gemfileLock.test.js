// Gemfile.lock parser (RUBY-008, epic 30 FR-183). The GEM, GIT and PATH
// sections with their specs, DEPENDENCIES (direct versus transitive) and
// PLATFORMS are read from text only. raw_lockfile.ecosystem is 'rubygems', and
// the Dependencies screen lists the gems with direct/transitive flags.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseGemfileLock, readGemfileLock } from '../../../../src/worker/deps/lockfiles/gemfileLock.js';
import { LOCKFILE_FORMATS, defaultLockfileRegistry } from '../../../../src/worker/deps/lockfiles/index.js';
import { runPipeline } from '../../../../src/worker/stageRunner.js';
import { depsSecretsStage } from '../../../../src/worker/stages/depsSecrets.js';
import {
  getDependencies,
  getDependencySummary,
  getDependencyUsage,
  ecosystemLabel,
  ECOSYSTEM_LABELS,
  USAGE_RULES,
} from '../../../../src/main/queries/dependencyQueries.js';
import { depRow } from '../../../../src/renderer/lib/depsModel.js';
import { makeTempDb, seedCommit, fakeBlobSha, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const FIX = path.resolve(__dirname, '../../../fixtures/lockfiles/rubygems');
const read = (rel) => fs.readFileSync(path.join(FIX, rel), 'utf8');
const rows = (entries) => entries.map((e) => [e.package, e.version, e.isDirect, e.isDev]);

describe('parseGemfileLock: golden', () => {
  it('reads GIT, PATH and GEM specs; DEPENDENCIES are direct, other specs transitive; platform variants fold into one version', () => {
    expect(rows(parseGemfileLock(read('Gemfile.lock'), { path: 'Gemfile.lock' }))).toEqual([
      ['activesupport', '7.1.2', false, false],
      ['concurrent-ruby', '1.2.2', false, false],
      ['feature_flags', '2.1.0.pre', true, false], // GIT source, `feature_flags!`
      ['ffi', '1.16.3', true, false], // ruby and x64-mingw-ucrt variants
      ['i18n', '1.14.1', false, false],
      ['mini_portile2', '2.8.5', false, false],
      ['money', '6.16.0', true, false], // runtime dependency of the local PATH gem
      ['nokogiri', '1.15.5', true, false], // ruby, arm64-darwin and x86_64-linux variants
      ['racc', '1.7.3', false, false],
      ['rake', '13.1.0', true, false],
      ['wdm', '0.1.1', true, false],
    ]);
  });

  it('reads the plain gem fixture: the gem itself (PATH remote .) is not listed, its gemspec dependencies are direct', () => {
    expect(rows(parseGemfileLock(read('plain/Gemfile.lock'), { path: 'Gemfile.lock' }))).toEqual([
      ['diff-lcs', '1.5.0', false, false],
      ['rake', '13.1.0', true, false],
      ['rspec', '3.12.0', true, false],
      ['rspec-core', '3.12.2', false, false],
      ['rspec-expectations', '3.12.3', false, false],
      ['rspec-mocks', '3.12.6', false, false],
      ['rspec-support', '3.12.1', false, false],
      ['thor', '1.3.0', true, false],
    ]);
  });

  it('reads the sections, specs with platforms, DEPENDENCIES and PLATFORMS', () => {
    const lock = readGemfileLock(read('Gemfile.lock'));
    expect(lock.sources.map((s) => [s.type, s.remote, s.specs.length])).toEqual([
      ['GIT', 'https://github.com/example/feature_flags.git', 1],
      ['PATH', 'engines/billing', 1],
      ['GEM', 'https://rubygems.org/', 13],
    ]);
    expect(lock.sources[0].revision).toBe('4f2c9a1e8b7d6c5a4f3e2d1c0b9a8f7e6d5c4b3a');
    expect(lock.sources[0].branch).toBe('main');
    expect(lock.sources[0].specs[0]).toEqual({
      name: 'feature_flags',
      version: '2.1.0.pre',
      platform: null,
      dependencies: [{ name: 'activesupport', requirement: '>= 7.0' }],
    });
    const nokogiri = lock.sources[2].specs.filter((s) => s.name === 'nokogiri').map((s) => [s.version, s.platform]);
    expect(nokogiri).toEqual([
      ['1.15.5', null],
      ['1.15.5', 'arm64-darwin'],
      ['1.15.5', 'x86_64-linux'],
    ]);
    expect(lock.platforms).toEqual(['arm64-darwin-23', 'ruby', 'x64-mingw-ucrt', 'x86_64-linux']);
    expect(lock.dependencies).toEqual([
      { name: 'billing', requirement: null, pinned: true },
      { name: 'feature_flags', requirement: null, pinned: true },
      { name: 'ffi', requirement: null, pinned: false },
      { name: 'nokogiri', requirement: '~> 1.15', pinned: false },
      { name: 'rake', requirement: '>= 13', pinned: false },
      { name: 'wdm', requirement: '>= 0.1.0', pinned: false },
    ]);
    expect(lock.rubyVersion).toBe('ruby 3.2.2p53');
    expect(lock.bundledWith).toBe('2.5.3');
  });

  it('accepts CRLF line endings, several GEM sections and the legacy multi-remote form', () => {
    const text = [
      'GEM',
      '  remote: https://rubygems.org/',
      '  remote: https://gems.example.com/',
      '  specs:',
      '    a (1.0)',
      '      b (>= 0)',
      '    b (2.0)',
      '',
      'GEM',
      '  remote: https://other.example.com/',
      '  specs:',
      '    c (3.0-java)',
      '',
      'PLATFORMS',
      '  java',
      '',
      'DEPENDENCIES',
      '  a',
      '  c!',
      '',
    ].join('\r\n');
    expect(rows(parseGemfileLock(text, { path: 'Gemfile.lock' }))).toEqual([
      ['a', '1.0', true, false],
      ['b', '2.0', false, false],
      ['c', '3.0', true, false],
    ]);
    expect(readGemfileLock(text).sources.map((s) => s.remote)).toEqual(['https://rubygems.org/', 'https://other.example.com/']);
  });

  it('returns no entries for an empty lockfile and throws on a malformed one', () => {
    expect(parseGemfileLock('', { path: 'Gemfile.lock' })).toEqual([]);
    expect(() => parseGemfileLock('{"not": "a lockfile"}\n', { path: 'Gemfile.lock' })).toThrow(/Gemfile\.lock/);
    expect(() => parseGemfileLock('GEM\n  specs:\n    broken spec line\n', { path: 'Gemfile.lock' })).toThrow(/Gemfile\.lock/);
    expect(() => parseGemfileLock('<<<<<<< HEAD\nGEM\n', { path: 'Gemfile.lock' })).toThrow(/Gemfile\.lock/);
  });
});

describe('Gemfile.lock format registration', () => {
  it('is registered as format gemfile-lock, ecosystem rubygems, for files named Gemfile.lock', () => {
    const def = LOCKFILE_FORMATS.find((f) => f.format === 'gemfile-lock');
    expect(def).toMatchObject({ ecosystem: 'rubygems', parse: parseGemfileLock });
    expect(defaultLockfileRegistry.formatForPath('Gemfile.lock')).toBe(def);
    expect(defaultLockfileRegistry.formatForPath('gems/tool/Gemfile.lock')).toBe(def);
    expect(defaultLockfileRegistry.formatForPath('Gemfile')).toBeNull();
    expect(defaultLockfileRegistry.formatForPath('gems.locked')).toBeNull();
  });

  it('Schema.ddl lists rubygems in the raw_lockfile and dependency ecosystem comments and gemfile-lock in the format comment', () => {
    const ddl = fs.readFileSync(path.resolve(__dirname, '../../../../docs/Data Model/Schema.ddl'), 'utf8');
    const table = (name) => new RegExp(`CREATE TABLE ${name} \\(([\\s\\S]*?)\\n\\);`).exec(ddl)?.[1] ?? '';
    const ecosystemLine = (name) => table(name).split('\n').find((l) => /^\s*ecosystem\s/.test(l)) ?? '';
    for (const name of ['raw_lockfile', 'raw_advisory_query', 'metric_dependency']) {
      expect(ecosystemLine(name), name).toMatch(/--.*\brubygems\b/);
    }
    expect(table('raw_lockfile').split('\n').find((l) => /^\s*format\s/.test(l))).toMatch(/\bgemfile-lock\b/);
  });
});

describe('dependencyQueries: rubygems', () => {
  it('has an ecosystem label for rubygems', () => {
    expect(ECOSYSTEM_LABELS.rubygems).toBe('RubyGems');
    expect(ecosystemLabel('rubygems')).toBe('RubyGems');
    expect(ecosystemLabel('npm')).toBe('npm');
    expect(ecosystemLabel('unknown-eco')).toBe('unknown-eco');
  });

  it('maps a gem to Ruby require paths ("net-http" → "net/http")', () => {
    expect(USAGE_RULES.rubygems.languages).toEqual(['ruby']);
    expect(USAGE_RULES.rubygems.names('rspec')).toEqual(['rspec']);
    expect(USAGE_RULES.rubygems.names('net-http')).toEqual(['net-http', 'net/http']);
    expect(USAGE_RULES.rubygems.separator).toBe('/');
  });
});

describe('Dependencies screen on the plain gem fixture', () => {
  let t;
  beforeEach(() => {
    t = makeTempDb();
  });
  afterEach(() => t.cleanup());

  const FILES = [
    { path: 'tiny_cli.gemspec', content: 'Gem::Specification.new { |s| s.name = "tiny_cli" }\n' },
    { path: 'Gemfile', content: 'source "https://rubygems.org"\ngemspec\n' },
    { path: 'Gemfile.lock', content: read('plain/Gemfile.lock') },
    { path: 'lib/tiny_cli.rb', content: 'require "thor"\n' },
    { path: 'spec/tiny_cli_spec.rb', content: 'require "rspec"\n' },
  ];

  it('writes raw_lockfile with ecosystem rubygems and lists the gems with direct/transitive flags', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const result = runPipeline({
      db: t.db,
      stages: [depsSecretsStage],
      post: () => {},
      startRun: { repoPath: t.repoPath, repoId: 'r'.repeat(32), headSha: COMMIT_A, branch: 'main', exclusions: [] },
    });
    expect(result.status).toBe('done');
    expect(t.db.prepare('SELECT blob_sha, ecosystem, format FROM raw_lockfile').all()).toEqual([
      { blob_sha: fakeBlobSha(`${COMMIT_A}:Gemfile.lock`), ecosystem: 'rubygems', format: 'gemfile-lock' },
    ]);

    const summary = getDependencySummary(t.db, COMMIT_A);
    expect(summary.counts).toMatchObject({ total: 8, direct: 3, dev: 0 });

    const list = getDependencies(t.db, COMMIT_A);
    const screen = list.rows.map((r) => depRow(r));
    expect(screen.map((r) => [r.name, r.cur, r.scope])).toEqual([
      ['diff-lcs', '1.5.0', 'rubygems · transitive'],
      ['rake', '13.1.0', 'rubygems · direct'],
      ['rspec', '3.12.0', 'rubygems · direct'],
      ['rspec-core', '3.12.2', 'rubygems · transitive'],
      ['rspec-expectations', '3.12.3', 'rubygems · transitive'],
      ['rspec-mocks', '3.12.6', 'rubygems · transitive'],
      ['rspec-support', '3.12.1', 'rubygems · transitive'],
      ['thor', '1.3.0', 'rubygems · direct'],
    ]);
    expect(list.rows.every((r) => r.ecosystem === 'rubygems' && r.lockfiles.join() === 'Gemfile.lock')).toBe(true);
  });

  it('finds the Ruby files that require a gem', () => {
    seedCommit(t.db, { commitSha: COMMIT_A, files: FILES, runStatus: null });
    const blob = fakeBlobSha(`${COMMIT_A}:lib/tiny_cli.rb`);
    t.db.prepare("UPDATE raw_blob SET language = 'ruby' WHERE blob_sha = ?").run(blob);
    t.db
      .prepare("INSERT INTO raw_import (blob_sha, specifier, kind, line) VALUES (?, 'thor/group', 'require', 1)")
      .run(blob);
    const u = getDependencyUsage(t.db, COMMIT_A, { ecosystem: 'rubygems', package: 'thor' });
    expect(u.importsAvailable).toBe(true);
    expect(u.files.map((f) => [f.path, f.specifier])).toEqual([['lib/tiny_cli.rb', 'thor/group']]);
  });
});
