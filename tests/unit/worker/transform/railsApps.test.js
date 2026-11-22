// Rails app detection (RAILS-001, epic 31 §3): a folder is a Rails app root
// when its Gemfile.lock lists railties or its config/application.rb defines a
// Rails::Application subclass. Several roots in one monorepo are all found.
import { describe, it, expect } from 'vitest';
import { detectRailsApps, railsAppOf } from '../../../../src/worker/transform/imports/railsApps.js';

const LOCK_WITH_RAILTIES = `GEM
  remote: https://rubygems.org/
  specs:
    actionpack (7.1.2)
      rack (>= 2.2.4)
    rack (3.0.8)
    railties (7.1.2)
      actionpack (= 7.1.2)

PLATFORMS
  ruby

DEPENDENCIES
  rails (~> 7.1)

BUNDLED WITH
   2.4.10
`;

const LOCK_WITHOUT_RAILTIES = `GEM
  remote: https://rubygems.org/
  specs:
    rake (13.1.0)
    rspec (3.12.0)

PLATFORMS
  ruby

DEPENDENCIES
  rake
  rspec

BUNDLED WITH
   2.4.10
`;

const APPLICATION_RB = `require_relative "boot"
require "rails/all"

module Shop
  class Application < Rails::Application
    config.load_defaults 7.1
  end
end
`;

function repo(files) {
  const paths = new Set(Object.keys(files));
  return { paths, readText: (p) => (p in files ? files[p] : null) };
}

describe('detectRailsApps', () => {
  it('finds the repo root from a Gemfile.lock that lists railties', () => {
    const apps = detectRailsApps(repo({ 'Gemfile.lock': LOCK_WITH_RAILTIES, 'app/models/user.rb': 'class User; end\n' }));
    expect(apps.map((a) => a.root)).toEqual(['']);
    expect(apps[0].via).toEqual(['gemfile_lock']);
  });

  it('finds an app from config/application.rb alone (no Gemfile.lock)', () => {
    const apps = detectRailsApps(repo({ 'config/application.rb': APPLICATION_RB, 'app/models/user.rb': 'class User; end\n' }));
    expect(apps.map((a) => a.root)).toEqual(['']);
    expect(apps[0].via).toEqual(['application_rb']);
  });

  it('records both signals once when an app has a lockfile and application.rb', () => {
    const apps = detectRailsApps(repo({ 'Gemfile.lock': LOCK_WITH_RAILTIES, 'config/application.rb': APPLICATION_RB }));
    expect(apps).toHaveLength(1);
    expect(apps[0].via).toEqual(['gemfile_lock', 'application_rb']);
  });

  it('finds every app root in a monorepo with two Rails apps', () => {
    const apps = detectRailsApps(
      repo({
        'apps/admin/Gemfile.lock': LOCK_WITH_RAILTIES,
        'apps/admin/config/application.rb': APPLICATION_RB,
        'services/store/config/application.rb': 'class Store::Application < ::Rails::Application\nend\n',
        'tools/cli/Gemfile.lock': LOCK_WITHOUT_RAILTIES,
        'README.md': '# mono\n',
      }),
    );
    expect(apps.map((a) => a.root)).toEqual(['apps/admin', 'services/store']);
  });

  it('finds nothing in a plain (non-Rails) Ruby repo', () => {
    const apps = detectRailsApps(
      repo({
        'Gemfile.lock': LOCK_WITHOUT_RAILTIES,
        'lib/acme.rb': 'module Acme; end\n',
        'acme.gemspec': 'Gem::Specification.new { |s| s.name = "acme" }\n',
        // An application.rb that is not a Rails application.
        'config/application.rb': 'class Application < Sinatra::Base\nend\n',
      }),
    );
    expect(apps).toEqual([]);
  });

  it('ignores a commented-out Rails::Application', () => {
    const apps = detectRailsApps(repo({ 'config/application.rb': '# class Application < Rails::Application\n' }));
    expect(apps).toEqual([]);
  });

  it('reads a lockfile it cannot parse with a plain railties spec line', () => {
    const broken = `<<<<<<< HEAD\nGEM\n  specs:\n    railties (7.0.0)\n=======\n`;
    expect(detectRailsApps(repo({ 'Gemfile.lock': broken })).map((a) => a.root)).toEqual(['']);
  });
});

describe('detectRailsApps · lib autoloading', () => {
  const app = (body) =>
    detectRailsApps(
      repo({
        'config/application.rb': `module Shop\n  class Application < Rails::Application\n${body}\n  end\nend\n`,
      }),
    )[0];

  it('is off by default', () => {
    const a = app('    config.load_defaults 7.1');
    expect(a.autoloadLib).toBe(false);
    expect(a.autoloadPaths).toEqual([]);
  });

  it('is on with a literal config.autoload_lib', () => {
    const a = app('    config.autoload_lib(ignore: %w(assets tasks))');
    expect(a.autoloadLib).toBe(true);
    expect(a.autoloadPaths).toEqual(['lib']);
  });

  it('is on with config.autoload_paths << "#{root}/lib"', () => {
    const a = app('    config.autoload_paths << "#{root}/lib"');
    expect(a.autoloadLib).toBe(true);
    expect(a.autoloadPaths).toEqual(['lib']);
  });

  it('reads Rails.root.join and %W lists into app-relative paths', () => {
    const a = app(
      [
        '    config.autoload_paths << Rails.root.join("lib")',
        "    config.eager_load_paths += %W(#{config.root}/app/lib #{config.root}/extras)",
        '    config.autoload_paths << Rails.root.join("lib", "templates")',
      ].join('\n'),
    );
    expect(a.autoloadLib).toBe(true);
    expect(a.autoloadPaths).toEqual(['lib', 'app/lib', 'extras', 'lib/templates']);
  });

  it('a sub-folder of lib alone does not autoload lib', () => {
    const a = app('    config.autoload_paths << Rails.root.join("lib/extras")');
    expect(a.autoloadLib).toBe(false);
    expect(a.autoloadPaths).toEqual(['lib/extras']);
  });

  it('a commented-out autoload_lib does not count', () => {
    expect(app('    # config.autoload_lib(ignore: %w(assets tasks))').autoloadLib).toBe(false);
  });

  it('an app found only through Gemfile.lock reads no autoload settings', () => {
    const [a] = detectRailsApps(repo({ 'Gemfile.lock': LOCK_WITH_RAILTIES }));
    expect(a).toMatchObject({ root: '', autoloadLib: false, autoloadPaths: [] });
  });
});

describe('railsAppOf', () => {
  const apps = detectRailsApps(
    repo({
      'Gemfile.lock': LOCK_WITH_RAILTIES,
      'engines/billing/test/dummy/config/application.rb': APPLICATION_RB,
      'apps/admin/config/application.rb': APPLICATION_RB,
    }),
  );

  it('returns the deepest app root holding the path', () => {
    expect(railsAppOf('apps/admin/app/models/user.rb', apps)?.root).toBe('apps/admin');
    expect(railsAppOf('engines/billing/test/dummy/app/x.rb', apps)?.root).toBe('engines/billing/test/dummy');
    expect(railsAppOf('app/models/user.rb', apps)?.root).toBe('');
  });

  it('returns null outside every app', () => {
    expect(railsAppOf('lib/x.rb', [{ root: 'apps/admin', via: [], autoloadLib: false, autoloadPaths: [] }])).toBeNull();
    expect(railsAppOf('apps/administration/x.rb', [{ root: 'apps/admin', via: [], autoloadLib: false, autoloadPaths: [] }])).toBeNull();
  });
});
