#!/usr/bin/env node
// Checks the `npm pack --json` output (NPX-007, epic 44 §2, §3.4 and §4):
// the tarball holds the runtime files the app finds relative to its source,
// holds no node-llama-cpp, and is under 30 MB packed. Appends the packed and
// unpacked sizes to the GitHub job summary ($GITHUB_STEP_SUMMARY) and prints
// them to stdout.
//
//   node scripts/ci/check-tarball.mjs <pack.json> [label]
//
// Exits 1 with one line per problem on stderr when a check fails.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Epic 44 §2: files the app loads by path relative to its source files. */
export const RUNTIME_FILES = [
  'package.json',
  'bin/ombuto-codebase-insight.js',
  'bin/launcher.js',
  'src/main/main.js',
  'src/preload/preload.cjs',
  'src/mcp/server.js',
  'dist/renderer/index.html',
  'resources/c4/known-externals.json',
  'resources/models/registry.json',
  'docs/Data Model/Schema.ddl',
  'LICENSE',
  'NOTICE',
  'README.md',
];

/** Epic 44 §2: directories that must ship with at least one file in them. */
export const RUNTIME_DIRS = ['dist/renderer/assets/', 'resources/icons/', 'resources/grammars/'];

/** Epic 44 §4: the npm tarball stays under 30 MB packed. */
export const MAX_PACKED_BYTES = 30 * 1024 * 1024;

const FORBIDDEN_PACKAGE = 'node-llama-cpp';

/** Human-readable size: B, KB or MB (1024-based), one decimal. */
export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The problems with one `npm pack --json` entry; an empty `errors` passes.
 * @param {{ filename?: string, size?: number, unpackedSize?: number, files?: {path: string}[], bundled?: string[] }} pack
 * @returns {{ errors: string[] }}
 */
export function checkTarball(pack) {
  if (!pack || !Array.isArray(pack.files) || typeof pack.size !== 'number') {
    return { errors: ['npm pack output has no files list or size; was it run with --json?'] };
  }
  const errors = [];
  const paths = pack.files.map((f) => String(f.path).replace(/\\/g, '/'));
  const present = new Set(paths);

  for (const file of RUNTIME_FILES) {
    if (!present.has(file)) errors.push(`missing runtime file: ${file}`);
  }
  for (const dir of RUNTIME_DIRS) {
    if (!paths.some((p) => p.startsWith(dir))) errors.push(`missing runtime directory (no files): ${dir}`);
  }

  const llama = paths.filter((p) => p.split('/').includes(FORBIDDEN_PACKAGE));
  if (llama.length) errors.push(`tarball contains ${FORBIDDEN_PACKAGE}: ${llama.slice(0, 5).join(', ')}`);
  if ((pack.bundled ?? []).some((name) => name === FORBIDDEN_PACKAGE)) {
    errors.push(`tarball bundles ${FORBIDDEN_PACKAGE}`);
  }

  if (pack.size >= MAX_PACKED_BYTES) {
    errors.push(`tarball is ${formatSize(pack.size)} packed; it must stay under ${MAX_PACKED_BYTES / (1024 * 1024)} MB`);
  }
  return { errors };
}

/** The job-summary markdown: tarball name, packed and unpacked size, file count. */
export function sizeSummary(pack, label = '') {
  const title = label ? `npm tarball (${label})` : 'npm tarball';
  return [
    `### ${title}`,
    '',
    '| | |',
    '|---|---|',
    `| File | \`${pack.filename}\` |`,
    `| Packed | ${formatSize(pack.size)} (${pack.size} bytes, limit ${formatSize(MAX_PACKED_BYTES)}) |`,
    `| Unpacked | ${formatSize(pack.unpackedSize)} (${pack.unpackedSize} bytes) |`,
    `| Files | ${pack.files.length} |`,
    '',
  ].join('\n');
}

/** Reads `npm pack --json` output: an array with one entry per package. */
function readPackJson(file) {
  const text = fs.readFileSync(file, 'utf8');
  // npm can print lifecycle-script output before the JSON; start at the array.
  const start = text.indexOf('[');
  const parsed = JSON.parse(start >= 0 ? text.slice(start) : text);
  return Array.isArray(parsed) ? parsed[0] : parsed;
}

function main([file, label = process.env.RUNNER_OS ?? ''] = []) {
  if (!file) {
    process.stderr.write('usage: node scripts/ci/check-tarball.mjs <pack.json> [label]\n');
    return 2;
  }
  const pack = readPackJson(file);
  const { errors } = checkTarball(pack);
  if (pack && Array.isArray(pack.files)) {
    const md = sizeSummary(pack, label);
    process.stdout.write(`${md}\n`);
    if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
  }
  for (const e of errors) process.stderr.write(`check-tarball: ${e}\n`);
  if (!errors.length) process.stdout.write('check-tarball: OK\n');
  return errors.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
