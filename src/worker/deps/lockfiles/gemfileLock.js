// Gemfile.lock parser (RUBY-008, epic 30 FR-183). Bundler lockfiles, any
// Bundler version; read as text, Bundler is never run.
//
// Layout: section headers start in column 0, their content is indented.
//   GEM / GIT / PATH    a source. Two-space `key: value` lines (remote,
//                       revision, branch, tag, ref, glob, submodules) then
//                       `specs:`. Four-space lines are specs, `name (version)`
//                       or `name (version-platform)`. Six-space lines are a
//                       spec's own dependencies, `name` or `name (requirement)`.
//                       A lockfile can have several GEM sections, and old ones
//                       list several `remote:` lines in one section.
//   PLATFORMS           two-space platform names (ruby, x86_64-linux, ...).
//   DEPENDENCIES        the Gemfile's gems: `name`, `name (requirement)`, with a
//                       trailing `!` when the gem comes from a GIT or PATH
//                       source or a non-default GEM source.
//   RUBY VERSION, BUNDLED WITH   a three-space value line.
//   CHECKSUMS, PLUGIN SOURCE and any other upper-case header are skipped.
//
// Entries:
//   - GEM and GIT specs are listed. A gem with platform-specific specs
//     (nokogiri 1.15.5, 1.15.5-x86_64-linux, ...) is one entry with the plain
//     version, which is what OSV and rubygems.org are queried with.
//   - PATH specs are local code (the repo's own gem from a `gemspec` line, or a
//     local engine), not registry packages, so they are not listed, the same
//     as Cargo's path crates. Their runtime dependencies (a gemspec's
//     add_dependency) are direct: the project declares them itself.
//   - Gems named under DEPENDENCIES are direct; every other spec is
//     transitive.
//   - isDev is always false: a Gemfile.lock does not record Gemfile groups.
//     Reading `group :development, :test` blocks from the Gemfile is a
//     follow-up (see ./index.js).
import { finaliseEntries } from './common.js';

const SOURCE_SECTIONS = new Set(['GEM', 'GIT', 'PATH']);
const HEADER = /^[A-Z][A-Z0-9 _]*$/;
const SOURCE_OPTION = /^ {2}([a-z_]+): ?(.*)$/;
const SPEC = /^ {4}([^\s(]+) \(([^)\s-]+)(?:-([^)\s]+))?\)$/;
const SPEC_DEPENDENCY = /^ {6}([^\s(]+)(?: \(([^)]*)\))?$/;
const DEPENDENCY = /^ {2}([^\s(!]+)(?: \(([^)]*)\))?(!)?$/;
const PLATFORM = /^ {2}(\S+)$/;

/**
 * @typedef {{name: string, version: string, platform: string|null,
 *            dependencies: Array<{name: string, requirement: string|null}>}} GemSpec
 * @typedef {{type: 'GEM'|'GIT'|'PATH', remote: string|null, remotes: string[], revision: string|null,
 *            branch: string|null, tag: string|null, ref: string|null, specs: GemSpec[]}} GemSource
 * @typedef {{sources: GemSource[], platforms: string[],
 *            dependencies: Array<{name: string, requirement: string|null, pinned: boolean}>,
 *            rubyVersion: string|null, bundledWith: string|null}} GemfileLock
 */

/**
 * Reads the sections of a Gemfile.lock.
 *
 * @param {string} text
 * @returns {GemfileLock}
 * @throws {Error} on a line that does not fit the format (including merge conflict markers)
 */
export function readGemfileLock(text) {
  const lock = { sources: [], platforms: [], dependencies: [], rubyVersion: null, bundledWith: null };
  const lines = String(text ?? '').replace(/^﻿/, '').split(/\r?\n/);
  let section = null;
  let source = null;
  let inSpecs = false;
  let spec = null;

  const fail = (i, why) => {
    throw new Error(`Gemfile.lock: line ${i + 1}: ${why}`);
  };

  lines.forEach((line, i) => {
    if (line.trim() === '') return;

    if (!line.startsWith(' ')) {
      if (!HEADER.test(line)) fail(i, `unexpected line "${line.slice(0, 40)}"`);
      section = line.trim();
      source = null;
      inSpecs = false;
      spec = null;
      if (SOURCE_SECTIONS.has(section)) {
        source = { type: section, remote: null, remotes: [], revision: null, branch: null, tag: null, ref: null, specs: [] };
        lock.sources.push(source);
      }
      return;
    }
    if (section === null) fail(i, 'content before the first section');

    if (source) {
      if (line === '  specs:') {
        inSpecs = true;
        return;
      }
      if (!inSpecs) {
        const opt = SOURCE_OPTION.exec(line);
        if (!opt) fail(i, `unexpected ${section} line`);
        const [, key, value] = opt;
        if (key === 'remote') {
          source.remotes.push(value);
          source.remote ??= value;
        } else if (key === 'revision' || key === 'branch' || key === 'tag' || key === 'ref') {
          source[key] = value;
        }
        return;
      }
      const s = SPEC.exec(line);
      if (s) {
        spec = { name: s[1], version: s[2], platform: s[3] ?? null, dependencies: [] };
        source.specs.push(spec);
        return;
      }
      const d = SPEC_DEPENDENCY.exec(line);
      if (d && spec) {
        spec.dependencies.push({ name: d[1], requirement: d[2] ?? null });
        return;
      }
      fail(i, `malformed spec line "${line.trim().slice(0, 40)}"`);
    }

    if (section === 'DEPENDENCIES') {
      const d = DEPENDENCY.exec(line);
      if (!d) fail(i, `malformed DEPENDENCIES line "${line.trim().slice(0, 40)}"`);
      lock.dependencies.push({ name: d[1], requirement: d[2] ?? null, pinned: d[3] === '!' });
    } else if (section === 'PLATFORMS') {
      const p = PLATFORM.exec(line);
      if (!p) fail(i, `malformed PLATFORMS line "${line.trim().slice(0, 40)}"`);
      lock.platforms.push(p[1]);
    } else if (section === 'RUBY VERSION') {
      lock.rubyVersion ??= line.trim();
    } else if (section === 'BUNDLED WITH') {
      lock.bundledWith ??= line.trim();
    }
    // Other sections (CHECKSUMS, PLUGIN SOURCE, ...) are skipped.
  });
  return lock;
}

/**
 * @param {string} text  Gemfile.lock content
 * @param {{path?: string, manifestText?: string|null}} [options]  no manifest is read
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parseGemfileLock(text) {
  const lock = readGemfileLock(text);
  const direct = new Set(lock.dependencies.map((d) => d.name));
  for (const source of lock.sources) {
    if (source.type !== 'PATH') continue;
    for (const spec of source.specs) for (const dep of spec.dependencies) direct.add(dep.name);
  }
  const entries = [];
  for (const source of lock.sources) {
    if (source.type === 'PATH') continue;
    for (const spec of source.specs) {
      entries.push({ package: spec.name, version: spec.version, isDirect: direct.has(spec.name), isDev: false });
    }
  }
  return finaliseEntries(entries);
}
