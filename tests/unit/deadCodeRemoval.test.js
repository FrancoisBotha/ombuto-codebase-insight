// DEADC-015 (epic 39): the confident Likely Dead Code findings the fixed
// detector reported on this repository are removed. These checks pin the
// removals so the dead code does not come back unnoticed. They read the
// source text, so no module (Electron, workers, Vue) has to be loaded.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const source = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** A top-level declaration of `name` (exported or not): function, const or let. */
const declares = (name) => new RegExp(`^(?:export\\s+)?(?:async\\s+)?(?:function\\s*\\*?\\s*|const\\s+|let\\s+)${name}\\b`, 'm');

describe('DEADC-015: dead private functions are removed', () => {
  it.each([
    ['src/worker/transform/deadCode.js', 'moduleNameOf'],
    ['src/worker/deps/lockfiles/miniYaml.js', 'stripComment'],
    ['src/worker/transform/flowReach.js', 'byNumber'],
  ])('%s no longer declares %s', (file, name) => {
    expect(source(file)).not.toMatch(declares(name));
  });
});

describe('DEADC-015: unreferenced exports are removed', () => {
  it.each([
    ['src/main/ai/codemap/codemapIpc.js', 'CODEMAP_RUN_STATES'],
    ['src/main/ai/investigateGraph.js', 'INVESTIGATE_NODES'],
    ['src/main/ai/providers/ollamaProvider.js', 'LOOPBACK_HOSTS'],
    ['src/main/ai/reportNarrativeNodes/prompt.js', 'buildSystemPrompt'],
    ['src/main/ai/tools/maskedColumns.js', 'maskedColumnsOf'],
    ['src/main/ai/tools/queryHostClient.js', 'closeDefaultQueryHost'],
    ['src/main/diagrams/builders/requestFlow.js', 'unavailableRequestFlow'],
    ['src/main/repo/openRepo.js', 'findCompletedRunFor'],
    ['src/renderer/lib/aiDiagramModel.js', 'isAiKey'],
    ['src/renderer/lib/indexingModel.js', 'formatElapsed'],
    ['src/renderer/lib/random.js', 'rng'],
    ['src/renderer/lib/viewHelpers.js', 'sevOf'],
    ['src/shared/diagrams/callDiagramModel.js', 'PARTICIPANT_MODES'],
    ['src/shared/diagrams/diagramModel.js', 'SCOPE_KINDS'],
    ['src/shared/diagrams/diagramModel.js', 'ROW_FLAGS'],
    ['src/shared/diagrams/routeSurfaceModel.js', 'ROUTE_DOC_STATUSES'],
    ['src/shared/diagrams/testMapModel.js', 'TEST_MAP_SCOPES'],
    ['src/shared/diagrams/testMapModel.js', 'MODULE_TEST_STATUSES'],
    ['src/shared/security/matcher.js', 'ARG_KINDS'],
    ['src/worker/parse/fingerprints.js', 'DUPLICATE_GUARANTEE_TOKENS'],
    ['src/worker/parse/todos.js', 'extractTodos'],
  ])('%s no longer declares %s', (file, name) => {
    expect(source(file)).not.toMatch(declares(name));
  });
});

describe('DEADC-015: the unimported file is removed', () => {
  it('src/renderer/lib/treemap.js (buildTreemap, superseded by hotspotTreemap.js) is gone', () => {
    expect(fs.existsSync(path.join(ROOT, 'src/renderer/lib/treemap.js'))).toBe(false);
  });

  it('src/renderer/lib/constants.js no longer declares METRICS (used only by treemap.js)', () => {
    expect(source('src/renderer/lib/constants.js')).not.toMatch(declares('METRICS'));
  });
});

describe('DEADC-015: false positives are kept', () => {
  // Module URL passed to a worker as data (epic 39 §13.4): syncBridge.js hands
  // the module URL and export name to a worker that imports it.
  it.each([
    ['src/worker/deps/lookups/osvClient.js', 'lookupAdvisoriesOnline'],
    ['src/worker/deps/lookups/registries/index.js', 'lookupRegistriesOnline'],
  ])('%s still exports %s', (file, name) => {
    expect(source(file)).toMatch(declares(name));
    expect(source('src/worker/deps/lookups/syncBridge.js')).toContain(`exportName = '${name}'`);
  });
});
