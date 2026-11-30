// vcpkg.json manifest parser (CCPP-009, epic 53 FR-262). Read as JSON text;
// vcpkg is never run.
//
// A manifest is not a lockfile: vcpkg resolves versions from its baseline at
// install time, and the manifest does not record them. So:
//   - Every entry of `dependencies` (a port name string, or an object with
//     `name`) is listed, and all are direct (the project declares them).
//   - The version comes from the port's `overrides` entry (`version`,
//     `version-semver`, `version-date` or `version-string`, with
//     `#port-version` appended when that is above 0). A port with no override
//     has no version: its entry has version '' and is shown without one. A
//     dependency's `version>=` is a minimum, not the version used, and is not
//     read.
//   - A `"host": true` dependency is a build-time tool, so it is dev.
//   - Overrides of ports that are not dependencies, `features` dependencies
//     and the baseline are not read.
// The format is registered with versionOptional (see ./index.js) so the
// version-less entries are kept.
import { finaliseEntries } from './common.js';

const VERSION_KEYS = Object.freeze(['version', 'version-semver', 'version-date', 'version-string']);

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function overrideVersion(override) {
  for (const key of VERSION_KEYS) {
    const v = override[key];
    if (typeof v === 'string' && v.trim() !== '') {
      const port = Number(override['port-version']);
      return Number.isInteger(port) && port > 0 ? `${v.trim()}#${port}` : v.trim();
    }
  }
  return '';
}

/**
 * @param {string} text  vcpkg.json content
 * @param {{path?: string, manifestText?: string|null}} [options]  no other manifest is read
 * @returns {import('./common.js').LockfileEntry[]}  version '' when the manifest pins none
 * @throws {Error} on malformed JSON, a non-object, or `dependencies` / `overrides` that are not lists
 */
export function parseVcpkgManifest(text) {
  let manifest;
  try {
    manifest = JSON.parse(String(text ?? '').replace(/^﻿/, ''));
  } catch (err) {
    throw new Error(`vcpkg.json: not valid JSON (${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isObject(manifest)) throw new Error('vcpkg.json: not a JSON object');
  const dependencies = manifest.dependencies ?? [];
  const overrides = manifest.overrides ?? [];
  if (!Array.isArray(dependencies)) throw new Error('vcpkg.json: "dependencies" is not a list');
  if (!Array.isArray(overrides)) throw new Error('vcpkg.json: "overrides" is not a list');

  const versions = new Map();
  for (const o of overrides) {
    if (isObject(o) && typeof o.name === 'string' && o.name !== '' && !versions.has(o.name)) versions.set(o.name, overrideVersion(o));
  }

  const entries = [];
  for (const d of dependencies) {
    const name = typeof d === 'string' ? d : isObject(d) ? d.name : null;
    if (typeof name !== 'string' || name.trim() === '') continue;
    const pkg = name.trim();
    entries.push({ package: pkg, version: versions.get(pkg) ?? '', isDirect: true, isDev: isObject(d) && d.host === true });
  }
  return finaliseEntries(entries, { allowMissingVersion: true });
}
