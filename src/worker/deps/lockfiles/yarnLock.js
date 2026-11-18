// yarn.lock parser: classic (v1) and Berry (v2+, a YAML document with a
// `__metadata` key).
//
// Each lockfile entry is keyed by the descriptors (`name@range`, comma
// separated) that resolved to it. Workspace, link, portal and patch entries
// are local or duplicates of a registry entry and are skipped.
//
// Direct: an entry whose descriptor matches a dependency range in the sibling
// package.json (or, in Berry, a range a workspace entry depends on). Dev:
// reachable only from devDependencies, following each entry's dependencies.
import { parseYaml } from './miniYaml.js';
import { devOnlyNodes, finaliseEntries, objectOr, readPackageJson } from './common.js';

const LOCAL_PROTOCOLS = /^(workspace|link|portal|patch):/;

/** `name@range` → { name, range }; scoped names keep their leading `@`. */
function splitDescriptor(descriptor) {
  const at = descriptor.indexOf('@', 1);
  if (at === -1) return { name: descriptor, range: '' };
  return { name: descriptor.slice(0, at), range: descriptor.slice(at + 1) };
}

function unquote(s) {
  const t = s.trim();
  return t.length >= 2 && t.startsWith('"') && t.endsWith('"') ? t.slice(1, -1) : t;
}

/** Splits `key value` where either side may be double-quoted. */
function splitPair(text, lineNo) {
  const m = /^("(?:[^"\\]|\\.)*"|\S+)\s+(.+)$/.exec(text);
  if (!m) throw new Error(`yarn.lock line ${lineNo}: expected "key value", got ${JSON.stringify(text)}`);
  return { key: unquote(m[1]), value: unquote(m[2]) };
}

function parseClassic(text) {
  const entries = [];
  let cur = null;
  let section = null;
  text.split(/\r?\n/).forEach((line, idx) => {
    const lineNo = idx + 1;
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) return;
    const indent = line.length - line.trimStart().length;
    if (indent === 0) {
      if (!trimmed.endsWith(':')) throw new Error(`yarn.lock line ${lineNo}: expected an entry header ending in ":"`);
      const descriptors = trimmed
        .slice(0, -1)
        .split(',')
        .map(unquote)
        .filter((d) => d !== '');
      if (descriptors.length === 0) throw new Error(`yarn.lock line ${lineNo}: empty entry header`);
      cur = { descriptors, version: null, resolution: null, dependencies: {}, lineNo };
      entries.push(cur);
      section = null;
      return;
    }
    if (!cur) throw new Error(`yarn.lock line ${lineNo}: indented line before any entry`);
    if (indent <= 2) {
      if (trimmed.endsWith(':')) {
        section = trimmed.slice(0, -1);
        return;
      }
      section = null;
      const { key, value } = splitPair(trimmed, lineNo);
      if (key === 'version') cur.version = value;
      return;
    }
    if (!section) throw new Error(`yarn.lock line ${lineNo}: unexpected indentation`);
    const { key, value } = splitPair(trimmed, lineNo);
    if (section === 'dependencies' || section === 'optionalDependencies') cur.dependencies[key] = value;
  });
  for (const e of entries) {
    if (!e.version) throw new Error(`yarn.lock line ${e.lineNo}: entry ${e.descriptors[0]} has no version`);
  }
  return entries;
}

function parseBerry(text) {
  const doc = parseYaml(text);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('yarn.lock: expected a mapping');
  const entries = [];
  for (const [key, value] of Object.entries(doc)) {
    if (key === '__metadata') continue;
    if (!value || typeof value !== 'object') throw new Error(`yarn.lock: entry ${key} is not a mapping`);
    if (value.version === undefined || value.version === null) throw new Error(`yarn.lock: entry ${key} has no version`);
    entries.push({
      descriptors: key
        .split(',')
        .map((d) => d.trim())
        .filter((d) => d !== ''),
      version: String(value.version),
      resolution: typeof value.resolution === 'string' ? value.resolution : null,
      dependencies: { ...objectOr(value.dependencies), ...objectOr(value.optionalDependencies) },
    });
  }
  return entries;
}

/**
 * @param {string} text  yarn.lock content
 * @param {{path?: string, manifestText?: string|null}} [options]  manifestText: sibling package.json
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parseYarnLock(text, { manifestText = null } = {}) {
  const source = String(text ?? '');
  const raw = /^__metadata:/m.test(source) ? parseBerry(source) : parseClassic(source);

  // Index every descriptor; local entries still index (workspaces are roots) but are not output.
  const byDescriptor = new Map();
  const entries = raw.map((e) => {
    const first = splitDescriptor(e.descriptors[0]);
    const resolutionRange = e.resolution ? splitDescriptor(e.resolution).range : '';
    const local = LOCAL_PROTOCOLS.test(first.range) || LOCAL_PROTOCOLS.test(resolutionRange);
    const alias = /^npm:((?:@[^/]+\/)?[^@]+)@/.exec(first.range);
    return { ...e, name: alias ? alias[1] : first.name, local };
  });
  entries.forEach((e, i) => {
    for (const d of e.descriptors) byDescriptor.set(d, i);
  });
  const resolve = (name, range) => byDescriptor.get(`${name}@${range}`) ?? byDescriptor.get(`${name}@npm:${range}`);

  const manifest = readPackageJson(manifestText);
  const prodRoots = new Set();
  const devRoots = new Set();
  if (manifest) {
    for (const [name, range] of manifest.prod) {
      const i = resolve(name, range);
      if (i !== undefined) prodRoots.add(i);
    }
    for (const [name, range] of manifest.dev) {
      const i = resolve(name, range);
      if (i !== undefined) devRoots.add(i);
    }
  }
  // Berry records each workspace's dependencies (dev included) on its entry.
  for (const e of entries) {
    if (!e.local || !e.descriptors.some((d) => splitDescriptor(d).range.startsWith('workspace:'))) continue;
    for (const [name, range] of Object.entries(e.dependencies)) {
      const i = resolve(name, String(range));
      if (i !== undefined && !devRoots.has(i)) prodRoots.add(i);
    }
  }

  const edgesOf = (i) => {
    const out = [];
    for (const [name, range] of Object.entries(entries[i].dependencies)) {
      const j = resolve(name, String(range));
      if (j !== undefined) out.push(j);
    }
    return out;
  };
  const devOnly = devOnlyNodes(edgesOf, prodRoots, devRoots);

  return finaliseEntries(
    entries.flatMap((e, i) =>
      e.local
        ? []
        : [{ package: e.name, version: e.version, isDirect: prodRoots.has(i) || devRoots.has(i), isDev: devOnly.has(i) }],
    ),
  );
}
