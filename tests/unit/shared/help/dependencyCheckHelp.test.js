// Dependency check help (DEPCK-006, epic 47 closeout): the glossary, the
// Dependencies screen help, the assumptions register and the Ask screen
// context describe the two checks — the advisory lookup (check_status) and
// the registry lookup (registry_status: latest version, licence,
// deprecation) — and the registry lookup order and budget (DEPCK-003).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openInsightDb } from '../../../../src/shared/db/insightDb.js';
import { buildScreenContext } from '../../../../src/main/help/screenContext.js';
import { REGISTRY_BUDGET_MS, REGISTRY_CONCURRENCY } from '../../../../src/worker/deps/lookups/registries/index.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const metric = (id) => JSON.parse(read('src/shared/help/metrics.json')).find((m) => m.id === id);
const assumption = (file, id) => JSON.parse(read(file)).entries.find((a) => a.id === id);
const BUDGET_S = `${REGISTRY_BUDGET_MS / 1000} s`;

describe('dependency check help (DEPCK-006)', () => {
  it('the "Not checked" metric explains both checks and the registry budget', () => {
    const m = metric('dependency_not_checked');
    expect(m).toBeDefined();
    expect(m.name).toBe('Not checked');
    expect(m.screens).toContain('deps');
    expect(m.short).toMatch(/advisor/i);
    expect(m.short).toMatch(/registry/i);
    expect(m.long).toMatch(/OSV/);
    expect(m.long).toMatch(/latest version, licence and deprecation/);
    expect(m.long).toMatch(/direct runtime/);
    expect(m.long).toContain(BUDGET_S);
    expect(m.long).toMatch(/advisory credit only/);
    expect(m.computedFrom).toEqual(expect.arrayContaining(['metric_dependency.check_status', 'metric_dependency.registry_status']));
  });

  it('the Dependencies screen maps its "Registry not checked" pill to that metric', () => {
    expect(read('src/renderer/views/DepsView.vue')).toMatch(/registry: 'dependency_not_checked'/);
  });

  it('the dependencies sub-score and package metrics describe registry-unchecked packages', () => {
    const s = metric('subscore_dependencies');
    expect(s.long).toMatch(/advisory credit only/);
    expect(s.long).toMatch(/registry/);
    expect(s.computedFrom).toContain('metric_dependency.registry_status');
    expect(metric('advisories').long).toMatch(/advisory lookup/);
    expect(metric('major_behind').long).toMatch(/Registry not checked/);
    expect(metric('license_flag').long).toMatch(/registry/i);
    expect(metric('deprecated_packages').long).toMatch(/registry/i);
  });

  it('the Dependencies screen help explains the two checks, the Unknown status and the registry notice', () => {
    const md = read('src/shared/help/screens/deps.md');
    expect(md).toMatch(/two checks/i);
    expect(md).toContain('not checked for advisories');
    expect(md).toContain('not checked against the registry');
    expect(md).toContain('**Registry not checked**');
    expect(md).toContain('**Unknown**');
    expect(md).toMatch(/direct dependencies first/i);
    expect(md).toContain(BUDGET_S);
  });

  it('the assumptions register states the registry lookup order, concurrency and budget, in the manual and generated files', () => {
    for (const file of ['src/shared/help/assumptions.manual.json', 'src/shared/help/assumptions.json']) {
      const d = assumption(file, 'health.dependencies');
      expect(d.effect).toMatch(/registry_status/);
      expect(d.effect).not.toMatch(/registry lookups off or offline/);
      const order = assumption(file, 'health.dependencies.registry-lookup');
      expect(order).toBeDefined();
      expect(order.area).toBe('health score');
      expect(order.statement).toMatch(/direct runtime, direct dev, transitive runtime, transitive dev/);
      expect(order.effect).toContain(`REGISTRY_CONCURRENCY = ${REGISTRY_CONCURRENCY}`);
      expect(order.effect).toContain(BUDGET_S);
      expect(order.source).toBe('src/worker/deps/lookups/registries/index.js#REGISTRY_BUDGET_MS');
    }
  });

  describe('Dependencies screen context', () => {
    let repoDir;
    let userDataPath;
    let db;
    const SHA = 'd'.repeat(40);

    beforeAll(() => {
      repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-deps-help-repo-'));
      userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-deps-help-ud-'));
      db = openInsightDb(repoDir, { userDataPath });
      db.prepare('INSERT INTO raw_snapshot (commit_sha, branch, committed_at, analysed_at) VALUES (?, ?, 1, 1)').run(SHA, 'main');
      db.prepare('INSERT INTO pipeline_run (commit_sha, started_at, finished_at, status) VALUES (?, 1, 2, ?)').run(SHA, 'done');
      db.prepare(
        `INSERT INTO metric_dependency (commit_sha, lockfile_path, ecosystem, package, version, is_direct, is_dev, check_status, registry_status)
         VALUES (?, 'package-lock.json', 'npm', 'react', '18.0.0', 1, 0, 'checked', 'not_checked')`,
      ).run(SHA);
    });
    afterAll(() => {
      db.close();
      fs.rmSync(userDataPath, { recursive: true, force: true });
      fs.rmSync(repoDir, { recursive: true, force: true });
    });

    it('names the two checks and what a registry-unchecked package leaves unknown', () => {
      const ctx = buildScreenContext(db, { screen: 'deps' });
      expect(ctx.text).toContain('0 not checked for advisories, 1 not checked against the registry (1 direct)');
      expect(ctx.text).toMatch(/Two checks: advisories \(OSV\.dev\) and the package registry/);
      expect(ctx.text).toMatch(/latest version, licence and deprecation are unknown/);
      expect(ctx.text).toMatch(/direct dependencies first/);
    });
  });
});
