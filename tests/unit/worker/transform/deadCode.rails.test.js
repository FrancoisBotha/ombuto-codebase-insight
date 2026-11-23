// Rails dead-code allowances (RAILS-007, epic 31 FR-186): inside a detected
// Rails app, framework-invoked methods get possible_dynamic_use = 1 and are
// never "likely dead" (public controller methods, helper_method targets,
// public app/helpers methods, perform, mailer and channel methods, and the
// documented framework hooks such as to_param / as_json / to_s), and
// config/initializers/*.rb files are entry points, not unimported files.
import { describe, it, expect } from 'vitest';
import { detectDeadCode } from '../../../../src/worker/transform/deadCode.js';

const LOCK = 'GEM\n  remote: https://rubygems.org/\n  specs:\n    railties (7.1.0)\n\nPLATFORMS\n  ruby\n\nDEPENDENCIES\n  railties\n';

let nextId = 1;
const symbol = (path, kind, name, qualifiedName, extra = {}) => ({
  id: nextId++,
  path,
  kind,
  name,
  qualifiedName,
  parentId: null,
  isExported: 0,
  startLine: 1,
  visibility: null,
  ...extra,
});

/** A Rails app (or the same files without its Gemfile.lock) with one private method per allowance, each named once. */
function fixture({ rails = true } = {}) {
  const sources = {
    'app/controllers/application_controller.rb':
      'class ApplicationController < ActionController::Base\n  include Authentication\n  helper_method :current_user\n  private\n  def orphan_ctl; end\nend\n',
    // A helper_method target defined in a concern: its only mention there is the def.
    'app/controllers/concerns/authentication.rb': 'module Authentication\n  private\n  def current_user; end\nend\n',
    'app/controllers/users_controller.rb': 'class UsersController < ApplicationController\n  def show; end\nend\n',
    'app/helpers/users_helper.rb': 'module UsersHelper\n  def full_name; end\nend\n',
    'app/jobs/report_job.rb': 'class ReportJob < ApplicationJob\n  private\n  def perform; end\n  def orphan_job; end\nend\n',
    'app/mailers/user_mailer.rb': 'class UserMailer < ApplicationMailer\n  private\n  def welcome; end\nend\n',
    'app/channels/chat_channel.rb': 'class ChatChannel < ApplicationCable::Channel\n  private\n  def speak; end\nend\n',
    'app/models/user.rb': 'class User < ApplicationRecord\n  private\n  def to_param; end\n  def as_json; end\n  def to_s; end\n  def orphan_model; end\nend\n',
    'config/initializers/money.rb': 'Money.default_currency = :usd\n',
  };
  const texts = { ...sources, ...(rails ? { 'Gemfile.lock': LOCK } : {}) };
  const files = Object.entries(sources).map(([path, content]) => ({ path, language: 'ruby', content, isGenerated: 0 }));
  const typeRefs = [];
  const symbols = [];
  const klass = (path, qn, sup) => {
    const s = symbol(path, 'class', qn, qn);
    symbols.push(s);
    if (sup) typeRefs.push({ symbolId: s.id, kind: 'extends', targetName: sup });
    return s;
  };
  const method = (owner, name, visibility, line) => {
    const s = symbol(owner.path, 'method', name, `${owner.qualifiedName}#${name}`, { parentId: owner.id, visibility, startLine: line, isExported: visibility === 'public' ? 1 : 0 });
    symbols.push(s);
    return s;
  };
  const appCtl = klass('app/controllers/application_controller.rb', 'ApplicationController', 'ActionController::Base');
  const concern = symbol('app/controllers/concerns/authentication.rb', 'module', 'Authentication', 'Authentication');
  symbols.push(concern);
  const usersCtl = klass('app/controllers/users_controller.rb', 'UsersController', 'ApplicationController');
  const helper = symbol('app/helpers/users_helper.rb', 'module', 'UsersHelper', 'UsersHelper');
  symbols.push(helper);
  const job = klass('app/jobs/report_job.rb', 'ReportJob', 'ApplicationJob');
  const mailer = klass('app/mailers/user_mailer.rb', 'UserMailer', 'ApplicationMailer');
  const channel = klass('app/channels/chat_channel.rb', 'ChatChannel', 'ApplicationCable::Channel');
  const model = klass('app/models/user.rb', 'User', 'ApplicationRecord');
  const m = {
    current_user: method(concern, 'current_user', 'private', 3),
    orphan_ctl: method(appCtl, 'orphan_ctl', 'private', 5),
    show: method(usersCtl, 'show', 'public', 2),
    full_name: method(helper, 'full_name', 'public', 2),
    perform: method(job, 'perform', 'private', 3),
    orphan_job: method(job, 'orphan_job', 'private', 4),
    welcome: method(mailer, 'welcome', 'private', 3),
    speak: method(channel, 'speak', 'private', 3),
    to_param: method(model, 'to_param', 'private', 3),
    as_json: method(model, 'as_json', 'private', 4),
    to_s: method(model, 'to_s', 'private', 5),
    orphan_model: method(model, 'orphan_model', 'private', 6),
  };
  return {
    m,
    args: { files, symbols, typeRefs, resolutions: [], paths: Object.keys(texts), readText: (p) => texts[p] ?? null },
  };
}

const flagOf = (out, s) => out.find((f) => f.symbolId === s.id);

describe('detectDeadCode · Rails allowances', () => {
  it('marks framework-invoked methods possible_dynamic_use = 1 and leaves genuinely unused privates likely dead', () => {
    const { m, args } = fixture();
    const out = detectDeadCode(args);
    for (const k of ['current_user', 'perform', 'welcome', 'speak', 'to_param', 'as_json']) {
      expect(flagOf(out, m[k]), k).toMatchObject({ reason: 'unused_private', possibleDynamicUse: 1 });
    }
    for (const k of ['orphan_ctl', 'orphan_job', 'orphan_model']) {
      expect(flagOf(out, m[k]), k).toMatchObject({ reason: 'unused_private', possibleDynamicUse: 0 });
    }
    // Ruby's own to_s hook stays skipped (never a finding at all).
    expect(flagOf(out, m.to_s)).toBeUndefined();
  });

  it('never reports public controller and helper methods as likely dead', () => {
    const { m, args } = fixture();
    const out = detectDeadCode(args);
    for (const k of ['show', 'full_name']) {
      const f = flagOf(out, m[k]);
      expect(f === undefined || f.possibleDynamicUse === 1, k).toBe(true);
    }
  });

  it('treats config/initializers/*.rb as entry points and flags unimported framework files', () => {
    const { args } = fixture();
    const unimported = detectDeadCode(args).filter((f) => f.reason === 'unimported_file');
    expect(unimported.map((f) => f.path)).not.toContain('config/initializers/money.rb');
    const byPath = Object.fromEntries(unimported.map((f) => [f.path, f.possibleDynamicUse]));
    expect(byPath['app/jobs/report_job.rb']).toBe(1);
    expect(byPath['app/channels/chat_channel.rb']).toBe(1);
    expect(byPath['app/helpers/users_helper.rb']).toBe(1);
    expect(byPath['app/models/user.rb']).toBe(0);
  });

  it('applies no allowance outside a detected Rails app', () => {
    const { m, args } = fixture({ rails: false });
    const out = detectDeadCode(args);
    for (const k of ['current_user', 'perform', 'welcome', 'speak', 'to_param', 'as_json']) {
      expect(flagOf(out, m[k]), k).toMatchObject({ reason: 'unused_private', possibleDynamicUse: 0 });
    }
    expect(out.filter((f) => f.reason === 'unimported_file').map((f) => f.path)).toContain('config/initializers/money.rb');
  });
});
