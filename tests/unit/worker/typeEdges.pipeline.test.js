// Extract files → raw_type_ref and Transform → metric_type_edge /
// metric_type_ref_count (CDIAG-005, FR-110) on a fixture git repo of
// TypeScript files: a same-file reference, imported references, a same-module
// reference with no import, and references that resolve to nothing.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';

const FILES = {
  'src/models/base.ts': ['export class Base {', '  id: number;', '}', '', 'export interface Named {', '  name: string;', '}', ''].join('\n'),
  'src/models/role.ts': ['export class Role {', '  title: string;', '}', ''].join('\n'),
  'src/models/user.ts': [
    "import { Base, Named } from './base';",
    '',
    'class Address {',
    '  street: string;',
    '}',
    '',
    'export class User extends Base implements Named {',
    '  name: string;',
    '  home: Address;',
    '  role: Role;',
    '  el: HTMLElement;',
    '  boss(): User { return this; }',
    '}',
    '',
  ].join('\n'),
  'src/other/thing.ts': ['export class Thing implements Missing {', '}', ''].join('\n'),
};

async function makeFixtureRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-types-'));
  const git = simpleGit(dir);
  await git.init();
  await git.addConfig('user.email', 'test@example.com');
  await git.addConfig('user.name', 'Test');
  await git.addConfig('core.autocrlf', 'false');
  for (const [rel, content] of Object.entries(FILES)) {
    fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  await git.raw(['add', '-f', '--', '.']);
  await git.commit('first');
  const head = (await git.revparse(['HEAD'])).trim();
  return { dir, head };
}

describe('type references through Extract files and Transform', () => {
  let fixture;
  let grammars;
  let userDataPath;
  let db;
  let run;
  let result;

  beforeAll(async () => {
    fixture = await makeFixtureRepo();
    grammars = await loadGrammars({ languages: ['typescript'] });
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(fixture.dir, { userDataPath });
    run = runPipeline({
      db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) },
        {
          id: 'transform',
          label: 'Transform',
          run: (ctx) => {
            result = transformCommit(ctx);
            return result;
          },
        },
      ],
      post: () => {},
      startRun: { repoPath: fixture.dir, repoId: repoId(fixture.dir), headSha: fixture.head, branch: 'main' },
    });
  });
  afterAll(() => {
    if (db?.open) db.close();
    fs.rmSync(userDataPath, { recursive: true, force: true });
    fs.rmSync(fixture.dir, { recursive: true, force: true });
  });

  const edges = () =>
    db
      .prepare(
        `SELECT f.name AS from_name, e.kind, t.name AS to_name, e.from_path, e.to_path, e.line, e.ref_count
         FROM metric_type_edge e
         JOIN raw_symbol f ON f.id = e.from_symbol_id
         JOIN raw_symbol t ON t.id = e.to_symbol_id
         WHERE e.commit_sha = ?
         ORDER BY e.from_path, f.start_line, e.kind, e.to_path, t.start_line`,
      )
      .all(fixture.head);

  it('runs both stages to done', () => {
    expect(run.status).toBe('done');
  });

  it('writes resolved edges for same-file, imported and same-module references', () => {
    const rows = edges().map((e) => [e.from_name, e.kind, e.to_name, e.to_path]);
    expect(rows).toEqual([
      ['User', 'association', 'Role', 'src/models/role.ts'], // same module, no import
      ['User', 'association', 'Address', 'src/models/user.ts'], // same file
      ['User', 'association', 'User', 'src/models/user.ts'], // same file (self)
      ['User', 'extends', 'Base', 'src/models/base.ts'], // imported
      ['User', 'implements', 'Named', 'src/models/base.ts'], // imported
    ]);
    const ext = edges().find((e) => e.kind === 'extends');
    expect(ext).toMatchObject({ from_path: 'src/models/user.ts', line: 7, ref_count: 1 });
  });

  it('counts unresolved references as external per module and stores no edge for them', () => {
    const counts = db
      .prepare('SELECT module_path, ref_count, resolved_count, external_count FROM metric_type_ref_count WHERE commit_sha = ? ORDER BY module_path')
      .all(fixture.head);
    expect(counts).toEqual([
      { module_path: 'src/models', ref_count: 6, resolved_count: 5, external_count: 1 }, // HTMLElement
      { module_path: 'src/other', ref_count: 1, resolved_count: 0, external_count: 1 }, // Missing
    ]);
    expect(result.stats.types).toEqual({ refs: 7, resolved: 5, external: 2 });
  });

  it('writes identical rows when Transform runs again for the same commit', () => {
    const snapshot = () => ({
      edges: db.prepare('SELECT * FROM metric_type_edge WHERE commit_sha = ? ORDER BY rowid').all(fixture.head),
      counts: db.prepare('SELECT * FROM metric_type_ref_count WHERE commit_sha = ? ORDER BY rowid').all(fixture.head),
    });
    const before = snapshot();
    db.transaction(() => transformCommit({ db, commitSha: fixture.head }))();
    expect(snapshot()).toEqual(before);
    expect(before.edges.length).toBe(5);
  });
});
