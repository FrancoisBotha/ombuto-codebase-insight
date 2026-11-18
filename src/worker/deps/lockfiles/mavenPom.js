// Maven pom.xml parser (DEPHL-002, FR-049).
//
// A pom is a manifest, not a lockfile: it lists the project's direct
// dependencies only, and their versions may live elsewhere. This parser reads
// the project's own <dependencies> (not those of plugins or profiles, and not
// <dependencyManagement>, which only constrains versions) and resolves each
// version from what the same pom defines:
//   - ${…} placeholders from <properties>, plus project.version / groupId /
//     artifactId and project.parent.* (properties may nest);
//   - a missing <version> from this pom's own <dependencyManagement>.
// Anything it cannot resolve is skipped and counted, not guessed: versions
// managed by an imported BOM or the parent pom, properties defined in the
// parent, and version ranges. The count is logged once per pom.
//
// Package names are `groupId:artifactId` (the OSV / Maven Central form).
// Every entry is direct; `<scope>test</scope>` marks it dev. Transitive
// dependencies need Maven's resolver and are not read.
import { parseXml, child, children, childText } from './miniXml.js';
import { finaliseEntries } from './common.js';

const PLACEHOLDER = /\$\{([^}]*)\}/g;

/**
 * Expands ${…} placeholders. Returns null if any placeholder is undefined or
 * refers back to itself.
 */
function interpolate(value, props, seen = new Set()) {
  if (value === null || value === undefined) return null;
  let unresolved = false;
  const out = String(value).replace(PLACEHOLDER, (whole, rawKey) => {
    const key = rawKey.trim();
    if (seen.has(key) || !props.has(key)) {
      unresolved = true;
      return whole;
    }
    const inner = interpolate(props.get(key), props, new Set([...seen, key]));
    if (inner === null) {
      unresolved = true;
      return whole;
    }
    return inner;
  });
  return unresolved ? null : out.trim();
}

function readProperties(project) {
  const props = new Map();
  for (const p of child(project, 'properties')?.children ?? []) props.set(p.name, p.text.trim());

  const parent = child(project, 'parent');
  const builtins = {
    'project.groupId': childText(project, 'groupId') ?? childText(parent, 'groupId'),
    'project.artifactId': childText(project, 'artifactId'),
    'project.version': childText(project, 'version') ?? childText(parent, 'version'),
    'project.parent.groupId': childText(parent, 'groupId'),
    'project.parent.artifactId': childText(parent, 'artifactId'),
    'project.parent.version': childText(parent, 'version'),
  };
  // Maven 2 aliases, still seen in old poms.
  builtins['pom.groupId'] = builtins['project.groupId'];
  builtins['pom.version'] = builtins['project.version'];
  builtins.version = builtins['project.version'];
  for (const [key, value] of Object.entries(builtins)) if (value !== null) props.set(key, value);
  return props;
}

function dependencyList(container) {
  return children(child(container, 'dependencies'), 'dependency');
}

const isRange = (version) => /^[[(]|,/.test(version);

/**
 * @param {string} text  pom.xml content
 * @param {{path?: string, manifestText?: string|null, log?: (message: string) => void}} [options]
 *   log: receives the skipped-entry count; defaults to console.warn
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parseMavenPom(text, { path = 'pom.xml', log = (message) => console.warn(message) } = {}) {
  const project = parseXml(text);
  if (project.name !== 'project') throw new Error(`pom.xml: root element is <${project.name}>, not <project>`);

  const props = readProperties(project);
  const coordinate = (dep) => {
    const groupId = interpolate(childText(dep, 'groupId'), props);
    const artifactId = interpolate(childText(dep, 'artifactId'), props);
    return groupId && artifactId ? `${groupId}:${artifactId}` : null;
  };

  // Versions this pom manages for itself. Imported BOMs (type pom, scope
  // import) only point at other poms and are not read.
  const managed = new Map();
  for (const dep of dependencyList(child(project, 'dependencyManagement'))) {
    if (childText(dep, 'scope') === 'import' && childText(dep, 'type') === 'pom') continue;
    const name = coordinate(dep);
    const version = childText(dep, 'version');
    if (name && version && !managed.has(name)) managed.set(name, version);
  }

  const entries = [];
  let skipped = 0;
  for (const dep of dependencyList(project)) {
    const name = coordinate(dep);
    const declared = childText(dep, 'version') ?? (name ? managed.get(name) : undefined) ?? null;
    const version = interpolate(declared, props);
    if (!name || !version || isRange(version)) {
      skipped++;
      continue;
    }
    entries.push({ package: name, version, isDirect: true, isDev: childText(dep, 'scope') === 'test' });
  }

  if (skipped > 0) {
    log(
      `maven: ${path}: skipped ${skipped} ${skipped === 1 ? 'dependency' : 'dependencies'} whose version is not ` +
        'defined in this pom (BOM-managed, parent-defined or a version range)',
    );
  }
  return finaliseEntries(entries);
}
