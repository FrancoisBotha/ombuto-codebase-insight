// PIPE-001: the shared per-repo stage-switch registry (epic 32 §3, §7, §8).
// Checks the registry against the worker's real stage list and against
// docs/Data Model/Schema.ddl, so a renamed stage or table fails here.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import {
  SWITCH_IDS,
  STAGE_SWITCHES,
  LOCKED_STAGES,
  SWITCH_STATE,
  SWITCH_STATES,
  OFF_FOR_REPO_REASON,
  NEEDS_HISTORY_REASON,
  OFF_IN_SETTINGS_REASON,
  switchById,
  defaultSwitches,
  resolveSwitches,
} from '../../../../src/shared/pipeline/stageSwitches.js';
import { STAGES } from '../../../../src/worker/stages/index.js';

const DDL_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../docs/Data Model/Schema.ddl');

const IDS = ['extract_history', 'extract_blame', 'dependencies', 'secret_scan', 'ai_enrichment', 'embed_code'];

describe('stage switch registry', () => {
  it('exports the six switch ids in pipeline order', () => {
    expect(SWITCH_IDS).toEqual(IDS);
    expect(STAGE_SWITCHES.map((s) => s.id)).toEqual(IDS);
  });

  it('names the stage, label, needs relation, carry-forward tables and global setting of each switch', () => {
    const view = Object.fromEntries(
      STAGE_SWITCHES.map((s) => [s.id, { stage: s.stage, label: s.label, needs: s.needs, carryForward: s.carryForward, globalSetting: s.globalSetting }]),
    );
    expect(view).toEqual({
      extract_history: { stage: 'extract_history', label: 'Extract history', needs: null, carryForward: [], globalSetting: null },
      extract_blame: { stage: 'extract_blame', label: 'Extract blame', needs: 'extract_history', carryForward: [], globalSetting: null },
      dependencies: {
        stage: 'deps_secrets',
        label: 'Dependencies',
        needs: null,
        carryForward: ['metric_dependency', 'metric_dependency_advisory', 'metric_dependency_skipped_lockfile'],
        globalSetting: null,
      },
      secret_scan: { stage: 'deps_secrets', label: 'Secret scan', needs: null, carryForward: ['metric_secret_finding'], globalSetting: 'secretScan' },
      ai_enrichment: { stage: 'ai_enrichment', label: 'AI enrichment', needs: null, carryForward: ['ai_module_summary'], globalSetting: 'moduleSummaries' },
      embed_code: { stage: 'embed_code', label: 'Embed code', needs: null, carryForward: [], globalSetting: 'semanticSearch' },
    });
  });

  it('is frozen so no caller can change it', () => {
    expect(Object.isFrozen(STAGE_SWITCHES)).toBe(true);
    for (const s of STAGE_SWITCHES) {
      expect(Object.isFrozen(s)).toBe(true);
      expect(Object.isFrozen(s.carryForward)).toBe(true);
    }
    expect(Object.isFrozen(LOCKED_STAGES)).toBe(true);
  });

  it('looks a switch up by id', () => {
    expect(switchById('secret_scan')?.stage).toBe('deps_secrets');
    expect(switchById('nope')).toBeNull();
  });

  it('lists the locked stages with their lock reason', () => {
    expect(LOCKED_STAGES.map((s) => [s.stage, s.label])).toEqual([
      ['extract_files', 'Extract files'],
      ['transform', 'Transform structure & history'],
      ['load_reporting', 'Load reporting'],
    ]);
    expect(LOCKED_STAGES[0].reason).toBe('Every other stage depends on this');
    for (const s of LOCKED_STAGES) {
      expect(typeof s.reason).toBe('string');
      expect(s.reason.length).toBeGreaterThan(0);
    }
  });

  it('defines the pipeline_run.stage_switches state values', () => {
    expect(SWITCH_STATE).toEqual({ RAN: 'ran', OFF: 'off', CARRIED: 'carried', OFF_GLOBAL: 'off_global' });
    expect(SWITCH_STATES).toEqual(['ran', 'off', 'carried', 'off_global']);
    expect(Object.isFrozen(SWITCH_STATE)).toBe(true);
  });

  it('defines the skip and lock reasons the screen shows', () => {
    expect(OFF_FOR_REPO_REASON).toBe('Off for this repo');
    expect(NEEDS_HISTORY_REASON).toBe('Needs Extract history');
    expect(OFF_IN_SETTINGS_REASON).toBe('Off in Repository Settings');
  });
});

describe('registry against the worker and Schema.ddl', () => {
  let db;
  beforeAll(() => {
    db = new Database(':memory:');
    db.exec(fs.readFileSync(DDL_PATH, 'utf8'));
  });
  afterAll(() => db?.close());

  it('every stage id in the registry exists in the worker stage list', () => {
    const workerIds = STAGES.map((s) => s.id);
    for (const s of STAGE_SWITCHES) expect(workerIds).toContain(s.stage);
    for (const s of LOCKED_STAGES) expect(workerIds).toContain(s.stage);
  });

  it('every worker stage is either switchable or locked', () => {
    const covered = new Set([...STAGE_SWITCHES.map((s) => s.stage), ...LOCKED_STAGES.map((s) => s.stage)]);
    expect(STAGES.map((s) => s.id).filter((id) => !covered.has(id))).toEqual([]);
  });

  it('the locked stage labels match the worker labels', () => {
    const labels = Object.fromEntries(STAGES.map((s) => [s.id, s.label]));
    for (const s of LOCKED_STAGES) expect(s.label).toBe(labels[s.stage]);
  });

  it('every needs target is another switch id', () => {
    for (const s of STAGE_SWITCHES) if (s.needs !== null) expect(SWITCH_IDS).toContain(s.needs);
  });

  it('every carry-forward table exists in Schema.ddl with a commit_sha column', () => {
    const tables = STAGE_SWITCHES.flatMap((s) => s.carryForward);
    expect(tables.length).toBe(5);
    for (const table of tables) {
      const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((r) => r.name);
      expect(columns, `${table} missing from Schema.ddl`).not.toEqual([]);
      expect(columns, `${table} has no commit_sha`).toContain('commit_sha');
    }
  });
});

describe('defaultSwitches', () => {
  it('turns every switch on', () => {
    expect(defaultSwitches()).toEqual(Object.fromEntries(IDS.map((id) => [id, true])));
  });

  it('returns a fresh object each call', () => {
    const a = defaultSwitches();
    a.embed_code = false;
    expect(defaultSwitches().embed_code).toBe(true);
  });
});

describe('resolveSwitches', () => {
  const allOnGlobals = { secretScan: true, moduleSummaries: true, semanticSearch: true };

  it('runs everything with nothing stored', () => {
    const r = resolveSwitches(undefined, allOnGlobals);
    for (const id of IDS) expect(r[id]).toEqual({ run: true, state: 'ran', reason: null });
  });

  it('treats a corrupt store as all on and ignores unknown ids and non-boolean values', () => {
    for (const stored of [null, 'x', 42, [], { embed_code: 'off', bogus: false }]) {
      const r = resolveSwitches(stored, allOnGlobals);
      expect(Object.keys(r)).toEqual(IDS);
      for (const id of IDS) expect(r[id].run).toBe(true);
    }
  });

  it('marks a switched-off stage off for this repo', () => {
    const r = resolveSwitches({ embed_code: false }, allOnGlobals);
    expect(r.embed_code).toEqual({ run: false, state: 'off', reason: 'Off for this repo' });
    expect(r.ai_enrichment.run).toBe(true);
  });

  it('turns blame off when history is off', () => {
    for (const blame of [true, false]) {
      const r = resolveSwitches({ extract_history: false, extract_blame: blame }, allOnGlobals);
      expect(r.extract_history).toEqual({ run: false, state: 'off', reason: 'Off for this repo' });
      expect(r.extract_blame).toEqual({ run: false, state: 'off', reason: 'Needs Extract history' });
    }
  });

  it('keeps blame off for this repo when only blame is off', () => {
    const r = resolveSwitches({ extract_blame: false }, allOnGlobals);
    expect(r.extract_history.run).toBe(true);
    expect(r.extract_blame).toEqual({ run: false, state: 'off', reason: 'Off for this repo' });
  });

  it('marks off_global when the Settings switch is off, even if the repo switch is off too', () => {
    const r = resolveSwitches({ secret_scan: false }, { secretScan: false, moduleSummaries: false, semanticSearch: false });
    expect(r.secret_scan).toEqual({ run: false, state: 'off_global', reason: 'Off in Repository Settings' });
    expect(r.ai_enrichment).toEqual({ run: false, state: 'off_global', reason: 'Off in Repository Settings' });
    expect(r.embed_code).toEqual({ run: false, state: 'off_global', reason: 'Off in Repository Settings' });
    expect(r.dependencies.run).toBe(true);
  });

  it('only a false global setting counts as off', () => {
    const r = resolveSwitches({}, {});
    for (const id of IDS) expect(r[id].run).toBe(true);
    expect(resolveSwitches({}, undefined).secret_scan.run).toBe(true);
  });
});
