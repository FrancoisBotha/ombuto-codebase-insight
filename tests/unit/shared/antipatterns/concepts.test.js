// XLAP-002: the language-neutral concept interface (epic 41 §3.2) and the
// JS-family adapter. The fixtures in tests/fixtures/antipatterns/concepts/
// hold the same constructs in JavaScript, TypeScript and TSX, so every
// assertion here runs on all three. Each concept has an ambiguous case that
// must yield no record or an `unresolved` marker (precision charter §3.1).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { concepts, CONCEPT_KINDS, conceptLanguages } from '../../../../src/shared/antipatterns/concepts/index.js';
import { jsFamily } from '../../../../src/shared/antipatterns/concepts/jsFamily.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const DIR = path.join(root, 'tests/fixtures/antipatterns/concepts');

const FIXTURES = [
  ['javascript', 'sample.js'],
  ['typescript', 'sample.ts'],
  ['tsx', 'sample.tsx'],
];

let grammars;
const trees = {};
beforeAll(async () => {
  grammars = await ensureGrammarsLoaded();
  for (const [language, file] of FIXTURES) {
    trees[language] = grammars.parse(language, fs.readFileSync(path.join(DIR, file), 'utf8'));
  }
});
afterAll(() => {
  for (const t of Object.values(trees)) t.delete();
});

const one = (records, pred, what) => {
  const hits = records.filter(pred);
  if (hits.length !== 1) throw new Error(`expected one ${what}, found ${hits.length}`);
  return hits[0];
};

describe('concepts() interface', () => {
  it('lists the seven concept kinds of epic §3.2', () => {
    expect([...CONCEPT_KINDS].sort()).toEqual(['Assign', 'Branch', 'Call', 'Compare', 'Function', 'Handler', 'Loop']);
  });

  it('covers javascript, typescript and tsx', () => {
    expect(conceptLanguages()).toEqual(expect.arrayContaining(['javascript', 'typescript', 'tsx']));
  });

  it('returns null for a language with no adapter', () => {
    const tree = trees.javascript;
    for (const kind of CONCEPT_KINDS) expect(concepts(tree, 'cobol', kind)).toBeNull();
    expect(concepts(tree, 'java', 'Call')).toBeNull();
  });

  it('rejects an unknown concept kind', () => {
    expect(() => concepts(trees.javascript, 'javascript', 'Lambda')).toThrow(/unknown concept/i);
  });
});

describe('records are lazy and hold no source text', () => {
  it('builds only the requested kind, once per tree', () => {
    const tree = grammars.parse('javascript', fs.readFileSync(path.join(DIR, 'sample.js'), 'utf8'));
    const spies = CONCEPT_KINDS.map((k) => [k, vi.spyOn(jsFamily, k)]);
    try {
      const first = concepts(tree, 'javascript', 'Loop');
      const again = concepts(tree, 'javascript', 'Loop');
      expect(again).toBe(first);
      for (const [k, spy] of spies) expect(spy).toHaveBeenCalledTimes(k === 'Loop' ? 1 : 0);
    } finally {
      for (const [, spy] of spies) spy.mockRestore();
      tree.delete();
    }
  });

  for (const [language] of FIXTURES) {
    it(`${language}: records are plain frozen data with no literals or comments`, () => {
      for (const kind of CONCEPT_KINDS) {
        const records = concepts(trees[language], language, kind);
        expect(records.length).toBeGreaterThan(0);
        expect(Object.isFrozen(records)).toBe(true);
        const json = JSON.stringify(records);
        expect(JSON.parse(json)).toEqual(records); // no tree-sitter nodes or functions
        expect(json).not.toContain('s3cr3t');
        for (const r of records) {
          expect(Object.isFrozen(r)).toBe(true);
          expect(r.kind).toBe(kind);
          expect(r.language).toBe(language);
          expect(r.startLine).toBeGreaterThan(0);
          expect(r.endLine).toBeGreaterThanOrEqual(r.startLine);
          expect(Array.isArray(r.unresolved)).toBe(true);
        }
      }
    });
  }
});

describe.each(FIXTURES)('%s adapter', (language) => {
  const get = (kind) => concepts(trees[language], language, kind);

  describe('Function', () => {
    it('records a class method with qualified name, async, params, body and class', () => {
      const f = one(get('Function'), (r) => r.qualifiedName === 'Store.load', 'Store.load');
      expect(f).toMatchObject({ name: 'load', isAsync: true, enclosingClass: 'Store', accessor: null, unresolved: [] });
      expect(f.params).toEqual([
        { name: 'id', rest: false, optional: false, hasDefault: false },
        { name: 'rest', rest: true, optional: false, hasDefault: false },
      ]);
      expect(f.body.startLine).toBeGreaterThanOrEqual(f.startLine);
      expect(f.body.endLine).toBe(f.endLine);
    });

    it('marks setters and names arrow functions after their variable', () => {
      const setter = one(get('Function'), (r) => r.qualifiedName === 'Store.size', 'setter');
      expect(setter).toMatchObject({ accessor: 'set', isAsync: false });
      const sync = one(get('Function'), (r) => r.name === 'sync', 'sync');
      expect(sync).toMatchObject({ isAsync: true, enclosingClass: null, qualifiedName: 'sync' });
      expect(sync.params.map((p) => p.name)).toEqual(['items', 'handlers', 'name']);
      const run = one(get('Function'), (r) => r.name === 'run', 'run');
      expect(run).toMatchObject({ isAsync: false, qualifiedName: 'run' });
    });

    it('ambiguous: an anonymous callback has no name and is marked unresolved', () => {
      const anon = get('Function').filter((r) => r.name === null);
      expect(anon.length).toBeGreaterThan(0);
      for (const r of anon) expect(r.unresolved).toContain('name');
      const timer = anon.find((r) => r.qualifiedName === '<anonymous>');
      expect(timer).toBeDefined();
      const nested = anon.find((r) => r.qualifiedName === 'sync.<anonymous>');
      expect(nested).toBeDefined();
    });
  });

  describe('Handler (spike port)', () => {
    const handlers = () => get('Handler');

    it('records an ES2019 optional catch binding', () => {
      const h = one(handlers(), (r) => r.optionalBinding, 'optional binding');
      expect(h).toMatchObject({ binding: null, bareCatchAll: true, caughtTypes: [], hasComment: true, statements: [], tryCalls: ['parse'], inCleanup: false, enclosingFunction: 'sync', unresolved: [] });
    });

    it('records a named binding, whether it is used and the protected calls', () => {
      const h = one(handlers(), (r) => r.binding === 'err', 'err handler');
      expect(h).toMatchObject({ optionalBinding: false, bindingUsed: true, hasComment: false, statements: ['other'], tryCalls: ['save'], tryStatementCount: 1, tryImportsOnly: false });
    });

    it('ambiguous: a destructured binding is marked unresolved, not optional', () => {
      const h = one(handlers(), (r) => r.unresolved.includes('binding'), 'destructured');
      expect(h).toMatchObject({ binding: null, optionalBinding: false, bindingUsed: false });
    });
  });

  describe('Call', () => {
    const calls = () => get('Call');

    it('records a discarded statement-position call resolved through an import', () => {
      const c = one(calls(), (r) => r.callee === 'db.touch' && r.enclosingFunction === 'Store.load', 'db.touch');
      expect(c).toMatchObject({
        calleeName: 'touch', receiver: ['db'], position: 'statement', discarded: true, awaited: false,
        resolution: 'resolved', module: './db.js', importedName: '*.touch', isNew: false, unresolved: [],
      });
      expect(c.args).toEqual([{ kind: 'identifier', name: 'id' }]);
    });

    it('marks awaited calls, and an awaited assigned call is not discarded', () => {
      const find = one(calls(), (r) => r.callee === 'db.find', 'db.find');
      expect(find).toMatchObject({ awaited: true, position: 'assigned', discarded: false });
      const read = one(calls(), (r) => r.callee === 'readFile' && r.enclosingFunction === 'sync', 'readFile');
      expect(read).toMatchObject({ awaited: true, position: 'statement', discarded: true, resolution: 'resolved', module: 'node:fs/promises', importedName: 'readFile' });
    });

    it('resolves require() bindings and keeps argument kinds, not literal text', () => {
      const save = calls().filter((r) => r.callee === 'helpers.save');
      expect(save.length).toBe(3);
      for (const c of save) expect(c).toMatchObject({ resolution: 'resolved', module: './helpers' });
      const withLiteral = one(save, (r) => r.args.length === 2, 'save with literal');
      expect(withLiteral.args).toEqual([{ kind: 'identifier', name: 'entry' }, { kind: 'literal' }]);
      expect(withLiteral.enclosingFunction).toBe('sync.<anonymous>');
    });

    it('classifies returned, argument and void-free top-level calls', () => {
      const runBody = one(calls(), (r) => r.callee === 'sync' && r.enclosingFunction === 'run', 'sync in run');
      expect(runBody).toMatchObject({ position: 'returned', discarded: false });
      const timer = one(calls(), (r) => r.callee === 'setTimeout', 'setTimeout');
      expect(timer).toMatchObject({ enclosingFunction: null, position: 'statement', resolution: 'name' });
      expect(timer.args.map((a) => a.kind)).toEqual(['function', 'literal']);
    });

    it('a parameter that shadows an import is not resolved', () => {
      const c = one(calls(), (r) => r.callee === 'readFile' && r.enclosingFunction === 'shadow', 'shadowed');
      expect(c).toMatchObject({ resolution: 'name', module: null });
    });

    it('ambiguous: a computed callee has no name and is unresolved', () => {
      const c = one(calls(), (r) => r.callee === null && r.position === 'statement' && r.enclosingFunction === 'sync', 'computed');
      expect(c).toMatchObject({ calleeName: null, resolution: 'unresolved' });
      expect(c.unresolved).toContain('callee');
    });
  });

  describe('Loop', () => {
    const loops = () => get('Loop');

    it('records for-of and while loops with iterable and variable', () => {
      const forOf = one(loops(), (r) => r.kind === 'Loop' && r.loopKind === 'for-of', 'for-of');
      expect(forOf).toMatchObject({ iterable: 'items', variable: 'item', awaitEach: false, enclosingFunction: 'sync', unresolved: [] });
      const whileLoop = one(loops(), (r) => r.loopKind === 'while', 'while');
      expect(whileLoop).toMatchObject({ iterable: null, variable: null, condition: 'items.length>0' });
    });

    it('treats forEach and map callbacks as loops', () => {
      const forEach = one(loops(), (r) => r.loopKind === 'forEach' && r.body !== null, 'forEach');
      expect(forEach).toMatchObject({ iterable: 'items', variable: 'entry', unresolved: [] });
      const maps = loops().filter((r) => r.loopKind === 'map');
      expect(maps.map((m) => m.iterable)).toEqual(expect.arrayContaining(['items', '[1,2]']));
      expect(one(maps, (r) => r.iterable === 'items', 'map').variable).toBe('it');
    });

    it('ambiguous: a forEach over a function reference has an unresolved body', () => {
      const l = one(loops(), (r) => r.loopKind === 'forEach' && r.body === null, 'forEach ref');
      expect(l).toMatchObject({ iterable: 'items', variable: null });
      expect(l.unresolved).toEqual(expect.arrayContaining(['body', 'variable']));
    });
  });

  describe('Branch', () => {
    const branches = () => get('Branch');

    it('records an if / else-if chain as one branch with normalised conditions', () => {
      const b = one(branches(), (r) => r.branchKind === 'if' && r.chain.length === 3, 'chain');
      expect(b.chain.map((c) => c.condition)).toEqual(['items.length===0', 'items.length===1', 'items.length===0']);
      expect(b.chain.every((c) => c.pure)).toBe(true);
      expect(b.condition).toBe('items.length===0');
      expect(b.then).not.toBeNull();
      expect(b.else).toBeNull();
      expect(b.unresolved).toEqual([]);
    });

    it('records a switch as a case chain', () => {
      const s = one(branches(), (r) => r.branchKind === 'switch', 'switch');
      expect(s).toMatchObject({ condition: 'name', hasDefault: true });
      expect(s.chain.map((c) => c.condition)).toEqual(['"a"', '"b"']);
    });

    it('ambiguous: a condition that calls something is impure and unresolved', () => {
      const b = one(branches(), (r) => r.condition === 'next()===next()', 'impure');
      expect(b.chain[0].pure).toBe(false);
      expect(b.unresolved).toContain('condition');
    });
  });

  describe('Assign', () => {
    const assigns = () => get('Assign');

    it('records plain, compound and declaring assignments with normalised sides', () => {
      const self = one(assigns(), (r) => r.left === 'total' && r.right === 'total', 'self assign');
      expect(self).toMatchObject({ operator: '=', declaration: null, inSetter: false, unresolved: [] });
      expect(one(assigns(), (r) => r.operator === '+=', 'compound')).toMatchObject({ left: 'total', right: 'items.length' });
      expect(one(assigns(), (r) => r.declaration === 'let' && r.left === 'total', 'let')).toMatchObject({ right: '0' });
    });

    it('marks an assignment inside a setter', () => {
      const a = one(assigns(), (r) => r.left === 'this.size', 'setter assign');
      expect(a).toMatchObject({ right: 'value', inSetter: true, enclosingFunction: 'Store.size' });
    });

    it('ambiguous: a destructuring target is unresolved', () => {
      const a = one(assigns(), (r) => r.left === null, 'destructuring');
      expect(a.unresolved).toContain('left');
      expect(a.right).toBe('[name,total]');
    });
  });

  describe('Compare', () => {
    const compares = () => get('Compare');

    it('records comparisons with normalised operands', () => {
      const eq = compares().filter((r) => r.left === 'items.length' && r.operator === '===' && r.right === '0');
      expect(eq.length).toBe(2); // whitespace differences normalise away
      expect(one(compares(), (r) => r.operator === '>', 'gt')).toMatchObject({ left: 'items.length', right: '0', unresolved: [] });
    });

    it('ambiguous: operands that call something are unresolved', () => {
      const c = one(compares(), (r) => r.left === 'next()', 'impure compare');
      expect(c.unresolved).toEqual(['left', 'right']);
    });
  });
});

describe('tsx specifics', () => {
  it('a .map callback inside JSX is a Loop and JSX handlers are Functions', () => {
    const loops = concepts(trees.tsx, 'tsx', 'Loop');
    const l = one(loops, (r) => r.iterable === 'rows', 'rows.map');
    expect(l).toMatchObject({ loopKind: 'map', variable: 'row', enclosingFunction: 'RowList' });
    const touch = one(concepts(trees.tsx, 'tsx', 'Call'), (r) => r.callee === 'db.touch' && r.enclosingFunction === 'RowList.<anonymous>', 'onClick');
    expect(touch).toMatchObject({ position: 'returned', discarded: false });
  });
});
