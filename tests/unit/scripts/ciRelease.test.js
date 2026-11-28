// CI pack-and-launch smoke test and tag publish (NPX-007, epic 44 §3.4):
// .github/workflows/ci.yml, the scripts it runs (scripts/ci/) and RELEASING.md.
// The workflow itself only runs on GitHub, so its text is checked here, and
// the scripts' decision logic is tested directly.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RUNTIME_FILES,
  RUNTIME_DIRS,
  MAX_PACKED_BYTES,
  checkTarball,
  formatSize,
  sizeSummary,
} from '../../../scripts/ci/check-tarball.mjs';
import { checkTagVersion } from '../../../scripts/ci/check-tag-version.mjs';
import { findMainPage, windowLoadedExpression, installedBinPath } from '../../../scripts/ci/smoke-launch.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const WORKFLOW = read('.github/workflows/ci.yml');

/** The text of one top-level job in the workflow (from its key to the next job key). */
function jobText(name) {
  const lines = WORKFLOW.split(/\r?\n/);
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start < 0) return '';
  let end = lines.findIndex((l, i) => i > start && /^ {2}[A-Za-z0-9_-]+:\s*$/.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start, end).join('\n');
}

/** An `npm pack --json` entry with every runtime file and a small size. */
function goodPack(overrides = {}) {
  const files = [
    ...RUNTIME_FILES.map((p) => ({ path: p, size: 100 })),
    ...RUNTIME_DIRS.map((d) => ({ path: `${d}x.bin`, size: 100 })),
  ];
  return { filename: 'ombuto-codebase-insight-0.1.0.tgz', size: 12 * 1024 * 1024, unpackedSize: 40 * 1024 * 1024, files, bundled: [], ...overrides };
}

describe('workflow: smoke job on a release tag or a manual run, three OSes (criterion 1)', () => {
  const smoke = jobText('smoke');

  // The owner does not want CI on every push or merge: it runs for a v* tag or by hand.
  it('runs on a v* tag and on a manual run only, not on branch pushes or pull requests', () => {
    expect(WORKFLOW).toMatch(/^on:\s*$/m);
    expect(WORKFLOW).toMatch(/^ {2}push:\s*$/m);
    expect(WORKFLOW).toMatch(/tags:\s*\[\s*'v\*'\s*\]/);
    expect(WORKFLOW).toMatch(/^ {2}workflow_dispatch:/m);
    expect(WORKFLOW).not.toMatch(/^ {2}pull_request:/m);
    expect(WORKFLOW).not.toMatch(/^ {4}branches:/m);
  });

  it('runs on windows-latest, macos-latest and ubuntu-latest', () => {
    expect(smoke).not.toBe('');
    for (const os of ['windows-latest', 'macos-latest', 'ubuntu-latest']) expect(smoke).toContain(os);
    expect(smoke).toContain('runs-on: ${{ matrix.os }}');
  });

  it('runs npm ci, the unit tests, a renderer build and npm pack, in that order', () => {
    const steps = ['npm ci', 'npx vitest run --project unit tests/unit', 'npm run build', 'npm pack --json'];
    const at = steps.map((s) => smoke.indexOf(s));
    for (const [i, s] of steps.entries()) expect(at[i], s).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('installs the tarball in a clean temp dir and launches it, under xvfb on Linux only', () => {
    expect(smoke).toContain('node scripts/ci/smoke-launch.mjs');
    expect(smoke).toMatch(/xvfb-run -a node scripts\/ci\/smoke-launch\.mjs/);
    expect(smoke).toMatch(/if: runner\.os == 'Linux'[\s\S]*xvfb-run/);
    expect(smoke).toMatch(/if: runner\.os != 'Linux'[\s\S]*node scripts\/ci\/smoke-launch\.mjs/);
  });

  it('has a job timeout so a hung launch fails', () => {
    expect(smoke).toMatch(/timeout-minutes: \d+/);
  });

  it('uses the development Node from .nvmrc', () => {
    expect(smoke).toContain("node-version-file: '.nvmrc'");
  });
});

describe('smoke-launch helpers (criterion 1)', () => {
  it('finds the main window page among DevTools targets', () => {
    const targets = [
      { type: 'service_worker', url: 'file:///x/dist/renderer/sw.js', webSocketDebuggerUrl: 'ws://a' },
      { type: 'page', url: 'devtools://devtools/bundled/inspector.html', webSocketDebuggerUrl: 'ws://b' },
      { type: 'page', url: 'file:///C:/t/node_modules/ombuto-codebase-insight/dist/renderer/index.html', webSocketDebuggerUrl: 'ws://c' },
    ];
    expect(findMainPage(targets)?.webSocketDebuggerUrl).toBe('ws://c');
    expect(findMainPage([targets[0], targets[1]])).toBeNull();
    expect(findMainPage([])).toBeNull();
  });

  it('treats the window as loaded only when the document is complete and Vue has mounted into #app', () => {
    const expr = windowLoadedExpression();
    expect(expr).toContain("document.readyState === 'complete'");
    expect(expr).toContain("document.querySelector('#app')");
  });

  it('runs the installed bin shim (the .cmd one on Windows)', () => {
    expect(installedBinPath('/tmp/x', 'linux')).toBe(path.join('/tmp/x', 'node_modules', '.bin', 'ombuto-codebase-insight'));
    expect(installedBinPath('C:\\t', 'win32')).toBe(path.join('C:\\t', 'node_modules', '.bin', 'ombuto-codebase-insight.cmd'));
  });
});

describe('workflow: tarball assertions and size summary (criterion 2)', () => {
  it('checks the pack output with scripts/ci/check-tarball.mjs', () => {
    expect(jobText('smoke')).toMatch(/node scripts\/ci\/check-tarball\.mjs \S+/);
  });

  it('accepts a tarball with every runtime file of epic 44 §2 under 30 MB', () => {
    expect(checkTarball(goodPack()).errors).toEqual([]);
  });

  it('lists the runtime files of epic 44 §2', () => {
    for (const f of ['dist/renderer/index.html', 'resources/c4/known-externals.json', 'resources/models/registry.json', 'docs/Data Model/Schema.ddl', 'bin/ombuto-codebase-insight.js']) {
      expect(RUNTIME_FILES).toContain(f);
    }
    for (const d of ['resources/icons/', 'resources/grammars/']) expect(RUNTIME_DIRS).toContain(d);
  });

  it('fails when a runtime file or directory is missing', () => {
    const pack = goodPack();
    pack.files = pack.files.filter((f) => f.path !== 'docs/Data Model/Schema.ddl' && !f.path.startsWith('resources/grammars/'));
    const { errors } = checkTarball(pack);
    expect(errors.join('\n')).toContain('docs/Data Model/Schema.ddl');
    expect(errors.join('\n')).toContain('resources/grammars/');
  });

  it('fails when node-llama-cpp is in the files or bundled', () => {
    const withFile = goodPack();
    withFile.files.push({ path: 'node_modules/node-llama-cpp/package.json', size: 1 });
    expect(checkTarball(withFile).errors.join('\n')).toContain('node-llama-cpp');
    expect(checkTarball(goodPack({ bundled: ['node-llama-cpp'] })).errors.join('\n')).toContain('node-llama-cpp');
  });

  it('fails at 30 MB packed or more', () => {
    expect(MAX_PACKED_BYTES).toBe(30 * 1024 * 1024);
    expect(checkTarball(goodPack({ size: MAX_PACKED_BYTES })).errors.join('\n')).toMatch(/30 MB/);
    expect(checkTarball(goodPack({ size: MAX_PACKED_BYTES - 1 })).errors).toEqual([]);
  });

  it('fails on missing or malformed pack output', () => {
    expect(checkTarball(undefined).errors.length).toBeGreaterThan(0);
    expect(checkTarball({}).errors.length).toBeGreaterThan(0);
  });

  it('prints packed and unpacked sizes as a markdown summary', () => {
    const md = sizeSummary(goodPack(), 'ubuntu-latest');
    expect(md).toContain('ombuto-codebase-insight-0.1.0.tgz');
    expect(md).toMatch(/Packed[^\n]*12\.0 MB/);
    expect(md).toMatch(/Unpacked[^\n]*40\.0 MB/);
    expect(md).toContain('ubuntu-latest');
    expect(formatSize(1536)).toBe('1.5 KB');
  });
});

describe('workflow: publish on v* tags (criterion 3)', () => {
  const publish = jobText('publish');

  it('runs only on v* tags, after the smoke job', () => {
    expect(publish).not.toBe('');
    expect(publish).toContain("if: startsWith(github.ref, 'refs/tags/v')");
    expect(publish).toMatch(/needs: \[?smoke\]?/);
  });

  it('checks the tag matches package.json before publishing', () => {
    const check = publish.indexOf('node scripts/ci/check-tag-version.mjs');
    const pub = publish.indexOf('npm publish --provenance --access public');
    expect(check).toBeGreaterThan(-1);
    expect(pub).toBeGreaterThan(check);
  });

  it('publishes with provenance using the NPM_TOKEN secret', () => {
    expect(publish).toContain('npm publish --provenance --access public');
    expect(publish).toContain('NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}');
    expect(publish).toContain('id-token: write');
    expect(publish).toContain("registry-url: 'https://registry.npmjs.org'");
  });

  it('accepts only the tag v<package.json version>', () => {
    expect(checkTagVersion('v0.1.0', '0.1.0').ok).toBe(true);
    expect(checkTagVersion('refs/tags/v0.1.0', '0.1.0').ok).toBe(true);
    expect(checkTagVersion('v0.1.1', '0.1.0')).toMatchObject({ ok: false });
    expect(checkTagVersion('v0.1.1', '0.1.0').message).toContain('0.1.0');
    expect(checkTagVersion('0.1.0', '0.1.0').ok).toBe(false);
    expect(checkTagVersion('', '0.1.0').ok).toBe(false);
  });
});

describe('RELEASING.md (criterion 4)', () => {
  const doc = read('RELEASING.md');

  it('documents bumping the version and tagging', () => {
    expect(doc).toContain('npm version');
    expect(doc).toMatch(/git push[^\n]*--follow-tags|git push origin v/);
    expect(doc).toMatch(/\bv\*|v<version>|v0\.\d/);
  });

  it('documents the NPM_TOKEN secret', () => {
    expect(doc).toContain('NPM_TOKEN');
    expect(doc).toMatch(/secret/i);
  });

  it('documents checking the published package with npx', () => {
    expect(doc).toContain('npx ombuto-codebase-insight@<version> --version');
  });
});
