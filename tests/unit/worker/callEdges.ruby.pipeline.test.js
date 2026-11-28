// Ruby calls end to end (RUBY-004, FR-181): the plain gem fixture
// (tests/fixtures/parse/ruby/gem/: lib/, spec/, bin/, a gemspec, a Gemfile and
// a Gemfile.lock) through Extract files → raw_call and Transform →
// metric_call_edge / metric_call_count, then the call graph and request flow
// diagrams, which show method-to-method calls.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { simpleGit } from 'simple-git';
import { openInsightDb, repoId } from '../../../src/shared/db/insightDb.js';
import { runPipeline } from '../../../src/worker/stageRunner.js';
import { runExtractFiles } from '../../../src/worker/stages/extractFiles.js';
import { transformCommit } from '../../../src/worker/stages/transform.js';
import { loadGrammars } from '../../../src/worker/parse/grammarLoader.js';
import { getDiagram } from '../../../src/main/diagrams/diagramQueries.js';

const GEM = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../fixtures/parse/ruby/gem');
const HELLO = 'lib/greeter/hello.rb';
const FORMATTER = 'lib/greeter/formatter.rb';
const GREETER = 'lib/greeter.rb';

function gemFiles(dir = GEM, prefix = '') {
  const out = {};
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) Object.assign(out, gemFiles(path.join(dir, entry.name), rel));
    else out[rel] = fs.readFileSync(path.join(dir, entry.name), 'utf8');
  }
  return out;
}

describe('ruby calls · plain gem fixture through Extract files and Transform', () => {
  let dir;
  let userDataPath;
  let db;
  let head;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-ruby-calls-'));
    const git = simpleGit(dir);
    await git.init();
    await git.addConfig('user.email', 'test@example.com');
    await git.addConfig('user.name', 'Test');
    await git.addConfig('core.autocrlf', 'false');
    for (const [rel, content] of Object.entries(gemFiles())) {
      fs.mkdirSync(path.join(dir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), content);
    }
    await git.raw(['add', '-f', '--', '.']);
    await git.commit('gem');
    head = (await git.revparse(['HEAD'])).trim();
    const grammars = await loadGrammars({ languages: ['ruby'] });
    userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    db = openInsightDb(dir, { userDataPath });
    const run = runPipeline({
      db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars }) },
        { id: 'transform', label: 'Transform', run: (ctx) => transformCommit(ctx) },
      ],
      post: () => {},
      startRun: { repoPath: dir, repoId: repoId(dir), headSha: head, branch: 'main' },
    });
    expect(run.status, run.error).toBe('done');
  });
  afterAll(() => {
    if (db?.open) db.close();
    if (userDataPath) fs.rmSync(userDataPath, { recursive: true, force: true });
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  const edges = () =>
    db
      .prepare(
        `SELECT f.qualified_name AS from_name, t.qualified_name AS to_name, e.to_path, e.resolution, e.call_count
         FROM metric_call_edge e
         JOIN raw_symbol f ON f.id = e.from_symbol_id
         JOIN raw_symbol t ON t.id = e.to_symbol_id
         WHERE e.commit_sha = ?
         ORDER BY e.from_path, from_name, e.to_path, to_name`,
      )
      .all(head)
      .map((r) => [r.from_name, r.to_name, r.to_path, r.resolution, r.call_count]);
  const edgesFrom = (from) => edges().filter((e) => e[0] === from).map((e) => e.slice(1));

  it('writes raw_call rows for Ruby methods', () => {
    const n = db.prepare("SELECT count(*) FROM raw_call c JOIN raw_blob b ON b.blob_sha = c.blob_sha WHERE b.language = 'ruby'").pluck().get();
    expect(n).toBeGreaterThan(20);
  });

  it('resolves method-to-method calls: implicit self, literal send, Const.new and Const.method', () => {
    expect(edgesFrom('Greeter::Hello#greet')).toEqual([
      // super goes to the superclass method (class Hello < Base, RUBY-005 type references).
      ['Greeter::Base#greet', HELLO, 'exact', 1],
      ['Greeter::Hello#fallback', HELLO, 'exact', 1],
      ['Greeter::Hello#log', HELLO, 'exact', 1],
      ['Greeter::Hello#tidy', HELLO, 'exact', 1],
      ['Greeter::Hello#verbose?', HELLO, 'exact', 1],
    ]);
    expect(edgesFrom('Greeter::Hello#wave')).toEqual([['Greeter::Hello#greet', HELLO, 'exact', 1]]);
    expect(edgesFrom('Greeter::Hello#shout')).toEqual([['Greeter::Hello#greet', HELLO, 'exact', 1]]);
    expect(edgesFrom('Greeter::Hello.loud')).toEqual([['Greeter::Hello.build', HELLO, 'exact', 1]]);
    expect(edgesFrom('Greeter::Hello.build')).toEqual([
      ['Greeter::Formatter.default', FORMATTER, 'name_only', 1],
      ['Greeter::Hello#initialize', HELLO, 'exact', 1],
    ]);
    expect(edgesFrom('Greeter.greet_all')).toEqual([
      // lib/greeter.rb requires both files, so these resolve through the import edges.
      ['Greeter::Formatter#initialize', FORMATTER, 'import', 1],
      ['Greeter::Hello#initialize', HELLO, 'import', 1],
    ]);
    expect(edgesFrom('Greeter::Formatter#format')).toEqual([['Greeter::Formatter#decorate', FORMATTER, 'exact', 1]]);
    expect(edgesFrom('Greeter::Formatter#banner')).toEqual([['Greeter::Formatter#footer', FORMATTER, 'exact', 1]]);
    expect(edgesFrom('Greeter::Formatter.default')).toEqual([['Greeter::Formatter#initialize', FORMATTER, 'exact', 1]]);
  });

  it('leaves calls on locals, instance variables and constants outside the repo unresolved', () => {
    expect(edgesFrom('Greeter::Base#greet')).toEqual([]); // @formatter&.format
    expect(edgesFrom('Greeter::Hello#log')).toEqual([]); // Kernel.puts
    const count = db
      .prepare(
        `SELECT c.call_count, c.resolved_count, c.unresolved_count FROM metric_call_count c
         JOIN raw_symbol s ON s.id = c.symbol_id WHERE c.commit_sha = ? AND s.qualified_name = ?`,
      )
      .get(head, 'Greeter.greet_all');
    expect(count).toEqual({ call_count: 4, resolved_count: 2, unresolved_count: 2 }); // names.map, hello.greet
  });

  it('shows the method-to-method calls in the call graph', () => {
    const d = getDiagram(db, head, 'call_graph', { kind: 'function', path: HELLO, name: 'Greeter::Hello#greet' }, { depth: 1 });
    expect(d.available, d.reason).toBe(true);
    const labels = d.nodes.map((n) => n.label).sort();
    expect(labels).toEqual(
      expect.arrayContaining(['Greeter::Hello#greet', 'Greeter::Hello#log', 'Greeter::Hello#verbose?', 'Greeter::Hello#fallback', 'Greeter::Hello#tidy', 'Greeter::Hello#wave', 'Greeter::Hello#shout']),
    );
    expect(d.edges.length).toBeGreaterThanOrEqual(6);
  });

  it('shows the method-to-method calls in a request flow', () => {
    const d = getDiagram(db, head, 'request_flow', { kind: 'function', path: GREETER, name: 'Greeter.greet_all' }, { depth: 2 });
    expect(d.available, d.reason).toBe(true);
    const calls = d.messages.filter((m) => m.kind === 'call');
    expect(calls.length).toBeGreaterThanOrEqual(2);
    const targets = calls.map((m) => d.participants.find((p) => p.id === m.to)?.label);
    expect(targets).toEqual(expect.arrayContaining(['Formatter', 'Hello']));
    expect(d.participants.filter((p) => p.kind === 'class').map((p) => p.id)).toEqual(
      expect.arrayContaining([`class:${FORMATTER}#Greeter::Formatter`, `class:${HELLO}#Greeter::Hello`]),
    );
  });
});
