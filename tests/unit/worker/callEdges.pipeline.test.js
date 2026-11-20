// Extract files → raw_call and Transform → metric_call_edge,
// metric_call_external and metric_call_count (CALLG-003, FR-129, NFR-037,
// NFR-038) on one fixture git repo per language. Each fixture has a method
// call on a typed field, an imported function, recursion, a name that is
// ambiguous and must stay unresolved, and (where the language can say so) a
// call into an external package and interface-typed fields with one and with
// two implementations.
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

const lines = (...l) => `${l.join('\n')}\n`;

/** A fixture repo plus a database, with one commit per `commit()` call. */
function harness(files, languages) {
  const h = { results: [], heads: [] };
  h.setup = async () => {
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-calls-'));
    h.git = simpleGit(h.dir);
    await h.git.init();
    await h.git.addConfig('user.email', 'test@example.com');
    await h.git.addConfig('user.name', 'Test');
    await h.git.addConfig('core.autocrlf', 'false');
    h.grammars = await loadGrammars({ languages });
    h.userDataPath = fs.mkdtempSync(path.join(os.tmpdir(), 'insight-userdata-'));
    h.db = openInsightDb(h.dir, { userDataPath: h.userDataPath });
    await h.commit(files);
  };
  h.commit = async (changes) => {
    for (const [rel, content] of Object.entries(changes)) {
      fs.mkdirSync(path.join(h.dir, path.dirname(rel)), { recursive: true });
      fs.writeFileSync(path.join(h.dir, rel), content);
    }
    await h.git.raw(['add', '-f', '--', '.']);
    await h.git.commit(`commit ${h.heads.length + 1}`);
    const head = (await h.git.revparse(['HEAD'])).trim();
    h.heads.push(head);
    let result = null;
    const run = runPipeline({
      db: h.db,
      stages: [
        { id: 'extract_files', label: 'Extract files', run: (ctx) => runExtractFiles(ctx, { grammars: h.grammars }) },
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
      startRun: { repoPath: h.dir, repoId: repoId(h.dir), headSha: head, branch: 'main' },
    });
    expect(run.status, run.error).toBe('done');
    h.results.push(result);
    h.head = head;
    return result;
  };
  h.teardown = () => {
    if (h.db?.open) h.db.close();
    if (h.userDataPath) fs.rmSync(h.userDataPath, { recursive: true, force: true });
    if (h.dir) fs.rmSync(h.dir, { recursive: true, force: true });
  };
  const qn = (alias) => `coalesce(${alias}.qualified_name, ${alias}.name)`;
  /** [from, to, to_path, resolution, call_count] for the head commit. */
  h.edges = (commit = h.head) =>
    h.db
      .prepare(
        `SELECT ${qn('f')} AS from_name, ${qn('t')} AS to_name, e.to_path, e.resolution, e.call_count
         FROM metric_call_edge e
         JOIN raw_symbol f ON f.id = e.from_symbol_id
         JOIN raw_symbol t ON t.id = e.to_symbol_id
         WHERE e.commit_sha = ?
         ORDER BY e.from_path, from_name, e.to_path, to_name`,
      )
      .all(commit)
      .map((r) => [r.from_name, r.to_name, r.to_path, r.resolution, r.call_count]);
  h.edgesFrom = (from) => h.edges().filter((e) => e[0] === from).map((e) => e.slice(1));
  h.externals = (commit = h.head) =>
    h.db
      .prepare(
        `SELECT ${qn('f')} AS from_name, x.package, x.call_count
         FROM metric_call_external x JOIN raw_symbol f ON f.id = x.from_symbol_id
         WHERE x.commit_sha = ? ORDER BY from_name, x.package`,
      )
      .all(commit)
      .map((r) => [r.from_name, r.package, r.call_count]);
  h.count = (name, commit = h.head) =>
    h.db
      .prepare(
        `SELECT c.path, c.call_count, c.resolved_count, c.external_count, c.unresolved_count
         FROM metric_call_count c JOIN raw_symbol s ON s.id = c.symbol_id
         WHERE c.commit_sha = ? AND ${qn('s')} = ?`,
      )
      .get(commit, name);
  return h;
}

/**
 * The shared expectations: `load` calls a typed field's method, an imported
 * function and an ambiguous name; `factorial` recurses.
 */
function commonCases(h, c) {
  it('resolves a method call on a typed field', () => {
    expect(h.edgesFrom(c.load)).toContainEqual([c.find, c.repoPath, c.findKind ?? 'typed_receiver', 1]);
  });

  it('resolves an imported function through the import', () => {
    expect(h.edgesFrom(c.load)).toContainEqual([c.helper, c.helperPath, 'import', 1]);
  });

  it('resolves recursion to a self-edge', () => {
    expect(h.edgesFrom(c.factorial)).toEqual([[c.factorial, c.factorialPath, 'exact', 1]]);
  });

  it('resolves a this / self member call exactly', () => {
    expect(h.edgesFrom(c.load)).toContainEqual([c.check, c.factorialPath, 'exact', 1]);
  });

  it('leaves an ambiguous name unresolved and stores no edge for it (NFR-038)', () => {
    const targets = h.edgesFrom(c.load).map((e) => e[0]);
    for (const t of c.ambiguous) expect(targets).not.toContain(t);
  });

  it('counts the calls per function, unresolved included', () => {
    expect(h.count(c.load)).toEqual({ path: c.factorialPath, ...c.loadCounts });
  });
}

// ---------------------------------------------------------------------------
// TypeScript
// ---------------------------------------------------------------------------

const TS_FILES = {
  'src/app/repo.ts': lines('export class Repo {', '  find(id: string): string { return id; }', '}'),
  'src/app/helper.ts': lines('export function helper(x: string): string { return x; }'),
  'src/app/a.ts': lines('export function process(x: string): string { return x; }'),
  'src/app/b.ts': lines('export function process(x: string): string { return x; }'),
  'src/app/lonely.ts': lines('export function lonely(): number { return 1; }'),
  'src/app/store.ts': lines(
    'export interface Store {',
    '  save(x: string): void;',
    '}',
    'export class SqlStore implements Store {',
    '  save(x: string): void {}',
    '}',
    'export interface Notifier {',
    '  send(x: string): void;',
    '}',
    'export class MailNotifier implements Notifier {',
    '  send(x: string): void {}',
    '}',
    'export class SmsNotifier implements Notifier {',
    '  send(x: string): void {}',
    '}',
  ),
  'src/app/service.ts': lines(
    "import { helper } from './helper';",
    "import { Repo } from './repo';",
    "import { Store, Notifier } from './store';",
    "import axios from 'axios';",
    "import { debounce as later } from 'lodash/fp';",
    '',
    'export class Service {',
    '  private repo: Repo;',
    '  private store: Store;',
    '  private notifier: Notifier;',
    '',
    '  load(id: string): string {',
    '    const item = this.repo.find(id);',
    '    this.store.save(item);',
    '    this.notifier.send(item);',
    '    this.check(item);',
    '    helper(item);',
    '    process(item);',
    '    lonely();',
    '    axios.get(id);',
    '    later(item);',
    '    return item;',
    '  }',
    '',
    '  check(x: string): void {}',
    '',
    '  repoOf(): Repo { return this.repo; }',
    '',
    '  chained(id: string): string {',
    '    return this.repoOf().find(id);',
    '  }',
    '}',
    '',
    'export function factorial(n: number): number {',
    '  return n <= 1 ? 1 : n * factorial(n - 1);',
    '}',
  ),
  'src/other/tool.ts': lines(
    'export function tool(): number {',
    '  return local() + local();',
    '}',
    'function local(): number { return 1; }',
  ),
};

describe('call resolution · typescript', () => {
  const h = harness(TS_FILES, ['typescript']);
  beforeAll(h.setup);
  afterAll(h.teardown);

  commonCases(h, {
    load: 'Service.load',
    find: 'Repo.find',
    repoPath: 'src/app/repo.ts',
    helper: 'helper',
    helperPath: 'src/app/helper.ts',
    factorial: 'factorial',
    factorialPath: 'src/app/service.ts',
    check: 'Service.check',
    ambiguous: ['process'],
    // find, save, send, check, helper, process, lonely, get, later
    loadCounts: { call_count: 9, resolved_count: 5, external_count: 2, unresolved_count: 2 },
  });

  it('resolves an interface-typed field to its single implementation', () => {
    expect(h.edgesFrom('Service.load')).toContainEqual(['SqlStore.save', 'src/app/store.ts', 'typed_receiver', 1]);
  });

  it('leaves an interface with two implementations unresolved', () => {
    const targets = h.edgesFrom('Service.load').map((e) => e[0]);
    expect(targets).not.toContain('MailNotifier.send');
    expect(targets).not.toContain('SmsNotifier.send');
    expect(targets).not.toContain('Notifier.send');
  });

  it('creates a name-only edge when exactly one function of that name is in scope', () => {
    expect(h.edgesFrom('Service.load')).toContainEqual(['lonely', 'src/app/lonely.ts', 'name_only', 1]);
  });

  it('types a receiver from a method return type', () => {
    expect(h.edgesFrom('Service.chained')).toEqual([
      ['Repo.find', 'src/app/repo.ts', 'typed_receiver', 1],
      ['Service.repoOf', 'src/app/service.ts', 'exact', 1],
    ]);
  });

  it('stores calls into external packages as external with the package name, not as edges', () => {
    expect(h.externals().filter((x) => x[0] === 'Service.load')).toEqual([
      ['Service.load', 'axios', 1],
      ['Service.load', 'lodash', 1],
    ]);
  });

  it('merges repeated calls into one edge with a call count', () => {
    expect(h.edgesFrom('tool')).toEqual([['local', 'src/other/tool.ts', 'exact', 2]]);
  });

  it('reports call stats on the stage result', () => {
    expect(h.results[0].stats.calls).toMatchObject({ resolved: expect.any(Number), unresolved: expect.any(Number) });
    expect(h.results[0].stats.calls.recomputedFiles).toBe(h.results[0].stats.calls.files);
    expect(h.results[0].stats.calls.reusedFiles).toBe(0);
  });

  it('recomputes only files whose blobs or imports changed on the next commit (NFR-037)', async () => {
    const before = h.edges(h.heads[0]);
    // A comment-only change in the app module: src/other is untouched.
    const r2 = await h.commit({ 'src/app/lonely.ts': lines('// changed', 'export function lonely(): number { return 1; }') });
    expect(r2.stats.calls.reusedFiles).toBe(1); // src/other/tool.ts
    expect(r2.stats.calls.recomputedFiles).toBe(r2.stats.calls.files - 1);
    expect(h.edges()).toEqual(before);
    // Nothing changed at all: every file is reused.
    const r3 = await h.commit({ 'README.md': 'readme\n' });
    expect(r3.stats.calls.recomputedFiles).toBe(0);
    expect(h.edges()).toEqual(before);
    expect(h.count('Service.load')).toEqual(h.count('Service.load', h.heads[0]));
    // A second `lonely` makes the name ambiguous: the importer-free name-only edge goes.
    await h.commit({ 'src/app/lonely2.ts': lines('export function lonely(): number { return 2; }') });
    expect(h.edgesFrom('Service.load').map((e) => e[0])).not.toContain('lonely');
  });
});

// ---------------------------------------------------------------------------
// JavaScript: no declared types, so a field call can only be name-only.
// ---------------------------------------------------------------------------

const JS_FILES = {
  'src/app/repo.js': lines('export class Repo {', '  find(id) { return id; }', '}'),
  'src/app/helper.js': lines('export function helper(x) { return x; }'),
  'src/app/a.js': lines('export function process(x) { return x; }'),
  'src/app/b.js': lines('export function process(x) { return x; }'),
  'src/app/service.js': lines(
    "import { helper } from './helper.js';",
    "import { Repo } from './repo.js';",
    "const fs = require('fs');",
    '',
    'export class Service {',
    '  constructor() {',
    '    this.repo = new Repo();',
    '  }',
    '',
    '  load(id) {',
    '    const item = this.repo.find(id);',
    '    this.check(item);',
    '    helper(item);',
    '    process(item);',
    '    fs.readFileSync(id);',
    '    return item;',
    '  }',
    '',
    '  check(x) {}',
    '}',
    '',
    'export function factorial(n) {',
    '  return n <= 1 ? 1 : n * factorial(n - 1);',
    '}',
  ),
};

describe('call resolution · javascript', () => {
  const h = harness(JS_FILES, ['javascript']);
  beforeAll(h.setup);
  afterAll(h.teardown);

  commonCases(h, {
    load: 'Service.load',
    find: 'Repo.find',
    findKind: 'name_only',
    repoPath: 'src/app/repo.js',
    helper: 'helper',
    helperPath: 'src/app/helper.js',
    factorial: 'factorial',
    factorialPath: 'src/app/service.js',
    check: 'Service.check',
    ambiguous: ['process'],
    // find, check, helper, process, readFileSync
    loadCounts: { call_count: 5, resolved_count: 3, external_count: 1, unresolved_count: 1 },
  });

  it('resolves `new` of an imported class through the import', () => {
    expect(h.edgesFrom('Service.constructor')).toEqual([['Repo', 'src/app/repo.js', 'import', 1]]);
  });

  it('stores require() packages as external', () => {
    expect(h.externals()).toEqual([['Service.load', 'fs', 1]]);
  });
});

// ---------------------------------------------------------------------------
// Python
// ---------------------------------------------------------------------------

const PY_FILES = {
  'app/__init__.py': '',
  'app/repo.py': lines('class Repo:', '    def find(self, id):', '        return id'),
  'app/helper.py': lines('def helper(x):', '    return x'),
  'app/a.py': lines('def process(x):', '    return x'),
  'app/b.py': lines('def process(x):', '    return x'),
  'app/lonely.py': lines('def lonely():', '    return 1'),
  'app/service.py': lines(
    'from .helper import helper',
    'from .repo import Repo',
    'import requests as rq',
    '',
    '',
    'class Service:',
    '    repo: Repo',
    '',
    '    def __init__(self):',
    '        self.repo = Repo()',
    '',
    '    def load(self, id):',
    '        item = self.repo.find(id)',
    '        self.check(item)',
    '        helper(item)',
    '        process(item)',
    '        lonely()',
    '        rq.get(id)',
    '        return item',
    '',
    '    def check(self, x):',
    '        pass',
    '',
    '',
    'def factorial(n):',
    '    return 1 if n <= 1 else n * factorial(n - 1)',
  ),
};

describe('call resolution · python', () => {
  const h = harness(PY_FILES, ['python']);
  beforeAll(h.setup);
  afterAll(h.teardown);

  commonCases(h, {
    load: 'Service.load',
    find: 'Repo.find',
    repoPath: 'app/repo.py',
    helper: 'helper',
    helperPath: 'app/helper.py',
    factorial: 'factorial',
    factorialPath: 'app/service.py',
    check: 'Service.check',
    ambiguous: ['process'],
    // find, check, helper, process, lonely, get
    loadCounts: { call_count: 6, resolved_count: 4, external_count: 1, unresolved_count: 1 },
  });

  it('resolves instantiating an imported class through the import', () => {
    expect(h.edgesFrom('Service.__init__')).toEqual([['Repo', 'app/repo.py', 'import', 1]]);
  });

  it('stores an aliased external module under its package name', () => {
    expect(h.externals()).toEqual([['Service.load', 'requests', 1]]);
  });

  it('creates a name-only edge for the only function of that name in scope', () => {
    expect(h.edgesFrom('Service.load')).toContainEqual(['lonely', 'app/lonely.py', 'name_only', 1]);
  });
});

// ---------------------------------------------------------------------------
// Java
// ---------------------------------------------------------------------------

const JAVA_FILES = {
  'src/main/java/app/Repo.java': lines('package app;', 'public class Repo {', '  public String find(String id) { return id; }', '}'),
  'src/main/java/app/A.java': lines('package app;', 'public class A {', '  public void process(String x) {}', '}'),
  'src/main/java/app/B.java': lines('package app;', 'public class B {', '  public void process(String x) {}', '}'),
  'src/main/java/app/Store.java': lines('package app;', 'public interface Store {', '  void save(String x);', '}'),
  'src/main/java/app/SqlStore.java': lines('package app;', 'public class SqlStore implements Store {', '  public void save(String x) {}', '}'),
  'src/main/java/app/Notifier.java': lines('package app;', 'public interface Notifier {', '  void send(String x);', '}'),
  'src/main/java/app/MailNotifier.java': lines('package app;', 'public class MailNotifier implements Notifier {', '  public void send(String x) {}', '}'),
  'src/main/java/app/SmsNotifier.java': lines('package app;', 'public class SmsNotifier implements Notifier {', '  public void send(String x) {}', '}'),
  'src/main/java/app/util/Helper.java': lines('package app.util;', 'public class Helper {', '  public static String help(String x) { return x; }', '}'),
  'src/main/java/app/Service.java': lines(
    'package app;',
    '',
    'import static app.util.Helper.help;',
    'import java.util.Objects;',
    '',
    'public class Service {',
    '  private Repo repo;',
    '  private Store store;',
    '  private Notifier notifier;',
    '',
    '  public String load(String id, Object worker) {',
    '    String item = repo.find(id);',
    '    this.store.save(item);',
    '    notifier.send(item);',
    '    check(item);',
    '    help(item);',
    '    worker.process(item);',
    '    Objects.hash(item);',
    '    return item;',
    '  }',
    '',
    '  void check(String x) {}',
    '',
    '  int factorial(int n) {',
    '    return n <= 1 ? 1 : n * factorial(n - 1);',
    '  }',
    '}',
  ),
};

describe('call resolution · java', () => {
  const h = harness(JAVA_FILES, ['java']);
  beforeAll(h.setup);
  afterAll(h.teardown);

  commonCases(h, {
    load: 'Service.load',
    find: 'Repo.find',
    repoPath: 'src/main/java/app/Repo.java',
    helper: 'Helper.help',
    helperPath: 'src/main/java/app/util/Helper.java',
    factorial: 'Service.factorial',
    factorialPath: 'src/main/java/app/Service.java',
    check: 'Service.check',
    ambiguous: ['A.process', 'B.process'],
    // find, save, send, check, help, process, hash
    loadCounts: { call_count: 7, resolved_count: 4, external_count: 1, unresolved_count: 2 },
  });

  it('resolves an interface-typed field to its single implementation, not one with two', () => {
    const out = h.edgesFrom('Service.load');
    expect(out).toContainEqual(['SqlStore.save', 'src/main/java/app/SqlStore.java', 'typed_receiver', 1]);
    expect(out.map((e) => e[0])).not.toContain('MailNotifier.send');
  });

  it('stores a static call on an external class under its package', () => {
    expect(h.externals()).toEqual([['Service.load', 'java.util', 1]]);
  });
});

// ---------------------------------------------------------------------------
// C#
// ---------------------------------------------------------------------------

const CS_FILES = {
  'src/App/Repo.cs': lines('namespace App {', '  public class Repo {', '    public string Find(string id) { return id; }', '  }', '}'),
  'src/App/A.cs': lines('namespace App {', '  public class A {', '    public void Process(string x) {}', '  }', '}'),
  'src/App/B.cs': lines('namespace App {', '  public class B {', '    public void Process(string x) {}', '  }', '}'),
  'src/App/Stores.cs': lines(
    'namespace App {',
    '  public interface IStore { void Save(string x); }',
    '  public class SqlStore : IStore {',
    '    public void Save(string x) {}',
    '  }',
    '  public interface INotifier { void Send(string x); }',
    '  public class MailNotifier : INotifier {',
    '    public void Send(string x) {}',
    '  }',
    '  public class SmsNotifier : INotifier {',
    '    public void Send(string x) {}',
    '  }',
    '}',
  ),
  'src/App/Util/Helper.cs': lines('namespace App.Util {', '  public static class Helper {', '    public static string Help(string x) { return x; }', '  }', '}'),
  'src/App/Service.cs': lines(
    'using App.Util;',
    '',
    'namespace App {',
    '  public class Service {',
    '    private Repo _repo;',
    '    private IStore _store;',
    '    private INotifier _notifier;',
    '',
    '    public string Load(string id, object worker) {',
    '      var item = _repo.Find(id);',
    '      _store.Save(item);',
    '      this._notifier.Send(item);',
    '      Check(item);',
    '      Helper.Help(item);',
    '      worker.Process(item);',
    '      return item;',
    '    }',
    '',
    '    void Check(string x) {}',
    '',
    '    public int Factorial(int n) => n <= 1 ? 1 : n * Factorial(n - 1);',
    '  }',
    '}',
  ),
};

describe('call resolution · c#', () => {
  const h = harness(CS_FILES, ['c_sharp']);
  beforeAll(h.setup);
  afterAll(h.teardown);

  commonCases(h, {
    load: 'App.Service.Load',
    find: 'App.Repo.Find',
    repoPath: 'src/App/Repo.cs',
    helper: 'App.Util.Helper.Help',
    helperPath: 'src/App/Util/Helper.cs',
    factorial: 'App.Service.Factorial',
    factorialPath: 'src/App/Service.cs',
    check: 'App.Service.Check',
    ambiguous: ['App.A.Process', 'App.B.Process'],
    // Find, Save, Send, Check, Help, Process
    loadCounts: { call_count: 6, resolved_count: 4, external_count: 0, unresolved_count: 2 },
  });

  it('resolves an interface-typed field to its single implementation', () => {
    expect(h.edgesFrom('App.Service.Load')).toContainEqual(['App.SqlStore.Save', 'src/App/Stores.cs', 'typed_receiver', 1]);
  });
});

// ---------------------------------------------------------------------------
// Go
// ---------------------------------------------------------------------------

const GO_FILES = {
  'go.mod': lines('module example.com/m', '', 'go 1.22'),
  'app/repo.go': lines('package app', '', 'type Repo struct{}', '', 'func (r *Repo) Find(id string) string { return id }'),
  'app/a.go': lines('package app', '', 'type A struct{}', '', 'func (a A) Process(x string) {}'),
  'app/b.go': lines('package app', '', 'type B struct{}', '', 'func (b B) Process(x string) {}'),
  'app/store.go': lines(
    'package app',
    '',
    'type Store interface {',
    '\tSave(x string)',
    '}',
    '',
    'type SqlStore struct{}',
    '',
    'func (s *SqlStore) Save(x string) {}',
    '',
    'type Notifier interface {',
    '\tSend(x string)',
    '}',
    '',
    'type MailNotifier struct{}',
    '',
    'func (m MailNotifier) Send(x string) {}',
    '',
    'type SmsNotifier struct{}',
    '',
    'func (m SmsNotifier) Send(x string) {}',
  ),
  'app/util/help.go': lines('package util', '', 'func Help(x string) string { return x }'),
  'app/service.go': lines(
    'package app',
    '',
    'import (',
    '\t"fmt"',
    '',
    '\t"example.com/m/app/util"',
    ')',
    '',
    'type Service struct {',
    '\trepo     *Repo',
    '\tstore    Store',
    '\tnotifier Notifier',
    '}',
    '',
    'func (s *Service) Load(id string, w Worker) string {',
    '\titem := s.repo.Find(id)',
    '\ts.store.Save(item)',
    '\ts.notifier.Send(item)',
    '\ts.check(item)',
    '\tutil.Help(item)',
    '\tw.Process(item)',
    '\tfmt.Println(item)',
    '\treturn item',
    '}',
    '',
    'func (s *Service) check(x string) {}',
    '',
    'func factorial(n int) int {',
    '\tif n <= 1 {',
    '\t\treturn 1',
    '\t}',
    '\treturn n * factorial(n-1)',
    '}',
  ),
};

describe('call resolution · go', () => {
  const h = harness(GO_FILES, ['go']);
  beforeAll(h.setup);
  afterAll(h.teardown);

  commonCases(h, {
    load: 'Service.Load',
    find: 'Repo.Find',
    repoPath: 'app/repo.go',
    helper: 'Help',
    helperPath: 'app/util/help.go',
    factorial: 'factorial',
    factorialPath: 'app/service.go',
    check: 'Service.check',
    ambiguous: ['A.Process', 'B.Process'],
    // Find, Save, Send, check, Help, Process, Println
    loadCounts: { call_count: 7, resolved_count: 4, external_count: 1, unresolved_count: 2 },
  });

  it('resolves an interface-typed field to its single (structural) implementation', () => {
    const out = h.edgesFrom('Service.Load');
    expect(out).toContainEqual(['SqlStore.Save', 'app/store.go', 'typed_receiver', 1]);
    expect(out.map((e) => e[0])).not.toContain('MailNotifier.Send');
  });

  it('stores standard-library calls as external under the import path', () => {
    expect(h.externals()).toEqual([['Service.Load', 'fmt', 1]]);
  });
});

// ---------------------------------------------------------------------------
// Rust
// ---------------------------------------------------------------------------

const RS_FILES = {
  'Cargo.toml': lines('[package]', 'name = "app"', 'version = "0.1.0"'),
  'src/lib.rs': lines('mod a;', 'mod b;', 'mod helper;', 'mod repo;', 'mod service;', 'mod store;'),
  'src/repo.rs': lines('pub struct Repo {}', '', 'impl Repo {', '    pub fn find(&self, id: &str) -> String { id.to_string() }', '}'),
  'src/helper.rs': lines('pub fn helper(x: &str) -> String { x.to_string() }'),
  'src/a.rs': lines('pub struct A {}', '', 'impl A {', '    pub fn process(&self, x: &str) {}', '}'),
  'src/b.rs': lines('pub struct B {}', '', 'impl B {', '    pub fn process(&self, x: &str) {}', '}'),
  'src/store.rs': lines(
    'pub trait Store {',
    '    fn save(&self, x: &str);',
    '}',
    '',
    'pub struct SqlStore {}',
    '',
    'impl Store for SqlStore {',
    '    fn save(&self, x: &str) {}',
    '}',
    '',
    'pub trait Notifier {',
    '    fn send(&self, x: &str);',
    '}',
    '',
    'pub struct MailNotifier {}',
    '',
    'impl Notifier for MailNotifier {',
    '    fn send(&self, x: &str) {}',
    '}',
    '',
    'pub struct SmsNotifier {}',
    '',
    'impl Notifier for SmsNotifier {',
    '    fn send(&self, x: &str) {}',
    '}',
  ),
  'src/service.rs': lines(
    'use crate::helper::helper;',
    'use crate::repo::Repo;',
    'use crate::store::{Notifier, Store};',
    'use serde_json::to_string;',
    '',
    'pub struct Service {',
    '    repo: Repo,',
    '    store: Box<dyn Store>,',
    '    notifier: Box<dyn Notifier>,',
    '}',
    '',
    'impl Service {',
    '    pub fn load(&self, id: &str, w: &Worker) -> String {',
    '        let item = self.repo.find(id);',
    '        self.store.save(&item);',
    '        self.notifier.send(&item);',
    '        self.check(&item);',
    '        helper(&item);',
    '        w.process(&item);',
    '        to_string(&item);',
    '        item',
    '    }',
    '',
    '    fn check(&self, x: &str) {}',
    '}',
    '',
    'pub fn factorial(n: u64) -> u64 {',
    '    if n <= 1 { 1 } else { n * factorial(n - 1) }',
    '}',
  ),
};

describe('call resolution · rust', () => {
  const h = harness(RS_FILES, ['rust']);
  beforeAll(h.setup);
  afterAll(h.teardown);

  commonCases(h, {
    load: 'Service.load',
    find: 'Repo.find',
    repoPath: 'src/repo.rs',
    helper: 'helper',
    helperPath: 'src/helper.rs',
    factorial: 'factorial',
    factorialPath: 'src/service.rs',
    check: 'Service.check',
    ambiguous: ['A.process', 'B.process'],
    // find, save, send, check, helper, process, to_string
    loadCounts: { call_count: 7, resolved_count: 4, external_count: 1, unresolved_count: 2 },
  });

  it('resolves a trait-object field to its single implementation', () => {
    const out = h.edgesFrom('Service.load');
    expect(out).toContainEqual(['SqlStore.save', 'src/store.rs', 'typed_receiver', 1]);
    expect(out.map((e) => e[0])).not.toContain('MailNotifier.send');
  });

  it('stores a call into a crate as external under the crate name', () => {
    expect(h.externals()).toEqual([['Service.load', 'serde_json', 1]]);
  });
});
