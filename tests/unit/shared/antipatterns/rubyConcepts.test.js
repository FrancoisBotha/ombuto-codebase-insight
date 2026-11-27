// XLAP-004: the Ruby concept adapter (epic 41 §3.2). The fixture
// tests/fixtures/antipatterns/concepts/sample.rb holds every concept plus the
// Ruby quirks the adapter owns: block iterators are Loops, rescue is a
// Handler (a raise inside it keeps its cause), the last expression is the
// return value, and bare identifiers that are not locals are method calls.
//
// Rails resolution: a Call on a constant is `resolved` only when the caller's
// `resolveModel` says the constant is an ActiveRecord model. The test builds
// that resolver from epic 31's real Zeitwerk constant resolution. Ruby
// metaprogramming (send, define_method, method_missing, class_eval) is the
// uncertainty boundary: nothing inside it, or dispatched by it, is resolved.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureGrammarsLoaded } from '../../../../src/worker/parse/grammarLoader.js';
import { concepts, CONCEPT_KINDS, conceptLanguages } from '../../../../src/shared/antipatterns/concepts/index.js';
import { ruby } from '../../../../src/shared/antipatterns/concepts/ruby.js';
import { createRailsConstantContext, resolveConstantRef } from '../../../../src/worker/transform/imports/rubyConstants.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const SOURCE = fs.readFileSync(path.join(root, 'tests/fixtures/antipatterns/concepts/sample.rb'), 'utf8');

// A tiny Rails app the fixture is analysed in (as app/models/admin/store.rb).
const REPO = {
  'config/application.rb': 'module Shop\n  class Application < Rails::Application\n  end\nend\n',
  'app/models/application_record.rb': 'class ApplicationRecord < ActiveRecord::Base\n  primary_abstract_class\nend\n',
  'app/models/user.rb': 'class User < ApplicationRecord\nend\n',
  'app/models/admin/audit.rb': 'module Admin\n  class Audit < ApplicationRecord\n  end\nend\n',
  'app/models/admin/store.rb': SOURCE,
  'app/models/money.rb': 'class Money\nend\n', // a PORO under app/models is not a model
  'app/mailers/mailer.rb': 'class Mailer < ApplicationMailer\nend\n',
};
const FROM = 'app/models/admin/store.rb';

/** resolveModel built on epic 31: Zeitwerk resolves the constant, the file says whether it is ActiveRecord. */
function railsModelResolver() {
  const readText = (p) => REPO[p] ?? null;
  const ctx = createRailsConstantContext({ paths: Object.keys(REPO), readText });
  return (specifier, nesting) => {
    const r = resolveConstantRef({ specifier, importedNames: nesting }, FROM, ctx);
    if (!r.inRepo) return null;
    const file = r.targets[0];
    return /<\s*(ApplicationRecord|ActiveRecord::Base)\b/.test(readText(file) ?? '') ? file : null;
  };
}

let grammars;
let tree;
let options;
beforeAll(async () => {
  grammars = await ensureGrammarsLoaded();
  tree = grammars.parse('ruby', SOURCE);
  options = { resolveModel: railsModelResolver() };
});
afterAll(() => tree.delete());

const get = (kind) => concepts(tree, 'ruby', kind, options);
const one = (records, pred, what) => {
  const hits = records.filter(pred);
  if (hits.length !== 1) throw new Error(`expected one ${what}, found ${hits.length}`);
  return hits[0];
};

describe('Ruby adapter registration', () => {
  it('ruby has a concept adapter and returns arrays for all seven concepts', () => {
    expect(conceptLanguages()).toContain('ruby');
    for (const kind of CONCEPT_KINDS) {
      const records = get(kind);
      expect(Array.isArray(records)).toBe(true);
      expect(records.length).toBeGreaterThan(0);
    }
  });

  it('records are plain frozen data with no literals or comments', () => {
    for (const kind of CONCEPT_KINDS) {
      const records = get(kind);
      expect(Object.isFrozen(records)).toBe(true);
      const json = JSON.stringify(records);
      expect(JSON.parse(json)).toEqual(records);
      expect(json).not.toContain('s3cr3t');
      for (const r of records) {
        expect(Object.isFrozen(r)).toBe(true);
        expect(r).toMatchObject({ kind, language: 'ruby' });
        expect(r.startLine).toBeGreaterThan(0);
        expect(r.endLine).toBeGreaterThanOrEqual(r.startLine);
        expect(Array.isArray(r.unresolved)).toBe(true);
      }
    }
  });

  it('builds only the requested kind, once per tree and options', () => {
    const t = grammars.parse('ruby', SOURCE);
    const spies = CONCEPT_KINDS.map((k) => [k, vi.spyOn(ruby, k)]);
    try {
      const first = concepts(t, 'ruby', 'Call', options);
      expect(concepts(t, 'ruby', 'Call', options)).toBe(first);
      for (const [k, spy] of spies) expect(spy).toHaveBeenCalledTimes(k === 'Call' ? 1 : 0);
      const plain = concepts(t, 'ruby', 'Call');
      expect(plain).not.toBe(first); // different options, separate records
    } finally {
      for (const [, spy] of spies) spy.mockRestore();
      t.delete();
    }
  });
});

describe('Function', () => {
  it('records an instance method with lexical class, qualified name and every parameter kind', () => {
    const f = one(get('Function'), (r) => r.qualifiedName === 'Admin::Store#load', 'Admin::Store#load');
    expect(f).toMatchObject({ name: 'load', isAsync: false, isGenerator: false, accessor: null, enclosingClass: 'Admin::Store', enclosingFunction: null, dynamic: null, unresolved: [] });
    expect(f.params).toEqual([
      { name: 'id', rest: false, optional: false, hasDefault: false },
      { name: 'rest', rest: true, optional: false, hasDefault: false },
      { name: 'limit', rest: false, optional: true, hasDefault: true },
      { name: 'opts', rest: true, optional: false, hasDefault: false },
      { name: 'blk', rest: false, optional: true, hasDefault: false },
    ]);
    expect(f.body.startLine).toBe(f.startLine + 1);
  });

  it('marks `def x=` as a setter and `def self.x` as a class method', () => {
    expect(one(get('Function'), (r) => r.name === 'size=', 'setter')).toMatchObject({ accessor: 'set', qualifiedName: 'Admin::Store#size=' });
    expect(one(get('Function'), (r) => r.name === 'build', 'build')).toMatchObject({ qualifiedName: 'Admin::Store.build', enclosingClass: 'Admin::Store' });
    expect(one(get('Function'), (r) => r.name === 'sync', 'sync')).toMatchObject({ qualifiedName: 'sync', enclosingClass: null });
  });

  it('names a lambda after its variable; an anonymous lambda is unresolved', () => {
    expect(one(get('Function'), (r) => r.name === 'handler', 'handler')).toMatchObject({ qualifiedName: 'handler', params: [{ name: 'x', rest: false, optional: false, hasDefault: false }] });
    const anon = one(get('Function'), (r) => r.qualifiedName === '<anonymous>', 'anonymous lambda');
    expect(anon.name).toBeNull();
    expect(anon.unresolved).toContain('name');
  });

  it('uncertainty: method_missing is dynamic, and a def inside class_eval has no known class', () => {
    expect(one(get('Function'), (r) => r.name === 'method_missing', 'method_missing')).toMatchObject({ dynamic: 'method_missing', enclosingClass: 'Proxy' });
    const extra = one(get('Function'), (r) => r.name === 'extra', 'extra');
    expect(extra).toMatchObject({ dynamic: 'class_eval', enclosingClass: null });
    expect(extra.unresolved).toEqual(expect.arrayContaining(['enclosingClass', 'qualifiedName']));
  });
});

describe('Handler (rescue)', () => {
  const handlers = () => get('Handler');

  it('records a bare rescue as a catch-all with no binding', () => {
    const h = one(handlers(), (r) => r.tryCalls.includes('parse'), 'bare rescue');
    expect(h).toMatchObject({ caughtTypes: [], bareCatchAll: true, binding: null, optionalBinding: true, statements: [], hasComment: true, bindingUsed: false, tryStatementCount: 1, inCleanup: false, modifier: false, raises: [], enclosingFunction: 'sync', unresolved: [] });
  });

  it('records typed rescues with binding use, and a raise inside rescue keeps its cause', () => {
    const typed = one(handlers(), (r) => r.binding === 'err', 'err');
    expect(typed).toMatchObject({ caughtTypes: ['StandardError', 'IOError'], bareCatchAll: false, optionalBinding: false, bindingUsed: true, statements: ['other', 'raise'], tryCalls: ['save'] });
    expect(typed.raises).toEqual([expect.objectContaining({ reraise: false, keepsCause: true })]);

    const bare = one(handlers(), (r) => r.binding === 'e', 'e');
    expect(bare).toMatchObject({ caughtTypes: ['ActiveRecord::RecordNotFound'], bindingUsed: false, statements: ['raise'], tryCalls: ['find'] });
    expect(bare.raises).toEqual([expect.objectContaining({ reraise: true, keepsCause: true })]);
  });

  it('marks a rescue inside ensure as cleanup, and records retry and nil', () => {
    expect(one(handlers(), (r) => r.binding === 'ignored', 'ensure rescue')).toMatchObject({ inCleanup: true, statements: ['pass'], tryCalls: ['cleanup'], bareCatchAll: true });
  });

  it('records a rescue modifier with its default value', () => {
    expect(one(handlers(), (r) => r.modifier, 'modifier')).toMatchObject({ bareCatchAll: true, optionalBinding: true, statements: ['return-default'], tryCalls: ['Integer'], tryStatementCount: 1 });
  });

  it('ambiguous: a splatted exception list is unresolved', () => {
    const h = one(handlers(), (r) => r.unresolved.includes('caughtTypes'), 'splat');
    expect(h).toMatchObject({ caughtTypes: [], bareCatchAll: false, statements: ['retry'] });
  });
});

describe('Call', () => {
  const calls = () => get('Call');

  it('resolves a call on a constant epic 31 maps to an ActiveRecord model', () => {
    const c = one(calls(), (r) => r.callee === 'User.find' && r.enclosingFunction === 'Admin::Store#load', 'User.find');
    expect(c).toMatchObject({
      calleeName: 'find', receiver: ['User'], position: 'assigned', discarded: false, awaited: false, isNew: false,
      resolution: 'resolved', module: 'app/models/user.rb', importedName: 'User.find', dynamic: null, unresolved: [],
      receiverConstant: { specifier: 'User', nesting: ['Admin::Store', 'Admin'] },
    });
    expect(c.args).toEqual([{ kind: 'identifier', name: 'id' }]);
    expect(one(calls(), (r) => r.callee === 'User.touch_all' && r.enclosingFunction === 'Admin::Store#load', 'touch_all')).toMatchObject({ position: 'statement', discarded: true, resolution: 'resolved', args: [] });
  });

  it('uses the lexical nesting: Audit inside module Admin is Admin::Audit', () => {
    expect(one(calls(), (r) => r.callee === 'Audit.create', 'Audit.create')).toMatchObject({ resolution: 'resolved', module: 'app/models/admin/audit.rb' });
  });

  it('constants that are not models stay at name resolution', () => {
    for (const callee of ['Mailer.notify', 'JSON.parse']) {
      expect(one(calls(), (r) => r.callee === callee, callee)).toMatchObject({ resolution: 'name', module: null, importedName: null });
    }
  });

  it('resolves a chain whose head is a model, and the last expression is returned', () => {
    const first = one(calls(), (r) => r.callee === 'User.where().first', 'first');
    expect(first).toMatchObject({ position: 'returned', discarded: false, resolution: 'resolved', importedName: 'User.where().first', receiver: ['User', 'where()'] });
    expect(one(calls(), (r) => r.callee === 'User.where', 'where')).toMatchObject({ position: 'receiver', args: [{ kind: 'object' }] });
    expect(one(calls(), (r) => r.callee === 'items.map', 'map')).toMatchObject({ position: 'returned', enclosingFunction: 'Admin::Store.build' });
  });

  it('records receiverless calls, bare-identifier calls and argument kinds without literal text', () => {
    expect(one(calls(), (r) => r.callee === 'save', 'save')).toMatchObject({ receiver: [], resolution: 'name', position: 'statement' });
    expect(one(calls(), (r) => r.callee === 'cleanup', 'cleanup')).toMatchObject({ receiver: [], position: 'statement' });
    const save = one(calls(), (r) => r.callee === 'Helpers.save' && r.args.length === 2, 'Helpers.save');
    expect(save.args).toEqual([{ kind: 'identifier', name: 'entry' }, { kind: 'literal' }]);
    // a local variable is not a call
    expect(calls().some((r) => r.callee === 'row' || r.callee === 'total')).toBe(false);
  });

  it('without a model resolver, constant calls are name-only but keep the constant for later resolution', () => {
    const t = grammars.parse('ruby', SOURCE);
    try {
      const c = one(concepts(t, 'ruby', 'Call'), (r) => r.callee === 'User.find' && r.enclosingFunction === 'Admin::Store#load', 'User.find');
      expect(c).toMatchObject({ resolution: 'name', module: null, receiverConstant: { specifier: 'User', nesting: ['Admin::Store', 'Admin'] } });
    } finally {
      t.delete();
    }
  });

  it('a call inside a lambda on a model is resolved (control for the boundaries below)', () => {
    expect(one(calls(), (r) => r.callee === 'User.find' && r.enclosingFunction === 'handler', 'lambda')).toMatchObject({ resolution: 'resolved', dynamic: null });
  });

  describe('uncertainty boundary: metaprogramming yields no resolved records', () => {
    it('send and public_send dispatch an unknown method', () => {
      for (const callee of ['User.send', 'User.public_send']) {
        const c = one(calls(), (r) => r.callee === callee, callee);
        expect(c).toMatchObject({ resolution: 'unresolved', module: null, dynamic: 'send' });
        expect(c.unresolved).toContain('callee');
      }
    });

    it('calls inside method_missing are not resolved', () => {
      const c = one(calls(), (r) => r.callee === 'User.find' && r.enclosingFunction === 'Proxy#method_missing', 'in method_missing');
      expect(c).toMatchObject({ dynamic: 'method_missing', module: null });
      expect(c.resolution).not.toBe('resolved');
      expect(c.unresolved).toContain('resolution');
    });

    it('calls inside define_method and class_eval blocks are not resolved, nor is class_eval itself', () => {
      const inDefine = one(calls(), (r) => r.callee === 'User.find' && r.dynamic === 'define_method', 'in define_method');
      expect(inDefine.resolution).not.toBe('resolved');
      const inEval = one(calls(), (r) => r.callee === 'User.find' && r.dynamic === 'class_eval', 'in class_eval');
      expect(inEval.resolution).not.toBe('resolved');
      expect(one(calls(), (r) => r.callee === 'User.class_eval', 'class_eval')).toMatchObject({ dynamic: 'class_eval', module: null });
      expect(one(calls(), (r) => r.callee === 'define_method', 'define_method')).toMatchObject({ dynamic: 'define_method' });
    });

    it('no dynamic record anywhere is resolved', () => {
      const dynamic = calls().filter((r) => r.dynamic !== null);
      expect(dynamic.length).toBeGreaterThanOrEqual(6);
      for (const r of dynamic) expect(r.resolution).not.toBe('resolved');
    });
  });
});

describe('Loop', () => {
  const loops = () => get('Loop');

  it('records for, while and until loops', () => {
    expect(one(loops(), (r) => r.loopKind === 'for', 'for')).toMatchObject({ iterable: 'items', variable: 'item', enclosingFunction: 'sync', unresolved: [] });
    expect(one(loops(), (r) => r.loopKind === 'while', 'while')).toMatchObject({ condition: 'items.length>0', iterable: null, variable: null });
    expect(one(loops(), (r) => r.loopKind === 'until', 'until')).toMatchObject({ condition: 'items.empty?' });
  });

  it('each, map, times and each_with_index blocks are Loops', () => {
    const each = one(loops(), (r) => r.loopKind === 'each' && r.variable === 'entry', 'each');
    expect(each).toMatchObject({ iterable: 'items', enclosingFunction: 'sync', unresolved: [] });
    expect(each.body).not.toBeNull();
    expect(one(loops(), (r) => r.loopKind === 'map', 'map')).toMatchObject({ iterable: 'items', variable: 'it', enclosingFunction: 'Admin::Store.build' });
    expect(one(loops(), (r) => r.loopKind === 'times', 'times')).toMatchObject({ iterable: '3', variable: 'n' });
    expect(one(loops(), (r) => r.loopKind === 'each_with_index', 'each_with_index')).toMatchObject({ iterable: 'items', variable: 'entry' });
  });

  it('ambiguous: a symbol-to-proc block has no body, a destructured block parameter no variable', () => {
    const ref = one(loops(), (r) => r.loopKind === 'each' && r.body === null, 'each(&:save)');
    expect(ref.unresolved).toEqual(expect.arrayContaining(['body', 'variable']));
    const destructured = one(loops(), (r) => r.loopKind === 'each' && r.body !== null && r.variable === null, 'destructured');
    expect(destructured.unresolved).toContain('variable');
  });

  it('a call that merely takes a block is not a loop', () => {
    expect(loops().some((r) => r.loopKind === 'define_method' || r.loopKind === 'class_eval')).toBe(false);
  });
});

describe('Branch', () => {
  const branches = () => get('Branch');

  it('records an if / elsif chain with normalised pure conditions', () => {
    const b = one(branches(), (r) => r.branchKind === 'if' && r.chain.length === 3, 'chain');
    expect(b.chain.map((c) => c.condition)).toEqual(['items.length==0', 'items.length==1', 'items.length==0']);
    expect(b.chain.every((c) => c.pure)).toBe(true);
    expect(b).toMatchObject({ condition: 'items.length==0', else: null, hasDefault: false, negated: false, unresolved: [] });
    expect(b.then).not.toBeNull();
  });

  it('records case / when as a switch chain, one entry per pattern', () => {
    const s = one(branches(), (r) => r.branchKind === 'switch', 'case');
    expect(s).toMatchObject({ condition: 'name', hasDefault: true });
    expect(s.chain.map((c) => c.condition)).toEqual(['"a"', '"b"', '"c"']);
  });

  it('records unless modifiers as negated if branches', () => {
    expect(one(branches(), (r) => r.negated, 'unless')).toMatchObject({ branchKind: 'if', modifier: true, condition: 'name.nil?', unresolved: [] });
  });

  it('ambiguous: a bare identifier that is not a local is a method call, so the condition is impure', () => {
    const b = one(branches(), (r) => r.condition === 'next_one==next_one', 'impure');
    expect(b.chain[0].pure).toBe(false);
    expect(b.unresolved).toContain('condition');
  });
});

describe('Assign and Compare', () => {
  it('records plain, compound and setter assignments', () => {
    const assigns = get('Assign');
    expect(one(assigns, (r) => r.left === 'total' && r.right === 'total', 'self')).toMatchObject({ operator: '=', declaration: null, inSetter: false, unresolved: [] });
    expect(one(assigns, (r) => r.operator === '+=', 'compound')).toMatchObject({ left: 'total', right: 'items.length' });
    expect(one(assigns, (r) => r.left === '@size', 'setter')).toMatchObject({ right: 'value', inSetter: true, enclosingFunction: 'Admin::Store#size=' });
  });

  it('ambiguous: multiple assignment has no single left side; a rescuing right side is impure', () => {
    const assigns = get('Assign');
    const multi = one(assigns, (r) => r.left === null, 'multiple assignment');
    expect(multi.unresolved).toContain('left');
    expect(one(assigns, (r) => r.left === 'value', 'value')).toMatchObject({ unresolved: ['right'] });
  });

  it('records comparisons with normalised operands', () => {
    const compares = get('Compare');
    expect(compares.filter((r) => r.left === 'items.length' && r.operator === '==' && r.right === '0').length).toBe(2);
    expect(one(compares, (r) => r.operator === '>', 'gt')).toMatchObject({ left: 'items.length', right: '0', unresolved: [] });
  });

  it('ambiguous: operands that are method calls are unresolved', () => {
    expect(one(get('Compare'), (r) => r.left === 'next_one', 'impure')).toMatchObject({ unresolved: ['left', 'right'] });
  });
});
