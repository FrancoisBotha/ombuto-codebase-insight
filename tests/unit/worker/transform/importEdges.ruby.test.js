// Ruby import resolution (RUBY-003, FR-180). In-memory fixture repos
// (path → content) run through the language-neutral core with the
// registered resolvers:
//   require_relative  against the importing file's folder, implicit .rb;
//   require / load    against lib/ and the repo root, then every gemspec's
//                     require_paths (default lib, relative to the gemspec);
//   anything else     an external gem: no edge, not counted.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveImportEdges } from '../../../../src/worker/transform/importEdges.js';
import { IMPORT_RESOLVERS } from '../../../../src/worker/transform/imports/index.js';
import { rubyResolver, gemspecRequirePaths } from '../../../../src/worker/transform/imports/ruby.js';
import { classifyEntryPoint, detectDeadCode } from '../../../../src/worker/transform/deadCode.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PLAIN_GEM = path.resolve(HERE, '../../../fixtures/ruby/plain_gem');

/** `files` maps path → content; `imports` lists [fromPath, specifier, kind]. */
function resolve(files, imports) {
  return resolveImportEdges({
    paths: Object.keys(files),
    imports: imports.map(([p, specifier, kind]) => ({
      path: p,
      language: p.endsWith('.rb') || /(^|\/)(Gemfile|Rakefile)$/.test(p) ? 'ruby' : null,
      specifier,
      kind,
      importedNames: null,
    })),
    readText: (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
  });
}

const edgesOf = (result) => result.edges.map((e) => [e.fromPath, e.toPath, e.importCount]);

describe('Ruby resolver registry', () => {
  it('registers rubyResolver for ruby', () => {
    expect(IMPORT_RESOLVERS.ruby).toBe(rubyResolver);
    expect(typeof rubyResolver.createContext).toBe('function');
    expect(typeof rubyResolver.resolve).toBe('function');
  });
});

describe('require_relative', () => {
  const files = {
    'lib/a.rb': '',
    'lib/a/b.rb': '',
    'lib/a/c.rb': '',
    'lib/shared.rb': '',
    'lib/data.rb.erb': '',
    'tools/x.rb': '',
  };
  const result = resolve(files, [
    ['lib/a.rb', 'a/b', 'require_relative'], // implicit .rb
    ['lib/a/b.rb', './c', 'require_relative'], // ./ prefix
    ['lib/a/b.rb', 'c.rb', 'require_relative'], // explicit .rb: same file, count 2
    ['lib/a/c.rb', '../shared', 'require_relative'], // climbs a folder
    ['lib/a/c.rb', '../../tools/x', 'require_relative'],
    ['lib/a/c.rb', 'missing', 'require_relative'], // in repo, no file: unresolved
    ['lib/a.rb', '../../../outside', 'require_relative'], // above the root: unresolved
    ['lib/a/c.rb', 'a/b', 'require_relative'], // lib/a/a/b.rb: unresolved, no lib/ fallback to lib/a/b.rb
  ]);

  it('resolves against the importing file folder with an implicit .rb', () => {
    expect(edgesOf(result)).toEqual([
      ['lib/a.rb', 'lib/a/b.rb', 1],
      ['lib/a/b.rb', 'lib/a/c.rb', 2],
      ['lib/a/c.rb', 'lib/shared.rb', 1],
      ['lib/a/c.rb', 'tools/x.rb', 1],
    ]);
  });

  it('always counts as in-repo, so a miss is unresolved', () => {
    expect(result.stats).toEqual({ resolved: 5, unresolved: 3 });
  });
});

describe('require and load', () => {
  const files = {
    'acme.gemspec': 'Gem::Specification.new do |s|\n  s.require_paths = ["lib", "ext/acme"]\nend\n',
    'gems/tool/tool.gemspec': 'Gem::Specification.new { |s| s.name = "tool" }\n', // default require_paths: lib
    'gems/tool/lib/tool.rb': '',
    'lib/acme.rb': '',
    'lib/acme/core.rb': '',
    'ext/acme/native.rb': '',
    'config/boot.rb': '',
    'tasks/setup.rake': '',
    'bin/run.rb': '',
  };
  const result = resolve(files, [
    ['bin/run.rb', 'acme', 'require'], // lib/
    ['bin/run.rb', 'acme/core', 'require'], // lib/, nested
    ['bin/run.rb', 'acme/core.rb', 'require'], // explicit .rb: count 2
    ['bin/run.rb', 'config/boot', 'require'], // repo root
    ['bin/run.rb', 'native', 'require'], // gemspec require_paths
    ['bin/run.rb', 'tool', 'require'], // nested gem's default lib
    ['bin/run.rb', 'tasks/setup.rake', 'load'], // load: the name as written, against the root
    ['bin/run.rb', 'acme/core.rb', 'load'], // load against lib/
    ['lib/acme/core.rb', 'json', 'require'], // gem: external
    ['lib/acme/core.rb', 'rspec/core/rake_task', 'require'], // gem: external
    ['lib/acme/core.rb', 'acme/missing', 'require'], // in-repo namespace, no file: unresolved
    ['lib/acme/core.rb', 'tasks/setup', 'load'], // load adds no extension; root folders do not make it in-repo: external
    ['lib/acme/core.rb', '/etc/ruby/site.rb', 'load'], // absolute: external
  ]);

  it('resolves against lib/ and the repo root, then gemspec require_paths', () => {
    expect(edgesOf(result)).toEqual([
      ['bin/run.rb', 'config/boot.rb', 1],
      ['bin/run.rb', 'ext/acme/native.rb', 1],
      ['bin/run.rb', 'gems/tool/lib/tool.rb', 1],
      ['bin/run.rb', 'lib/acme.rb', 1],
      ['bin/run.rb', 'lib/acme/core.rb', 3],
      ['bin/run.rb', 'tasks/setup.rake', 1],
    ]);
  });

  it('keeps gem requires as external (no edge, not counted); in-repo misses are unresolved', () => {
    expect(result.stats).toEqual({ resolved: 8, unresolved: 1 });
    const ctx = rubyResolver.createContext({ paths: new Set(Object.keys(files)), readText: (p) => files[p] ?? null });
    expect(rubyResolver.resolve({ specifier: 'json', kind: 'require' }, 'bin/run.rb', ctx)).toEqual({ inRepo: false, targets: [] });
    expect(rubyResolver.resolve({ specifier: 'bigdecimal/util', kind: 'require' }, 'bin/run.rb', ctx)).toEqual({ inRepo: false, targets: [] });
  });

  it('prefers lib/ over the repo root', () => {
    const r = resolve({ 'lib/x.rb': '', 'x.rb': '', 'a.rb': '' }, [['a.rb', 'x', 'require']]);
    expect(edgesOf(r)).toEqual([['a.rb', 'lib/x.rb', 1]]);
  });
});

describe('gemspecRequirePaths', () => {
  it('reads require_paths arrays, %w lists, require_path and <<, defaulting to lib', () => {
    expect(gemspecRequirePaths('s.require_paths = ["lib", \'ext\']')).toEqual(['lib', 'ext']);
    expect(gemspecRequirePaths('spec.require_paths = %w[lib generated]')).toEqual(['lib', 'generated']);
    expect(gemspecRequirePaths('spec.require_path = "src"')).toEqual(['src']);
    expect(gemspecRequirePaths('s.require_paths << "vendor/lib"')).toEqual(['lib', 'vendor/lib']);
    expect(gemspecRequirePaths('s.name = "x"')).toEqual(['lib']);
    expect(gemspecRequirePaths(null)).toEqual(['lib']);
  });
});

describe('the plain gem fixture', () => {
  const files = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) walk(abs);
      else files[path.relative(PLAIN_GEM, abs).split(path.sep).join('/')] = fs.readFileSync(abs, 'utf8');
    }
  };
  walk(PLAIN_GEM);
  const result = resolve(files, [
    ['lib/acme_billing.rb', 'json', 'require'],
    ['lib/acme_billing.rb', 'acme_billing/version', 'require_relative'],
    ['lib/acme_billing.rb', 'acme_billing/invoice', 'require'],
    ['lib/acme_billing.rb', 'acme_billing/schema', 'require'], // gemspec require_paths: generated
    ['lib/acme_billing/invoice.rb', 'bigdecimal', 'require'],
    ['lib/acme_billing/invoice.rb', 'line_item', 'require_relative'],
    ['lib/acme_billing/line_item.rb', 'invoice', 'require_relative'],
    ['lib/acme_billing/cli.rb', 'acme_billing', 'require'],
    ['lib/acme_billing/cli.rb', 'acme_billing/defaults.rb', 'load'],
    ['lib/acme_billing/cli.rb', 'acme_billing/plugins', 'require'],
    ['spec/spec_helper.rb', 'acme_billing', 'require'],
    ['spec/acme_billing/invoice_spec.rb', '../spec_helper', 'require_relative'],
  ]);

  it('resolves every in-repo require to its file', () => {
    expect(edgesOf(result)).toEqual([
      ['lib/acme_billing.rb', 'generated/acme_billing/schema.rb', 1],
      ['lib/acme_billing.rb', 'lib/acme_billing/invoice.rb', 1],
      ['lib/acme_billing.rb', 'lib/acme_billing/version.rb', 1],
      ['lib/acme_billing/cli.rb', 'lib/acme_billing.rb', 1],
      ['lib/acme_billing/cli.rb', 'lib/acme_billing/defaults.rb', 1],
      ['lib/acme_billing/invoice.rb', 'lib/acme_billing/line_item.rb', 1],
      ['lib/acme_billing/line_item.rb', 'lib/acme_billing/invoice.rb', 1],
      ['spec/acme_billing/invoice_spec.rb', 'spec/spec_helper.rb', 1],
      ['spec/spec_helper.rb', 'lib/acme_billing.rb', 1],
    ]);
    expect(result.stats).toEqual({ resolved: 9, unresolved: 1 });
  });
});

describe('dead code with Ruby imports', () => {
  const rb = (p, content = '') => ({ path: p, language: 'ruby', content, isGenerated: 0 });
  const exported = (id, p, name, kind = 'class') => ({ id, path: p, kind, name, qualifiedName: name, parentId: null, isExported: 1, startLine: 1 });

  it('reports no unreferenced_export for Ruby, even when no importer names the class', () => {
    const files = [rb('lib/a.rb', 'class Alpha; end\n'), rb('lib/b.rb', 'require_relative "a"\n')];
    const findings = detectDeadCode({
      files,
      symbols: [exported(1, 'lib/a.rb', 'Alpha')],
      resolutions: [{ fromPath: 'lib/b.rb', toPath: 'lib/a.rb', kind: 'require_relative', importedNames: null, specifier: 'a' }],
      paths: files.map((f) => f.path),
      readText: () => null,
    });
    expect(findings.filter((f) => f.reason === 'unreferenced_export')).toEqual([]);
  });

  it('does not report Ruby build and config files as unimported, but does report an unrequired lib file', () => {
    for (const p of ['Gemfile', 'Rakefile', 'Vagrantfile', 'lib/tasks/db.rake', 'acme.gemspec']) {
      expect(classifyEntryPoint(p, {}), p).toBe('Ruby build / config file');
    }
    // lib/<name>.rb is a gem entry file (RUBY-006), so the orphan sits one level down.
    const files = [rb('Gemfile'), rb('Rakefile'), rb('lib/acme/orphan.rb')];
    const findings = detectDeadCode({ files, symbols: [], resolutions: [], paths: files.map((f) => f.path), readText: () => null });
    expect(findings.map((f) => [f.path, f.reason])).toEqual([['lib/acme/orphan.rb', 'unimported_file']]);
  });
});
