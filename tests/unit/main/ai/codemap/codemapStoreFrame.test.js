// CMAP-005 (epic 26 §3): what the Map frame and the Report tab read from
// ai_code_map. getCodeMapById serves the frame document of one stored map; an
// update run records its stale modules and affected flows for the Report tab.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { storeCodemapRun, getCodeMapById, getLatestCodeMaps } from '../../../../../src/main/ai/codemap/codemapStore.js';
import { makeTempDb, COMMIT_A } from '../../queries/seedInsightDb.js';
import { seedValidationFixture, fixtureMap, replyOf } from './codemapValidateFixture.js';

let t;
let db;
beforeEach(() => {
  t = makeTempDb();
  db = t.db;
  seedValidationFixture(db, COMMIT_A);
});
afterEach(() => t.cleanup());

const output = (extra = {}) => ({
  commitSha: COMMIT_A,
  mode: 'full',
  provider: 'cli:claude',
  model: 'claude-opus-5-5',
  excluded: ['vendor/'],
  durationMs: 1000,
  rawOutput: replyOf(fixtureMap(COMMIT_A), '<div id="app"></div>'),
  ...extra,
});

describe('getCodeMapById', () => {
  it('reads one stored map with its HTML and computed object', () => {
    const { id } = storeCodemapRun(db, output());
    const row = getCodeMapById(db, id);
    expect(row).toMatchObject({ id, status: 'ok', html: '<div id="app"></div>' });
    expect(row.map.computed.nodes).toBeTruthy();
  });

  it('is null for an unknown or invalid id', () => {
    expect(getCodeMapById(db, 999)).toBeNull();
    expect(getCodeMapById(db, 'x')).toBeNull();
    expect(getCodeMapById(db, -1)).toBeNull();
  });
});

describe('an update run keeps its stale modules and affected flows for the Report tab', () => {
  it('stores validation.update with the stale modules and the affected flows', () => {
    const stale = { changed: ['src'], added: [], removed: ['old'] };
    const affectedFlows = [{ id: 'list-users', name: 'List users', entryPoint: 'http_route:src/routes.js#listUsers GET /users', files: ['src/users.js'] }];
    storeCodemapRun(db, output({ mode: 'update', stale, affectedFlows }));
    const { map } = getLatestCodeMaps(db);
    expect(map.mode).toBe('update');
    expect(map.validation.update).toEqual({ stale, affectedFlows });
  });

  it('a full run has no update section', () => {
    storeCodemapRun(db, output({ stale: { changed: ['src'], added: [], removed: [] }, affectedFlows: [] }));
    expect(getLatestCodeMaps(db).map.validation.update).toBeUndefined();
  });
});
