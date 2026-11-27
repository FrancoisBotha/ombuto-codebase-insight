// XLAP-003: the Python concept adapter (epic 41 §3.2). The fixture
// tests/fixtures/antipatterns/concepts/sample.py holds every construct the
// adapter has a quirk for: comprehensions as Loops, `async def`, comments
// beside an except block, value-error-only handlers, optional imports and
// with-blocks. Each concept has an ambiguous case that must yield no record,
// an `unresolved` marker or a `name`-only resolution (precision charter §3.1).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { concepts, CONCEPT_KINDS, conceptLanguages } from '../../../../src/shared/antipatterns/concepts/index.js';
import { python } from '../../../../src/shared/antipatterns/concepts/python.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const FIXTURE = path.join(root, 'tests/fixtures/antipatterns/concepts/sample.py');

let grammars;
let tree;
beforeAll(async () => {
  grammars = await ensureGrammarsLoaded();
  tree = grammars.parse('python', fs.readFileSync(FIXTURE, 'utf8'));
});
afterAll(() => tree?.delete());

const get = (kind) => concepts(tree, 'python', kind);
const one = (records, pred, what) => {
  const hits = records.filter(pred);
  if (hits.length !== 1) throw new Error(`expected one ${what}, found ${hits.length}`);
  return hits[0];
};

describe('python adapter registration', () => {
  it('python has a concept adapter', () => {
    expect(conceptLanguages()).toContain('python');
  });

  it('builds only the requested kind, once per tree', () => {
    const t = grammars.parse('python', fs.readFileSync(FIXTURE, 'utf8'));
    const spies = CONCEPT_KINDS.map((k) => [k, vi.spyOn(python, k)]);
    try {
      const first = concepts(t, 'python', 'Handler');
      expect(concepts(t, 'python', 'Handler')).toBe(first);
      for (const [k, spy] of spies) expect(spy).toHaveBeenCalledTimes(k === 'Handler' ? 1 : 0);
    } finally {
      for (const [, spy] of spies) spy.mockRestore();
      t.delete();
    }
  });

  it('records for all seven concepts are plain frozen data with no literals or comments', () => {
    for (const kind of CONCEPT_KINDS) {
      const records = get(kind);
      expect(records.length).toBeGreaterThan(0);
      expect(Object.isFrozen(records)).toBe(true);
      const json = JSON.stringify(records);
      expect(JSON.parse(json)).toEqual(records);
      expect(json).not.toContain('s3cr3t');
      for (const r of records) {
        expect(Object.isFrozen(r)).toBe(true);
        expect(r).toMatchObject({ kind, language: 'python' });
        expect(r.startLine).toBeGreaterThan(0);
        expect(r.endLine).toBeGreaterThanOrEqual(r.startLine);
        expect(Array.isArray(r.unresolved)).toBe(true);
      }
    }
  });
});

describe('Function', () => {
  it('async def sets isAsync and records params, body and class', () => {
    const f = one(get('Function'), (r) => r.qualifiedName === 'Store.load', 'Store.load');
    expect(f).toMatchObject({ name: 'load', isAsync: true, isGenerator: false, enclosingClass: 'Store', accessor: null, enclosingFunction: null, unresolved: [] });
    expect(f.params).toEqual([
      { name: 'self', rest: false, optional: false, hasDefault: false },
      { name: 'id', rest: false, optional: false, hasDefault: false },
      { name: 'rest', rest: true, optional: false, hasDefault: false },
      { name: 'opts', rest: true, optional: false, hasDefault: false },
    ]);
    expect(f.body.startLine).toBeGreaterThan(f.startLine);
    expect(f.body.endLine).toBe(f.endLine);
    const sync = one(get('Function'), (r) => r.name === 'sync', 'sync');
    expect(sync).toMatchObject({ isAsync: true, qualifiedName: 'sync', enclosingClass: null });
    expect(sync.params.at(-1)).toEqual({ name: 'limit', rest: false, optional: false, hasDefault: true });
    expect(one(get('Function'), (r) => r.qualifiedName === 'Store.__init__', '__init__').isAsync).toBe(false);
  });

  it('marks @property getters and setters and generators', () => {
    const size = get('Function').filter((r) => r.qualifiedName === 'Store.size');
    expect(size.map((r) => r.accessor).sort()).toEqual(['get', 'set']);
    expect(one(size, (r) => r.accessor === 'set', 'setter').decorators).toEqual(['size.setter']);
    expect(one(get('Function'), (r) => r.name === 'gen', 'gen')).toMatchObject({ isGenerator: true, isAsync: false });
  });

  it('names a lambda after its variable', () => {
    const run = one(get('Function'), (r) => r.name === 'run', 'run');
    expect(run).toMatchObject({ qualifiedName: 'run', isAsync: false, unresolved: [] });
    expect(run.params.map((p) => p.name)).toEqual(['opts']);
  });

  it('ambiguous: an anonymous lambda has no name and is marked unresolved', () => {
    const anon = one(get('Function'), (r) => r.name === null, 'anonymous');
    expect(anon.qualifiedName).toBe('<anonymous>');
    expect(anon.unresolved).toContain('name');
  });
});

describe('Handler', () => {
  const handlers = () => get('Handler');
  const typed = (...types) => one(handlers(), (r) => JSON.stringify(r.caughtTypes) === JSON.stringify(types) && r.enclosingFunction === 'sync', types.join('|'));

  it('records caught types, binding and the protected calls', () => {
    const h = typed('Exception');
    expect(h).toMatchObject({ binding: 'err', bindingUsed: true, bareCatchAll: false, optionalBinding: false, hasComment: false, statements: ['other'], tryCalls: ['save'], tryStatementCount: 1, valueErrorOnly: false, inCleanup: false });
  });

  it('records a bare except as a catch-all', () => {
    const h = one(handlers(), (r) => r.bareCatchAll, 'bare except');
    expect(h).toMatchObject({ caughtTypes: [], binding: null, statements: ['pass'], tryCalls: ['flush'] });
  });

  it('comments beside an except block belong to the handler', () => {
    // The comment sits between the two except clauses, outside both blocks.
    expect(typed('ValueError', 'json.JSONDecodeError').hasComment).toBe(true);
    expect(typed('KeyError').hasComment).toBe(true);
    // A comment between `except ImportError:` and its block.
    const numpy = one(handlers(), (r) => r.enclosingFunction === null && r.tryStatementCount === 2, 'numpy');
    expect(numpy.hasComment).toBe(true);
  });

  it('records value-error-only handlers', () => {
    expect(typed('ValueError', 'json.JSONDecodeError')).toMatchObject({ valueErrorOnly: true, statements: ['pass'], tryCalls: ['loads'] });
    expect(typed('KeyError').valueErrorOnly).toBe(true);
    expect(typed('OSError').valueErrorOnly).toBe(false);
    expect(one(handlers(), (r) => r.bareCatchAll, 'bare').valueErrorOnly).toBe(false);
  });

  it('records optional-import try bodies', () => {
    const top = handlers().filter((r) => r.enclosingFunction === null);
    expect(top.length).toBe(2);
    const ujson = one(top, (r) => r.statements.length === 1 && r.tryStatementCount === 1, 'ujson');
    expect(ujson).toMatchObject({ caughtTypes: ['ImportError'], tryImportsOnly: true, optionalImport: true });
    const numpy = one(top, (r) => r.tryStatementCount === 2, 'numpy');
    expect(numpy).toMatchObject({ tryImportsOnly: false, optionalImport: true });
    expect(typed('Exception').optionalImport).toBe(false);
  });

  it('records with-blocks in and around the protected code', () => {
    expect(typed('OSError')).toMatchObject({ binding: '_ignored', bindingUsed: false, tryWith: ['open(name)'], withContexts: [], tryCalls: ['open', 'write'] });
    expect(one(handlers(), (r) => r.bareCatchAll, 'bare')).toMatchObject({ tryWith: [], withContexts: ['helpers.lock()'] });
  });

  it('a handler in __exit__ is cleanup', () => {
    const h = one(handlers(), (r) => r.enclosingFunction === 'Store.__exit__', '__exit__');
    expect(h).toMatchObject({ inCleanup: true, caughtTypes: ['Exception'], tryCalls: ['close'] });
  });
});

describe('Call', () => {
  const calls = () => get('Call');

  it('resolves calls through from-imports and records statement position', () => {
    const touch = one(calls(), (r) => r.callee === 'touch', 'touch');
    expect(touch).toMatchObject({ calleeName: 'touch', receiver: [], position: 'statement', discarded: true, awaited: false, resolution: 'resolved', module: '.db', importedName: 'touch', enclosingFunction: 'Store.load', unresolved: [] });
    expect(touch.args).toEqual([{ kind: 'identifier', name: 'id' }]);
    const find = one(calls(), (r) => r.callee === 'db_session.find', 'find');
    expect(find).toMatchObject({ awaited: true, position: 'assigned', discarded: false, resolution: 'resolved', module: '.db', importedName: 'session.find' });
  });

  it('resolves module imports, relative imports and dotted imports', () => {
    expect(one(calls(), (r) => r.callee === 'json.loads' && r.enclosingFunction === 'sync', 'json.loads')).toMatchObject({ resolution: 'resolved', module: 'json', importedName: '*.loads' });
    expect(one(calls(), (r) => r.callee === 'helpers.read', 'read')).toMatchObject({ resolution: 'resolved', module: '.', importedName: 'helpers.read', awaited: true, position: 'statement', discarded: true });
    expect(one(calls(), (r) => r.callee === 'os.path.exists', 'exists')).toMatchObject({ resolution: 'resolved', module: 'os', importedName: '*.path.exists', receiver: ['os', 'path'] });
  });

  it('keeps argument kinds and keyword names, not literal text', () => {
    const save = one(calls(), (r) => r.callee === 'helpers.save' && r.args.length === 2 && r.args[0].name === 'chunk', 'save literal');
    expect(save.args).toEqual([{ kind: 'identifier', name: 'chunk' }, { kind: 'literal' }]);
    const kw = one(calls(), (r) => r.callee === 'helpers.save' && r.args.some((a) => a.keyword), 'save keyword');
    expect(kw.args).toEqual([{ kind: 'identifier', name: 'name' }, { kind: 'literal', keyword: 'retries' }]);
    const sched = one(calls(), (r) => r.callee === 'helpers.schedule', 'schedule');
    expect(sched).toMatchObject({ enclosingFunction: null, position: 'statement' });
    expect(sched.args.map((a) => a.kind)).toEqual(['function', 'literal']);
  });

  it('classifies returned, walrus-assigned and with-item calls', () => {
    expect(one(calls(), (r) => r.callee === 'sync', 'sync in run')).toMatchObject({ enclosingFunction: 'run', position: 'returned', discarded: false });
    expect(one(calls(), (r) => r.callee === 'shadow', 'shadow')).toMatchObject({ enclosingFunction: '<anonymous>', position: 'returned' });
    expect(one(calls(), (r) => r.callee === 'helpers.find', 'walrus')).toMatchObject({ position: 'assigned', discarded: false });
    expect(one(calls(), (r) => r.callee === 'open', 'open')).toMatchObject({ position: 'context', discarded: false, resolution: 'name' });
    expect(one(calls(), (r) => r.callee === 'helpers.lock', 'lock')).toMatchObject({ position: 'context', discarded: false });
    expect(one(calls(), (r) => r.callee === 'fh.write', 'write')).toMatchObject({ withContexts: ['open(name)'], position: 'statement' });
  });

  it('ambiguous: receivers the adapter cannot type stay name-resolved', () => {
    // self attribute, a parameter, an import bound twice, a parameter shadowing an import.
    expect(one(calls(), (r) => r.callee === 'self.repo.save', 'self.repo.save')).toMatchObject({ receiver: ['self', 'repo'], calleeName: 'save', resolution: 'name', module: null, importedName: null });
    expect(one(calls(), (r) => r.callee === 'handlers.items', 'handlers.items')).toMatchObject({ receiver: ['handlers'], resolution: 'name', position: 'used' });
    expect(one(calls(), (r) => r.callee === 'fastjson.loads', 'fastjson')).toMatchObject({ resolution: 'name', module: null });
    expect(one(calls(), (r) => r.callee === 'json.loads' && r.enclosingFunction === 'shadow', 'shadowed')).toMatchObject({ resolution: 'name', module: null });
    for (const c of calls().filter((r) => r.resolution === 'name')) expect(c.callee).not.toBeNull();
  });

  it('ambiguous: a computed callee has no name and is unresolved', () => {
    const c = one(calls(), (r) => r.callee === null && r.enclosingFunction === 'sync', 'computed');
    expect(c).toMatchObject({ calleeName: null, resolution: 'unresolved', position: 'statement' });
    expect(c.unresolved).toContain('callee');
  });
});

describe('Loop', () => {
  const loops = () => get('Loop');

  it('for and while are Loops; async for awaits each item', () => {
    expect(one(loops(), (r) => r.loopKind === 'for' && r.iterable === 'items', 'for')).toMatchObject({ variable: 'item', awaitEach: false, comprehension: null, enclosingFunction: 'sync', unresolved: [] });
    expect(one(loops(), (r) => r.iterable === 'helpers.stream(name)', 'async for')).toMatchObject({ loopKind: 'for', variable: 'chunk', awaitEach: true });
    expect(one(loops(), (r) => r.loopKind === 'while', 'while')).toMatchObject({ condition: 'len(items)>0', iterable: null, variable: null });
  });

  it('comprehensions are Loops', () => {
    const list = one(loops(), (r) => r.comprehension === 'list', 'list comp');
    expect(list).toMatchObject({ loopKind: 'comprehension', iterable: 'items', variable: 'it', enclosingFunction: 'sync', unresolved: [] });
    expect(list.body).not.toBeNull();
    expect(one(loops(), (r) => r.comprehension === 'generator', 'genexp')).toMatchObject({ iterable: 'range(limit)', variable: 'n' });
    expect(one(loops(), (r) => r.comprehension === 'dict', 'dict comp')).toMatchObject({ iterable: 'handlers.items()' });
  });

  it('ambiguous: a tuple target leaves the variable unresolved', () => {
    const forPair = one(loops(), (r) => r.loopKind === 'for' && r.iterable === 'pairs', 'for pair');
    expect(forPair.variable).toBeNull();
    expect(forPair.unresolved).toContain('variable');
    expect(one(loops(), (r) => r.comprehension === 'dict', 'dict').unresolved).toContain('variable');
  });
});

describe('Branch', () => {
  const branches = () => get('Branch');

  it('records an if / elif / else chain as one branch', () => {
    const b = one(branches(), (r) => r.branchKind === 'if' && r.chain.length === 3, 'chain');
    expect(b.chain.map((c) => c.condition)).toEqual(['limit==0', 'limit==1', 'limit==0']);
    expect(b.chain.every((c) => c.pure)).toBe(true);
    expect(b).toMatchObject({ condition: 'limit==0', hasDefault: true, unresolved: [] });
    expect(b.then).not.toBeNull();
    expect(b.else).not.toBeNull();
  });

  it('records a match statement as a case chain', () => {
    const m = one(branches(), (r) => r.branchKind === 'match', 'match');
    expect(m).toMatchObject({ condition: 'name', hasDefault: true });
    expect(m.chain.map((c) => c.condition)).toEqual(['"a"', '"b"|"c"']);
  });

  it('ambiguous: a condition that calls something is impure and unresolved', () => {
    const b = one(branches(), (r) => r.condition === 'next(items)==next(items)', 'impure');
    expect(b.chain[0].pure).toBe(false);
    expect(b.unresolved).toContain('condition');
  });
});

describe('Assign', () => {
  const assigns = () => get('Assign');

  it('records plain, compound, annotated and walrus assignments', () => {
    expect(one(assigns(), (r) => r.left === 'total' && r.right === 'total', 'self assign')).toMatchObject({ operator: '=', declaration: null, inSetter: false, unresolved: [] });
    expect(one(assigns(), (r) => r.operator === '+=', 'compound')).toMatchObject({ left: 'total', right: 'len(items)' });
    expect(one(assigns(), (r) => r.left === 'count', 'annotated')).toMatchObject({ declaration: 'annotated', right: '0' });
    expect(one(assigns(), (r) => r.operator === ':=', 'walrus')).toMatchObject({ left: 'found', right: 'helpers.find(name)' });
  });

  it('marks an assignment inside a @x.setter', () => {
    expect(one(assigns(), (r) => r.left === 'self._size', 'setter assign')).toMatchObject({ right: 'value', inSetter: true, enclosingFunction: 'Store.size' });
    expect(one(assigns(), (r) => r.left === 'self.repo', 'init assign').inSetter).toBe(false);
  });

  it('ambiguous: a tuple target is unresolved', () => {
    const a = one(assigns(), (r) => r.left === null, 'tuple');
    expect(a.unresolved).toContain('left');
    expect(a.right).toBe('b,a');
  });
});

describe('Compare', () => {
  const compares = () => get('Compare');

  it('records comparisons with normalised operands, one per chained pair', () => {
    expect(compares().filter((r) => r.left === 'limit' && r.operator === '==' && r.right === '0').length).toBe(2);
    expect(one(compares(), (r) => r.operator === '<', 'lt')).toMatchObject({ left: '0', right: 'limit', unresolved: [] });
    expect(one(compares(), (r) => r.operator === '<=', 'le')).toMatchObject({ left: 'limit', right: '100' });
    expect(one(compares(), (r) => r.operator === 'is not', 'is not')).toMatchObject({ left: 'name', right: 'None' });
    expect(compares().some((r) => r.operator === 'in')).toBe(false);
  });

  it('ambiguous: operands that call something are unresolved', () => {
    expect(one(compares(), (r) => r.left === 'next(items)', 'impure').unresolved).toEqual(['left', 'right']);
  });
});
