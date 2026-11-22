// Zeitwerk constant resolution for Rails apps (RAILS-002, epic 31 FR-184).
// In-memory repos (path → content) run through the language-neutral import
// core with the registered resolvers. Constant references are raw_import rows
// with kind 'constant' and the lexical nesting (innermost first) as
// importedNames, as RAILS-001 writes them.
import { describe, it, expect } from 'vitest';
import { resolveImportEdges } from '../../../../src/worker/transform/importEdges.js';
import { IMPORT_RESOLVERS } from '../../../../src/worker/transform/imports/index.js';
import {
  autoloadRoots,
  camelizeSegment,
  createRailsConstantContext,
  railsInflectionAcronyms,
  resolveConstantRef,
} from '../../../../src/worker/transform/imports/rubyConstants.js';
import { detectRailsApps } from '../../../../src/worker/transform/imports/railsApps.js';

const LOCK = ['GEM', '  remote: https://rubygems.org/', '  specs:', '    railties (7.1.3)', '', 'DEPENDENCIES', '  railties', ''].join('\n');
const APP_RB = ['module Shop', '  class Application < Rails::Application', '  end', 'end', ''].join('\n');
const APP_RB_LIB = ['module Shop', '  class Application < Rails::Application', '    config.autoload_lib(ignore: %w(assets tasks))', '  end', 'end', ''].join('\n');

/** A Rails app's files (prefixed with `root/` when given) plus `extra` repo files. */
function railsRepo(files, { root = '', lib = false, inflections = null } = {}) {
  const pre = root === '' ? '' : `${root}/`;
  const out = { [`${pre}Gemfile.lock`]: LOCK, [`${pre}config/application.rb`]: lib ? APP_RB_LIB : APP_RB };
  if (inflections !== null) out[`${pre}config/initializers/inflections.rb`] = inflections;
  for (const [p, c] of Object.entries(files)) out[p.startsWith('/') ? p.slice(1) : `${pre}${p}`] = c;
  return out;
}

/** `refs` lists [fromPath, specifier, nesting]. */
function resolve(files, refs) {
  return resolveImportEdges({
    paths: Object.keys(files),
    imports: refs.map(([p, specifier, nesting = []]) => ({ path: p, language: 'ruby', specifier, kind: 'constant', importedNames: nesting })),
    readText: (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
    resolvers: IMPORT_RESOLVERS,
  });
}

const edgesOf = (result) => result.edges.map((e) => [e.fromPath, e.toPath, e.importCount]);

/** The single target a reference resolves to in `files`, or null. */
function targetOf(files, fromPath, specifier, nesting = []) {
  const out = resolve(files, [[fromPath, specifier, nesting]]);
  const r = out.resolutions.filter((x) => x.fromPath === fromPath);
  if (r.length === 0) {
    // a self-reference resolves without an edge: ask the resolver directly
    const ctx = createRailsConstantContext({ paths: new Set(Object.keys(files)), readText: (p) => files[p] ?? null });
    const direct = resolveConstantRef({ specifier, importedNames: nesting }, fromPath, ctx);
    return direct.targets[0] ?? null;
  }
  return r[0].toPath;
}

describe('autoload roots', () => {
  it('are every immediate app/* subfolder plus app/models/concerns and app/controllers/concerns', () => {
    const files = railsRepo({
      'app/models/user.rb': '',
      'app/models/concerns/trackable.rb': '',
      'app/controllers/users_controller.rb': '',
      'app/controllers/concerns/authentication.rb': '',
      'app/services/welcome_service.rb': '',
      'app/jobs/report_job.rb': '',
      'lib/formatter.rb': '',
    });
    const [app] = detectRailsApps({ paths: Object.keys(files), readText: (p) => files[p] ?? null });
    expect(autoloadRoots(app, Object.keys(files))).toEqual([
      'app/controllers',
      'app/controllers/concerns',
      'app/jobs',
      'app/models',
      'app/models/concerns',
      'app/services',
    ]);
  });

  it('include lib when RAILS-001 detection reports it as autoloaded, relative to the app root', () => {
    const files = railsRepo({ 'app/models/user.rb': '', 'lib/formatter.rb': '' }, { root: 'apps/shop', lib: true });
    const [app] = detectRailsApps({ paths: Object.keys(files), readText: (p) => files[p] ?? null });
    expect(app.autoloadLib).toBe(true);
    expect(autoloadRoots(app, Object.keys(files))).toEqual(['apps/shop/app/models', 'apps/shop/lib']);
  });
});

describe('Zeitwerk default inflection', () => {
  it('camelizes file and folder names as ActiveSupport does', () => {
    expect(camelizeSegment('users_controller')).toBe('UsersController');
    expect(camelizeSegment('v1_controller')).toBe('V1Controller');
    expect(camelizeSegment('api')).toBe('Api');
    expect(camelizeSegment('api', new Map([['api', 'API']]))).toBe('API');
    expect(camelizeSegment('html_parser', new Map([['html', 'HTML']]))).toBe('HTMLParser');
  });

  it('maps Admin::UsersController to admin/users_controller.rb under any root', () => {
    const files = railsRepo({
      'app/controllers/admin/users_controller.rb': '',
      'app/controllers/home_controller.rb': '',
      'app/services/billing/invoice_builder.rb': '',
    });
    expect(targetOf(files, 'app/controllers/home_controller.rb', 'Admin::UsersController')).toBe('app/controllers/admin/users_controller.rb');
    expect(targetOf(files, 'app/controllers/home_controller.rb', 'Billing::InvoiceBuilder')).toBe('app/services/billing/invoice_builder.rb');
  });

  it('a scoped reference to a value inside a class (User::ROLES) depends on the class file', () => {
    const files = railsRepo({ 'app/models/user.rb': '', 'app/controllers/users_controller.rb': '' });
    expect(targetOf(files, 'app/controllers/users_controller.rb', 'User::ROLES')).toBe('app/models/user.rb');
  });
});

describe('acronyms', () => {
  const INFLECTIONS = [
    'ActiveSupport::Inflector.inflections(:en) do |inflect|',
    '  inflect.acronym "API"',
    "  inflect.acronym('HTML')",
    '  # inflect.acronym "RESTful"',
    'end',
    '',
  ].join('\n');

  it('are read from literal inflect.acronym calls, outside comments', () => {
    expect([...railsInflectionAcronyms(INFLECTIONS).entries()]).toEqual([
      ['api', 'API'],
      ['html', 'HTML'],
    ]);
    expect(railsInflectionAcronyms(null).size).toBe(0);
  });

  it('API::V1Controller resolves to api/v1_controller.rb with the acronym', () => {
    const files = railsRepo({ 'app/controllers/api/v1_controller.rb': '', 'app/models/user.rb': '' }, { inflections: INFLECTIONS });
    expect(targetOf(files, 'app/models/user.rb', 'API::V1Controller')).toBe('app/controllers/api/v1_controller.rb');
    expect(targetOf(files, 'app/models/user.rb', 'Api::V1Controller')).toBeNull();
  });

  it('without the acronym, Zeitwerk expects Api::V1Controller', () => {
    const files = railsRepo({ 'app/controllers/api/v1_controller.rb': '', 'app/models/user.rb': '' });
    expect(targetOf(files, 'app/models/user.rb', 'Api::V1Controller')).toBe('app/controllers/api/v1_controller.rb');
    expect(targetOf(files, 'app/models/user.rb', 'API::V1Controller')).toBeNull();
  });
});

describe('lexical lookup', () => {
  const files = railsRepo({
    'app/models/user.rb': '',
    'app/models/admin/user.rb': '',
    'app/models/admin/role.rb': '',
    'app/controllers/admin/users_controller.rb': '',
  });
  const from = 'app/controllers/admin/users_controller.rb';

  it('inside module Admin, User tries Admin::User first', () => {
    expect(targetOf(files, from, 'User', ['Admin::UsersController', 'Admin'])).toBe('app/models/admin/user.rb');
  });

  it('then falls back to the top-level User', () => {
    const noAdminUser = { ...files };
    delete noAdminUser['app/models/admin/user.rb'];
    expect(targetOf(noAdminUser, from, 'User', ['Admin::UsersController', 'Admin'])).toBe('app/models/user.rb');
  });

  it('a compact class Admin::UsersController does not search Admin', () => {
    expect(targetOf(files, from, 'User', ['Admin::UsersController'])).toBe('app/models/user.rb');
    expect(targetOf(files, from, 'Role', ['Admin::UsersController'])).toBeNull();
  });

  it('::Foo skips the nesting', () => {
    expect(targetOf(files, from, '::User', ['Admin::UsersController', 'Admin'])).toBe('app/models/user.rb');
  });

  it('the head resolves lexically, the rest from there (Admin::Role inside Admin)', () => {
    expect(targetOf(files, from, 'Admin::Role', ['Admin'])).toBe('app/models/admin/role.rb');
  });
});

describe('concerns', () => {
  it('app/models/concerns and app/controllers/concerns are roots, not a Concerns namespace', () => {
    const files = railsRepo({
      'app/models/user.rb': '',
      'app/models/concerns/trackable.rb': '',
      'app/controllers/application_controller.rb': '',
      'app/controllers/concerns/authentication.rb': '',
    });
    expect(targetOf(files, 'app/models/user.rb', 'Trackable', ['User'])).toBe('app/models/concerns/trackable.rb');
    expect(targetOf(files, 'app/controllers/application_controller.rb', 'Authentication', ['ApplicationController'])).toBe(
      'app/controllers/concerns/authentication.rb',
    );
    expect(targetOf(files, 'app/models/user.rb', 'Concerns::Trackable')).toBeNull();
  });
});

describe('lib autoload', () => {
  const app = { 'app/services/welcome_service.rb': '', 'lib/formatter/name.rb': '' };

  it('lib files resolve when config.autoload_lib is set', () => {
    const files = railsRepo(app, { lib: true });
    expect(targetOf(files, 'app/services/welcome_service.rb', 'Formatter::Name')).toBe('lib/formatter/name.rb');
  });

  it('lib files do not resolve when lib is not autoloaded', () => {
    const files = railsRepo(app);
    expect(targetOf(files, 'app/services/welcome_service.rb', 'Formatter::Name')).toBeNull();
  });
});

describe('metric_import_edge rows', () => {
  const files = railsRepo({
    'app/controllers/users_controller.rb': '',
    'app/models/user.rb': '',
    'app/services/welcome_service.rb': '',
  });

  it('use the per-file-pair import_count aggregation; self-references are not edges', () => {
    const out = resolve(files, [
      ['app/controllers/users_controller.rb', 'User', ['UsersController']],
      ['app/controllers/users_controller.rb', 'User::ROLES', ['UsersController']],
      ['app/controllers/users_controller.rb', 'User', []],
      ['app/models/user.rb', 'WelcomeService', ['User']],
      ['app/models/user.rb', 'User', ['User']],
    ]);
    expect(edgesOf(out)).toEqual([
      ['app/controllers/users_controller.rb', 'app/models/user.rb', 3],
      ['app/models/user.rb', 'app/services/welcome_service.rb', 1],
    ]);
  });

  it('resolutions take the target file whole (no imported names from the nesting)', () => {
    const out = resolve(files, [['app/controllers/users_controller.rb', 'User', ['UsersController']]]);
    expect(out.resolutions).toEqual([
      { fromPath: 'app/controllers/users_controller.rb', toPath: 'app/models/user.rb', kind: 'constant', importedNames: null, specifier: 'User' },
    ]);
  });
});

describe('unresolved references', () => {
  it('are dropped (no edge on a guess) and counted per app, not as unresolved imports', () => {
    const files = {
      ...railsRepo({ 'app/models/user.rb': '', 'app/controllers/users_controller.rb': '' }, { root: 'shop' }),
      ...railsRepo({ 'app/models/order.rb': '' }, { root: 'admin' }),
      'lib/tool.rb': '',
    };
    const out = resolve(files, [
      ['shop/app/controllers/users_controller.rb', 'User', ['UsersController']],
      ['shop/app/controllers/users_controller.rb', 'ActionController::Base', []], // gem
      ['shop/app/controllers/users_controller.rb', 'JSON', ['UsersController']], // stdlib
      ['shop/app/controllers/users_controller.rb', 'Order', ['UsersController']], // another app's model
      ['admin/app/models/order.rb', 'ApplicationRecord', []],
      ['lib/tool.rb', 'User', []], // not in a Rails app: not counted
    ]);
    expect(edgesOf(out)).toEqual([['shop/app/controllers/users_controller.rb', 'shop/app/models/user.rb', 1]]);
    expect(out.stats).toEqual({ resolved: 1, unresolved: 0 });
    expect(out.details.rails).toEqual([
      { root: 'admin', resolved: 0, unresolved: 1 },
      { root: 'shop', resolved: 1, unresolved: 3 },
    ]);
  });

  it('an ambiguous constant (the same name under two roots) is unresolved', () => {
    const files = railsRepo({ 'app/models/report.rb': '', 'app/services/report.rb': '', 'app/jobs/report_job.rb': '' });
    const out = resolve(files, [['app/jobs/report_job.rb', 'Report', ['ReportJob']]]);
    expect(edgesOf(out)).toEqual([]);
    expect(out.details.rails).toEqual([{ root: '', resolved: 0, unresolved: 1 }]);
  });

  it('a repo without a Rails app reports no Rails details', () => {
    const out = resolve({ 'lib/a.rb': '', 'lib/user.rb': '' }, [['lib/a.rb', 'User', []]]);
    expect(edgesOf(out)).toEqual([]);
    expect(out.details).toBeUndefined();
  });
});
