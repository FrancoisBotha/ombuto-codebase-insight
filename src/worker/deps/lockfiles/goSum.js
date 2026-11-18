// go.sum parser (DEPHL-002, FR-049), with the sibling go.mod for direct deps.
//
// Each go.sum line is `<module> <version>[/go.mod] <hash>`. A module version
// usually has two lines: the module zip hash and the hash of its go.mod
// (`<version>/go.mod`). Both are collapsed to one entry per module version.
//
// go.sum also keeps /go.mod hashes for versions the module graph looked at
// but minimal version selection did not pick (older versions of the same
// module, modules of tests of dependencies). Reporting those would flag
// versions the build never uses, so a version that has only a /go.mod hash
// is kept only when go.mod requires that exact version; versions with a zip
// hash are always kept.
//
// Direct = required by go.mod without a `// indirect` comment. Go has no dev
// dependencies, so nothing is dev. Without go.mod nothing is direct.
// `replace` directives are not applied: go.sum already holds the replacement
// module's hashes, and local (path) replacements have none.
import { finaliseEntries } from './common.js';

/**
 * Reads the require directives of a go.mod.
 *
 * @param {string|null|undefined} manifestText
 * @returns {Map<string, {version: string, indirect: boolean}> | null}  module path → requirement; null when missing
 */
export function readGoMod(manifestText) {
  if (typeof manifestText !== 'string' || manifestText.trim() === '') return null;
  const requires = new Map();
  let inRequireBlock = false;
  let inOtherBlock = false;

  const addRequirement = (spec, comment) => {
    const [mod, version] = spec.trim().split(/\s+/);
    if (!mod || !version) return;
    requires.set(unquote(mod), { version: unquote(version), indirect: /^\s*indirect\b/.test(comment ?? '') });
  };

  for (const rawLine of manifestText.split(/\r?\n/)) {
    const slashes = rawLine.indexOf('//');
    const code = (slashes === -1 ? rawLine : rawLine.slice(0, slashes)).trim();
    const comment = slashes === -1 ? null : rawLine.slice(slashes + 2);
    if (inRequireBlock || inOtherBlock) {
      if (code === ')') {
        inRequireBlock = false;
        inOtherBlock = false;
      } else if (inRequireBlock && code !== '') {
        addRequirement(code, comment);
      }
      continue;
    }
    const m = /^(\w+)\s*(.*)$/.exec(code);
    if (!m) continue;
    const [, verb, rest] = m;
    if (rest === '(') {
      if (verb === 'require') inRequireBlock = true;
      else inOtherBlock = true;
    } else if (verb === 'require') {
      addRequirement(rest, comment);
    }
  }
  return requires;
}

function unquote(s) {
  return /^".*"$|^`.*`$/.test(s) ? s.slice(1, -1) : s;
}

/**
 * @param {string} text  go.sum content
 * @param {{path?: string, manifestText?: string|null}} [options]  manifestText: sibling go.mod
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parseGoSum(text, { manifestText = null } = {}) {
  // module\0version → whether a module zip hash was seen
  const versions = new Map();
  String(text ?? '')
    .split(/\r?\n/)
    .forEach((rawLine, idx) => {
      const line = rawLine.trim();
      if (line === '') return;
      const fields = line.split(/\s+/);
      if (fields.length !== 3 || !/^[\w-]+:\S+$/.test(fields[2])) {
        throw new Error(`go.sum: line ${idx + 1} is not "<module> <version> <hash>"`);
      }
      const [mod, rawVersion] = fields;
      const goModOnly = rawVersion.endsWith('/go.mod');
      const version = goModOnly ? rawVersion.slice(0, -'/go.mod'.length) : rawVersion;
      if (!version.startsWith('v')) throw new Error(`go.sum: line ${idx + 1} has no module version`);
      const key = `${mod}\0${version}`;
      versions.set(key, (versions.get(key) ?? false) || !goModOnly);
    });

  const requires = readGoMod(manifestText);
  const entries = [];
  for (const [key, hasZip] of versions) {
    const [mod, version] = key.split('\0');
    const req = requires?.get(mod);
    const required = req !== undefined && req.version === version;
    if (!hasZip && !required) continue;
    entries.push({ package: mod, version, isDirect: required && !req.indirect, isDev: false });
  }
  return finaliseEntries(entries);
}
