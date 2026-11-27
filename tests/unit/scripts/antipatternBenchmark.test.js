// scripts/antipatterns/benchmark.mjs (XLAP-032, epic 41 NFR-073): measures
// the anti-pattern adapters + rules as a share of the Extract files stage.
// It runs Extract files headless into a throw-away database, timing every
// call to the engine (matchBlob: text hints, concept adapters, predicates and
// inline suppression), and reports the engine's time as a share of the stage
// and as the time it adds to the stage without it. The LibreChat result is
// recorded in the epic §13 and must be ≤ 10 %.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { measureExtract, formatBenchmark, NFR_073_LIMIT } from '../../../scripts/antipatterns/benchmark.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const SCRIPT = path.join(ROOT, 'scripts/antipatterns/benchmark.mjs');
const EPIC = path.join(ROOT, 'docs/Epics/epic_41_CROSS_LANGUAGE_ANTI_PATTERNS.md');

const DUP = (n) => `export function f${n}(a, b) {\n  if (a) return 1;\n  else if (b) return 2;\n  else if (a) return 3;\n  return 0;\n}\n`;
const FILES = {
  'src/one.js': DUP(1),
  'src/two.ts': DUP(2).replace('(a, b)', '(a: number, b: number)'),
  'src/three.py': 'def f(a, b):\n    if a:\n        return 1\n    elif a:\n        return 2\n',
  'src/four.rb': 'def f(a)\n  if a\n    1\n  elsif a\n    2\n  end\nend\n',
  'src/plain.js': 'export const x = 1;\n',
  'README.md': '# fixture\n',
};

async function makeRepo(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-xlap032-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'fx@example.com');
  await git.addConfig('user.name', 'fx');
  await git.addConfig('core.autocrlf', 'false');
  for (const [p, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), text);
  }
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('fixture');
  return dir;
}

describe('scripts/antipatterns/benchmark.mjs (XLAP-032)', () => {
  const h = {};

  beforeAll(async () => {
    h.grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'ruby'] });
    h.repo = await makeRepo(FILES);
    h.result = await measureExtract({ repoPath: h.repo, grammars: h.grammars, runs: 2 });
  }, 120_000);

  afterAll(() => {
    if (h.repo) fs.rmSync(h.repo, { recursive: true, force: true });
  });

  it('times the engine on every parsed blob of a supported language, inside the Extract files stage', () => {
    const r = h.result;
    expect(r.runs).toHaveLength(2);
    for (const run of r.runs) {
      expect(run.engineCalls).toBe(4 + 1); // the four rule files and plain.js; README.md is not parsed
      expect(run.matches).toBe(4);
      expect(run.engineMs).toBeGreaterThan(0);
      expect(run.extractMs).toBeGreaterThan(run.engineMs);
      expect(run.share).toBeCloseTo(run.engineMs / run.extractMs, 10);
      expect(run.added).toBeCloseTo(run.engineMs / (run.extractMs - run.engineMs), 10);
    }
    expect(r.files).toBe(Object.keys(FILES).length);
    expect(r.median.share).toBeGreaterThan(0);
    expect(r.median.share).toBeLessThan(1);
    expect(r.head).toMatch(/^[0-9a-f]{40}$/);
  });

  it('deletes its database and writes nothing into the repository', () => {
    for (const run of h.result.runs) expect(fs.existsSync(run.dbDir)).toBe(false);
    expect(fs.readdirSync(h.repo).sort()).toEqual(['.git', 'README.md', 'src']);
  });

  it('reports the share, the added time and the NFR-073 verdict', () => {
    const text = formatBenchmark(h.result);
    expect(text).toMatch(/adapters \+ rules/i);
    expect(text).toMatch(/share of Extract files/i);
    expect(text).toMatch(/NFR-073/);
    expect(text).toMatch(/\d+\.\d %/);
    expect(NFR_073_LIMIT).toBe(0.1);
  });

  it('runs from the command line with --json', () => {
    const out = execFileSync(process.execPath, [SCRIPT, h.repo, '--runs', '1', '--json'], { encoding: 'utf8', cwd: ROOT });
    const json = JSON.parse(out);
    expect(json.runs).toHaveLength(1);
    expect(json.runs[0].matches).toBe(4);
    expect(typeof json.median.share).toBe('number');
  }, 120_000);

  it('the epic §13 records the LibreChat result, and it is ≤ 10 %', () => {
    const epic = fs.readFileSync(EPIC, 'utf8');
    const s13 = epic.slice(epic.indexOf('## 13. Implementation Notes'));
    const line = s13.split('\n').find((l) => /NFR-073/.test(l) && /LibreChat/.test(l));
    expect(line, 'an NFR-073 LibreChat line in §13').toBeDefined();
    const m = line.match(/share of Extract files[^0-9]*(\d+(?:\.\d+)?) %/i);
    expect(m, line).not.toBeNull();
    expect(Number(m[1])).toBeLessThanOrEqual(NFR_073_LIMIT * 100);
  });
});
