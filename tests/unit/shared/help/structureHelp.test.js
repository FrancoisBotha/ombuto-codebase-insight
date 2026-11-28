// Structure help (STRAC-007, epic 48 closeout): the glossary, the Architecture
// screen help, the assumptions register and the Ask screen context describe
// the epic 48 rules — modules are folders with code, cycles / fan-in /
// fan-out use production edges only, test-only edges are shown on request,
// and co-change keeps code files only with at least 3 shared commits.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openInsightDb } from '../../../../src/shared/db/insightDb.js';
import { buildScreenContext } from '../../../../src/main/help/screenContext.js';
import { MIN_CO_COMMITS } from '../../../../src/worker/transform/cochange.js';
import { HIDDEN_COUPLING_MIN_CO_COMMITS } from '../../../../src/worker/report/providers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const metric = (id) => JSON.parse(read('src/shared/help/metrics.json')).find((m) => m.id === id);
const assumption = (file, id) => JSON.parse(read(file)).entries.find((a) => a.id === id);

describe('structure help (STRAC-007)', () => {
  it('the glossary says modules hold code and cycles, fan-in and fan-out leave out test-only edges', () => {
    expect(metric('subscore_structure').long).toMatch(/test-only/i);
    expect(metric('import_cycles').long).toMatch(/test-only/i);
    expect(metric('fan_in').long).toMatch(/source or test file/);
    expect(metric('fan_in').long).toMatch(/test-only/i);
    expect(metric('fan_out').long).toMatch(/test-only/i);
    expect(metric('import_count').long).toMatch(/test-only/i);
    expect(metric('lines_of_code').long).toMatch(/module/i);
    expect(metric('lines_of_code').long).toMatch(/source and test files/);
  });

  it('the glossary states the co-change rules: code files only, the shared-commit floors', () => {
    const c = metric('cochange_confidence').long;
    expect(c).toContain(`at least ${MIN_CO_COMMITS} shared commits`);
    expect(c).not.toMatch(/at least 2 shared commits/);
    expect(c).toMatch(/lockfiles/);
    expect(c).toMatch(/two source files/);
    expect(c).toContain(`${HIDDEN_COUPLING_MIN_CO_COMMITS} shared commits`);
  });

  it('the Architecture screen help explains the test-only toggle and what a module is', () => {
    const md = read('src/shared/help/screens/architecture.md');
    expect(md).toContain('**Show test-only dependencies**');
    expect(md).toMatch(/dashed grey/);
    expect(md).toMatch(/at least one source or test file/);
  });

  it('the structure assumption names production edges and code folders, in the manual and generated registers', () => {
    for (const file of ['src/shared/help/assumptions.manual.json', 'src/shared/help/assumptions.json']) {
      const a = assumption(file, 'health.structure');
      expect(a.statement).toMatch(/test-only/i);
      expect(a.effect).toMatch(/test_only = 0/);
      expect(a.effect).toMatch(/source or test file/);
    }
  });

  describe('Architecture screen context', () => {
    let repoDir;
    let userDataPath;
    let db;
    const SHA = 'c'.repeat(40);

    beforeAll(() => {
      repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-structure-help-repo-'));
      userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-structure-help-ud-'));
      db = openInsightDb(repoDir, { userDataPath });
      db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, 1, 1)').run(SHA, 'main');
      db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, 1, 2, ?)').run(SHA, 'done');
      const mod = db.prepare(
        'INSERT INTO metric_module (commit_sha, module_path, file_count, loc, fan_in, fan_out, instability, bus_factor, cycle_id) VALUES (?, ?, 1, 10, 0, 0, NULL, 1, NULL)',
      );
      mod.run(SHA, 'packages/converter');
      mod.run(SHA, 'packages/generator');
      const edge = db.prepare(
        'INSERT INTO metric_module_edge (commit_sha, from_module, to_module, import_count, in_cycle, test_only) VALUES (?, ?, ?, 1, 0, 1)',
      );
      edge.run(SHA, 'packages/converter', 'packages/generator');
      edge.run(SHA, 'packages/generator', 'packages/converter');
    });
    afterAll(() => {
      db.close();
      fs.rmSync(userDataPath, { recursive: true, force: true });
      fs.rmSync(repoDir, { recursive: true, force: true });
    });

    it('counts production edges and names the test-only edges apart', () => {
      const ctx = buildScreenContext(db, { screen: 'architecture' });
      expect(ctx.facts.edges).toBe(0);
      expect(ctx.facts.testOnlyEdges).toBe(2);
      expect(ctx.text).toMatch(/0 module edges, 0 import cycles/);
      expect(ctx.text).toMatch(/2 test-only module edges/);
      expect(ctx.text).toContain('packages/converter -> packages/generator');
    });
  });
});
