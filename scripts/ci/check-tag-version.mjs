#!/usr/bin/env node
// The publish job's guard (NPX-007, epic 44 §3.4): the pushed tag must be
// exactly `v<version>` for the version in package.json.
//
//   node scripts/ci/check-tag-version.mjs [tag]   (default: $GITHUB_REF_NAME)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Whether `tag` (a bare name or a refs/tags/ ref) is `v<version>`.
 * @returns {{ ok: boolean, message: string }}
 */
export function checkTagVersion(tag, version) {
  const name = String(tag ?? '').replace(/^refs\/tags\//, '');
  const expected = `v${version}`;
  if (name === expected) return { ok: true, message: `tag ${name} matches package.json version ${version}` };
  return {
    ok: false,
    message: `tag "${name}" does not match package.json version ${version} (expected ${expected}); ` +
      'bump the version with npm version and tag that commit',
  };
}

function main([tag = process.env.GITHUB_REF_NAME] = []) {
  const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const result = checkTagVersion(tag, version);
  (result.ok ? process.stdout : process.stderr).write(`check-tag-version: ${result.message}\n`);
  return result.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
