// Rails initializers at parse time (RAILS-007, epic 31 FR-186): the top
// level of config/initializers/*.rb is a `main` entry point with rule
// rails_initializer and a synthetic `__main__` caller owning its calls.
// Transform keeps the row only inside a detected Rails app root
// (tests/unit/worker/transform/railsFramework.test.js).
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { FAMILY_RULES, RUBY_MAIN_SYMBOL } from '../../../../src/worker/parse/entryPoints/index.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

const parse = (text, paths) => {
  const r = parseSource({ language: 'ruby', text, paths, grammars, quality: false });
  expect(r.status, r.error ?? '').toBe('parsed');
  return r;
};
const entries = (r) => r.entryPoints.map(({ kind, rule, label, handlerText, line }) => ({ kind, rule, label, handlerText, line }));

const INIT = "Rails.application.config.time_zone = 'UTC'\nMoney.configure do |c|\n  c.default_currency = :usd\nend\nSetup.run\n";

describe('rails_initializer', () => {
  it('is registered as a Ruby family rule', () => {
    expect(FAMILY_RULES.ruby?.length ?? 0).toBeGreaterThan(0);
  });

  it('makes the top level of config/initializers/*.rb a main entry point with a synthetic __main__ caller', () => {
    for (const p of ['config/initializers/money.rb', 'apps/shop/config/initializers/money.rb']) {
      const r = parse(INIT, [p]);
      expect(entries(r)).toEqual([{ kind: 'main', rule: 'rails_initializer', label: 'initializer money.rb', handlerText: RUBY_MAIN_SYMBOL, line: 1 }]);
      const sym = r.symbols[r.entryPoints[0].handlerSymbolIndex];
      expect(sym).toMatchObject({ kind: 'function', name: '__main__', parentIndex: null, startLine: 1 });
      expect(sym.calls.map((c) => c.calleeName ?? c.name)).toEqual(expect.arrayContaining(['configure', 'run']));
    }
  });

  it('ignores other config files, nested initializer folders and non-Ruby names', () => {
    for (const p of ['config/application.rb', 'config/initializers/nested/x.rb', 'config/initializers/README', 'lib/money.rb']) {
      expect(entries(parse(INIT, [p])), p).toEqual([]);
    }
  });
});
