// NuGet packages.lock.json parser (DEPHL-002, FR-049), lockfile versions 1–2.
//
// `dependencies` maps each target framework (and framework/runtime pair) to
// the packages restored for it: `{ type, requested, resolved, … }`. Every
// target is read; the same package at the same version merges into one entry,
// different versions across targets stay separate.
//   - type Direct                 → direct
//   - Transitive, CentralTransitive → not direct
//   - Project                     → another project in the solution; skipped
// NuGet has no dev dependencies. A lockfile that references
// Microsoft.NET.Test.Sdk belongs to a test project, so all its packages are
// dev. Package ids are kept as written (NuGet ids are case-insensitive).
import { finaliseEntries, objectOr } from './common.js';

const TEST_SDK = 'microsoft.net.test.sdk';

/**
 * @param {string} text  packages.lock.json content
 * @param {{path?: string, manifestText?: string|null}} [options]
 * @returns {import('./common.js').LockfileEntry[]}
 */
export function parseNugetLock(text) {
  const doc = JSON.parse(text);
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('packages.lock.json: not a JSON object');
  const targets = doc.dependencies ?? {};
  if (targets === null || typeof targets !== 'object' || Array.isArray(targets)) {
    throw new Error('packages.lock.json: "dependencies" is not an object');
  }

  const found = [];
  for (const [target, packages] of Object.entries(targets)) {
    if (packages === null || typeof packages !== 'object' || Array.isArray(packages)) {
      throw new Error(`packages.lock.json: target ${target} is not an object`);
    }
    for (const [id, info] of Object.entries(packages)) {
      const { type, resolved } = objectOr(info);
      if (type === 'Project') continue;
      if (typeof resolved !== 'string' || resolved === '') continue;
      found.push({ package: id, version: resolved, isDirect: type === 'Direct' });
    }
  }

  const testProject = found.some((e) => e.isDirect && e.package.toLowerCase() === TEST_SDK);
  return finaliseEntries(found.map((e) => ({ ...e, isDev: testProject })));
}
