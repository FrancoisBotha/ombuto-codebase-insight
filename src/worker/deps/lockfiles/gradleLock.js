// gradle.lockfile parser (DEPHL-002, FR-049), the single-file format of
// Gradle 6.0+.
//
// Lines are `group:artifact:version=configuration,configuration…`; `#`
// comments and the `empty=…` line (configurations with no dependencies) are
// skipped. Packages are named `group:artifact`, the Maven form.
//
// Dev: an entry is dev when every configuration that locks it is a test one
// (testCompileClasspath, debugAndroidTestRuntimeClasspath,
// integrationTestRuntimeClasspath …).
//
// Direct: a gradle.lockfile does not say which dependencies were declared, so
// the sibling build.gradle is scanned for coordinates in string notation
// ('group:artifact:version') and map notation (group: 'g', name: 'a'). The
// Kotlin DSL (build.gradle.kts) and version catalogs (libs.versions.toml) are
// not read; see the follow-ups in ./index.js. Without build.gradle nothing is
// direct.
import { finaliseEntries } from './common.js';

const LINE = /^([^\s:=]+):([^\s:=]+):([^\s:=]+)=(.*)$/;
const TEST_CONFIGURATION = /^test|Test[A-Z]|Test$/;

/**
 * `group:artifact` names declared in a Groovy build script.
 *
 * @param {string|null|undefined} manifestText
 * @returns {Set<string>|null}  null when missing
 */
export function readBuildGradle(manifestText) {
  if (typeof manifestText !== 'string' || manifestText.trim() === '') return null;
  const names = new Set();
  // String notation: 'g:a', 'g:a:v', 'g:a:v:classifier', "g:a:v@ext".
  for (const m of manifestText.matchAll(/(['"])([\w.-]+):([\w.-]+)(?::[^'"\s]*)?\1/g)) names.add(`${m[2]}:${m[3]}`);
  // Map notation: group: 'g', name: 'a' (group first, as Gradle writes it).
  for (const m of manifestText.matchAll(/group\s*[:=]\s*(['"])([\w.-]+)\1\s*,\s*name\s*[:=]\s*(['"])([\w.-]+)\3/g)) {
    names.add(`${m[2]}:${m[4]}`);
  }
  return names;
}

/**
 * @param {string} text  gradle.lockfile content
 * @param {{path?: string, manifestText?: string|null}} [options]  manifestText: sibling build.gradle
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parseGradleLock(text, { manifestText = null } = {}) {
  const declared = readBuildGradle(manifestText);
  const entries = [];
  String(text ?? '')
    .split(/\r?\n/)
    .forEach((rawLine, idx) => {
      const line = rawLine.trim();
      if (line === '' || line.startsWith('#') || line.startsWith('empty=')) return;
      const m = LINE.exec(line);
      if (!m) throw new Error(`gradle.lockfile: line ${idx + 1} is not "group:artifact:version=configurations"`);
      const [, group, artifact, version, configs] = m;
      const configurations = configs
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean);
      const name = `${group}:${artifact}`;
      entries.push({
        package: name,
        version,
        isDirect: Boolean(declared?.has(name)),
        isDev: configurations.length > 0 && configurations.every((c) => TEST_CONFIGURATION.test(c)),
      });
    });
  return finaliseEntries(entries);
}
