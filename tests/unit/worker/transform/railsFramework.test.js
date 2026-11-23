// Rails framework-invoked code (RAILS-007, epic 31 FR-186;
// src/worker/transform/railsFramework.js): job, Sidekiq, mailer and channel
// entry points from the repo's superclass chains, config/initializers, and
// the dead-code allowances, all inside detected Rails app roots only. Also
// the computeEntryPoints wiring and the Schema.ddl rule comment.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RAILS_ENTRY_RULES,
  RAILS_FRAMEWORK_HOOKS,
  isRailsInitializerPath,
  railsEntryPoints,
  railsFrameworkInvoked,
} from '../../../../src/worker/transform/railsFramework.js';
import { computeEntryPoints } from '../../../../src/worker/transform/entryPoints.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DDL = path.resolve(HERE, '../../../../docs/Data Model/Schema.ddl');

let nextId = 1;
/** A class symbol with its superclass (extends) and mixins (raw_type_ref rows). */
function cls(p, qualifiedName, { extends: sup = null, mixins = [], line = 1 } = {}, refs = []) {
  const s = { id: nextId++, path: p, kind: 'class', name: qualifiedName.split('::').at(-1), qualifiedName, parentId: null, visibility: null, startLine: line };
  if (sup) refs.push({ symbolId: s.id, kind: 'extends', targetName: sup });
  for (const m of mixins) refs.push({ symbolId: s.id, kind: 'mixin', targetName: m });
  return s;
}
const meth = (p, owner, name, visibility = 'public', line = 2) => ({
  id: nextId++,
  path: p,
  kind: 'method',
  name,
  qualifiedName: `${owner.qualifiedName}#${name}`,
  parentId: owner.id,
  visibility,
  startLine: line,
});

const APP = [{ root: '' }];
const pick = (rows) => rows.map(({ kind, rule, label, path: p }) => ({ kind, rule, label, path: p }));

describe('railsEntryPoints · jobs (active_job)', () => {
  it('perform on a direct ApplicationJob / ActiveJob::Base subclass is a job entry point', () => {
    const typeRefs = [];
    const a = cls('app/jobs/report_job.rb', 'ReportJob', { extends: 'ApplicationJob' }, typeRefs);
    const b = cls('app/jobs/raw_job.rb', 'RawJob', { extends: 'ActiveJob::Base' }, typeRefs);
    const symbols = [a, meth(a.path, a, 'perform', 'public', 3), meth(a.path, a, 'helper', 'public', 5), b, meth(b.path, b, 'perform')];
    expect(pick(railsEntryPoints({ apps: APP, symbols, typeRefs }))).toEqual([
      { kind: 'job', rule: 'active_job', label: 'RawJob#perform', path: 'app/jobs/raw_job.rb' },
      { kind: 'job', rule: 'active_job', label: 'ReportJob#perform', path: 'app/jobs/report_job.rb' },
    ]);
  });

  it('follows repo superclasses (ApplicationJob < ActiveJob::Base, Admin::BaseJob < ApplicationJob)', () => {
    const typeRefs = [];
    const app = cls('app/jobs/application_job.rb', 'ApplicationJob', { extends: 'ActiveJob::Base' }, typeRefs);
    const base = cls('app/jobs/admin/base_job.rb', 'Admin::BaseJob', { extends: '::ApplicationJob' }, typeRefs);
    const leaf = cls('app/jobs/admin/purge_job.rb', 'Admin::PurgeJob', { extends: 'BaseJob' }, typeRefs); // lexical: Admin::BaseJob
    const other = cls('app/models/user.rb', 'User', { extends: 'ApplicationRecord' }, typeRefs);
    const symbols = [app, base, leaf, other, meth(leaf.path, leaf, 'perform'), meth(other.path, other, 'perform')];
    expect(pick(railsEntryPoints({ apps: APP, symbols, typeRefs }))).toEqual([
      { kind: 'job', rule: 'active_job', label: 'Admin::PurgeJob#perform', path: 'app/jobs/admin/purge_job.rb' },
    ]);
  });

  it('does not loop on a superclass cycle', () => {
    const typeRefs = [];
    const a = cls('app/jobs/a.rb', 'A', { extends: 'B' }, typeRefs);
    const b = cls('app/jobs/b.rb', 'B', { extends: 'A' }, typeRefs);
    expect(railsEntryPoints({ apps: APP, symbols: [a, b, meth(a.path, a, 'perform')], typeRefs })).toEqual([]);
  });
});

describe('railsEntryPoints · Sidekiq workers (sidekiq)', () => {
  it('perform in a class including Sidekiq::Job or Sidekiq::Worker, also in a subclass of one', () => {
    const typeRefs = [];
    const j = cls('app/workers/sync_worker.rb', 'SyncWorker', { mixins: ['Sidekiq::Job'] }, typeRefs);
    const w = cls('app/workers/old_worker.rb', 'OldWorker', { mixins: ['Sidekiq::Worker'] }, typeRefs);
    const sub = cls('app/workers/fast_worker.rb', 'FastWorker', { extends: 'SyncWorker' }, typeRefs);
    const plain = cls('app/workers/plain.rb', 'Plain', { mixins: ['Comparable'] }, typeRefs);
    const symbols = [j, w, sub, plain, meth(j.path, j, 'perform'), meth(w.path, w, 'perform'), meth(sub.path, sub, 'perform'), meth(plain.path, plain, 'perform')];
    expect(pick(railsEntryPoints({ apps: APP, symbols, typeRefs }))).toEqual([
      { kind: 'job', rule: 'sidekiq', label: 'FastWorker#perform', path: 'app/workers/fast_worker.rb' },
      { kind: 'job', rule: 'sidekiq', label: 'OldWorker#perform', path: 'app/workers/old_worker.rb' },
      { kind: 'job', rule: 'sidekiq', label: 'SyncWorker#perform', path: 'app/workers/sync_worker.rb' },
    ]);
  });
});

describe('railsEntryPoints · mailers (action_mailer)', () => {
  it('public instance methods of ActionMailer::Base subclasses, also through ApplicationMailer', () => {
    const typeRefs = [];
    const am = cls('app/mailers/application_mailer.rb', 'ApplicationMailer', { extends: 'ActionMailer::Base' }, typeRefs);
    const um = cls('app/mailers/user_mailer.rb', 'UserMailer', { extends: 'ApplicationMailer' }, typeRefs);
    const symbols = [
      am,
      um,
      meth(um.path, um, 'welcome', 'public', 2),
      meth(um.path, um, 'reset', 'public', 4),
      meth(um.path, um, 'greeting', 'private', 8),
      { ...meth(um.path, um, 'build', 'public', 9), qualifiedName: 'UserMailer.build' }, // a class method is not a mail action
    ];
    expect(pick(railsEntryPoints({ apps: APP, symbols, typeRefs }))).toEqual([
      { kind: 'event', rule: 'action_mailer', label: 'UserMailer#welcome', path: 'app/mailers/user_mailer.rb' },
      { kind: 'event', rule: 'action_mailer', label: 'UserMailer#reset', path: 'app/mailers/user_mailer.rb' },
    ]);
  });
});

describe('railsEntryPoints · channels (action_cable)', () => {
  it('public instance methods of ApplicationCable::Channel subclasses', () => {
    const typeRefs = [];
    const c = cls('app/channels/chat_channel.rb', 'ChatChannel', { extends: 'ApplicationCable::Channel' }, typeRefs);
    const symbols = [c, meth(c.path, c, 'subscribed', 'public', 2), meth(c.path, c, 'speak', 'public', 5), meth(c.path, c, 'room', 'private', 9)];
    expect(pick(railsEntryPoints({ apps: APP, symbols, typeRefs }))).toEqual([
      { kind: 'message', rule: 'action_cable', label: 'ChatChannel#subscribed', path: 'app/channels/chat_channel.rb' },
      { kind: 'message', rule: 'action_cable', label: 'ChatChannel#speak', path: 'app/channels/chat_channel.rb' },
    ]);
  });
});

describe('Rails rules only apply inside detected Rails app roots', () => {
  it('gives nothing without an app, or for files outside every app root', () => {
    const typeRefs = [];
    const inApp = cls('shop/app/jobs/a_job.rb', 'AJob', { extends: 'ApplicationJob' }, typeRefs);
    const outside = cls('gems/tool/lib/b_job.rb', 'BJob', { extends: 'ApplicationJob' }, typeRefs);
    const symbols = [inApp, outside, meth(inApp.path, inApp, 'perform'), meth(outside.path, outside, 'perform')];
    expect(railsEntryPoints({ apps: [], symbols, typeRefs })).toEqual([]);
    expect(pick(railsEntryPoints({ apps: [{ root: 'shop' }], symbols, typeRefs }))).toEqual([
      { kind: 'job', rule: 'active_job', label: 'AJob#perform', path: 'shop/app/jobs/a_job.rb' },
    ]);
  });

  it('resolves superclasses within the same app only', () => {
    const typeRefs = [];
    const baseA = cls('a/app/jobs/base_job.rb', 'BaseJob', { extends: 'ApplicationJob' }, typeRefs);
    const leafB = cls('b/app/jobs/leaf_job.rb', 'LeafJob', { extends: 'BaseJob' }, typeRefs);
    const symbols = [baseA, leafB, meth(leafB.path, leafB, 'perform')];
    expect(railsEntryPoints({ apps: [{ root: 'a' }, { root: 'b' }], symbols, typeRefs })).toEqual([]);
  });

  it('isRailsInitializerPath: config/initializers/*.rb directly under an app root', () => {
    const apps = [{ root: '' }, { root: 'engines/shop' }];
    expect(isRailsInitializerPath('config/initializers/inflections.rb', apps)).toBe(true);
    expect(isRailsInitializerPath('engines/shop/config/initializers/money.rb', apps)).toBe(true);
    expect(isRailsInitializerPath('config/initializers/nested/x.rb', apps)).toBe(false);
    expect(isRailsInitializerPath('config/application.rb', apps)).toBe(false);
    expect(isRailsInitializerPath('config/initializers/inflections.rb', [])).toBe(false);
    expect(isRailsInitializerPath('lib/config/initializers/x.rb', [{ root: 'app' }])).toBe(false);
  });
});

describe('railsFrameworkInvoked · dead-code allowances', () => {
  function fixture() {
    const typeRefs = [];
    const ctl = cls('app/controllers/users_controller.rb', 'UsersController', { extends: 'ApplicationController' }, typeRefs);
    const appCtl = cls('app/controllers/application_controller.rb', 'ApplicationController', { extends: 'ActionController::Base' }, typeRefs);
    const helperMod = { id: nextId++, path: 'app/helpers/users_helper.rb', kind: 'module', name: 'UsersHelper', qualifiedName: 'UsersHelper', parentId: null, visibility: null, startLine: 1 };
    const job = cls('app/jobs/report_job.rb', 'ReportJob', { extends: 'ApplicationJob' }, typeRefs);
    const mailer = cls('app/mailers/user_mailer.rb', 'UserMailer', { extends: 'ApplicationMailer' }, typeRefs);
    const channel = cls('app/channels/chat_channel.rb', 'ChatChannel', { extends: 'ApplicationCable::Channel' }, typeRefs);
    const model = cls('app/models/user.rb', 'User', { extends: 'ApplicationRecord' }, typeRefs);
    const m = {
      show: meth(ctl.path, ctl, 'show', 'public'),
      ctlPrivate: meth(ctl.path, ctl, 'load_user', 'private'),
      current: meth(appCtl.path, appCtl, 'current_user', 'private'),
      helperPublic: meth(helperMod.path, helperMod, 'full_name', 'public'),
      helperPrivate: meth(helperMod.path, helperMod, 'secret', 'private'),
      perform: meth(job.path, job, 'perform', 'public'),
      jobOther: meth(job.path, job, 'unused', 'private'),
      mail: meth(mailer.path, mailer, 'welcome', 'public'),
      chan: meth(channel.path, channel, 'speak', 'public'),
      toParam: meth(model.path, model, 'to_param', 'public'),
      asJson: meth(model.path, model, 'as_json', 'private'),
      modelOther: meth(model.path, model, 'unused', 'private'),
    };
    const texts = { [appCtl.path]: 'class ApplicationController < ActionController::Base\n  helper_method :current_user, :other\nend\n' };
    return { typeRefs, symbols: [ctl, appCtl, helperMod, job, mailer, channel, model, ...Object.values(m)], m, readText: (p) => texts[p] ?? '' };
  }

  it('covers public controller methods, helper_method targets, public app/helpers methods, perform, mailer and channel methods and framework hooks', () => {
    const { typeRefs, symbols, m, readText } = fixture();
    const allowed = railsFrameworkInvoked({ apps: APP, symbols, typeRefs, readText });
    for (const k of ['show', 'current', 'helperPublic', 'perform', 'mail', 'chan', 'toParam', 'asJson']) expect(allowed.has(m[k].id), k).toBe(true);
    for (const k of ['ctlPrivate', 'helperPrivate', 'jobOther', 'modelOther']) expect(allowed.has(m[k].id), k).toBe(false);
  });

  it('allows nothing outside Rails app roots', () => {
    const { typeRefs, symbols, readText } = fixture();
    expect(railsFrameworkInvoked({ apps: [], symbols, typeRefs, readText }).size).toBe(0);
    expect(railsFrameworkInvoked({ apps: [{ root: 'other' }], symbols, typeRefs, readText }).size).toBe(0);
  });

  it('the framework hook list is short and documented', () => {
    for (const h of ['to_param', 'as_json', 'to_s']) expect(RAILS_FRAMEWORK_HOOKS).toContain(h);
    expect(RAILS_FRAMEWORK_HOOKS.length).toBeLessThanOrEqual(12);
  });
});

describe('computeEntryPoints with Rails apps', () => {
  const file = (p, blobSha) => ({ path: p, blobSha, language: 'ruby', isTest: false, isGenerated: false });
  function input(railsApps) {
    const sym = (id, blobSha, kind, name, qualifiedName, extra = {}) => ({ id, blobSha, kind, name, qualifiedName, isExported: 1, startLine: 1, parentId: null, visibility: null, ...extra });
    return {
      files: [file('app/jobs/report_job.rb', 'bJob'), file('config/initializers/money.rb', 'bInit'), file('lib/config/initializers/x.rb', 'bLib')],
      symbols: [
        sym(1, 'bJob', 'class', 'ReportJob', 'ReportJob'),
        sym(2, 'bJob', 'method', 'perform', 'ReportJob#perform', { parentId: 1, visibility: 'public', startLine: 2 }),
        sym(3, 'bInit', 'function', '__main__', '__main__', { isExported: 0 }),
        sym(4, 'bLib', 'function', '__main__', '__main__', { isExported: 0 }),
      ],
      typeRefs: [{ symbolId: 1, kind: 'extends', targetName: 'ApplicationJob' }],
      mains: [
        { blobSha: 'bInit', kind: 'main', rule: 'rails_initializer', label: 'initializer money.rb', handlerSymbolId: 3, handlerText: '__main__', line: 1 },
        { blobSha: 'bLib', kind: 'main', rule: 'rails_initializer', label: 'initializer x.rb', handlerSymbolId: 4, handlerText: '__main__', line: 1 },
      ],
      routes: [],
      callEdges: [],
      importEdges: [],
      railsApps,
    };
  }

  it('adds Rails job entry points and keeps initializer mains of app roots only', () => {
    const out = computeEntryPoints(input([{ root: '' }]));
    const rails = out.entries.filter((e) => RAILS_ENTRY_RULES.includes(e.rule));
    expect(rails.map(({ entryId, kind, rule, symbolId, source }) => ({ entryId, kind, rule, symbolId, source }))).toEqual([
      { entryId: 'job:app/jobs/report_job.rb#ReportJob#perform', kind: 'job', rule: 'active_job', symbolId: 2, source: 'raw_entry_point' },
      { entryId: 'main:config/initializers/money.rb#__main__', kind: 'main', rule: 'rails_initializer', symbolId: 3, source: 'raw_entry_point' },
    ]);
  });

  it('gives no Rails entry points without a detected app', () => {
    const out = computeEntryPoints(input([]));
    expect(out.entries.filter((e) => RAILS_ENTRY_RULES.includes(e.rule))).toEqual([]);
  });
});

describe('Schema.ddl raw_entry_point.rule', () => {
  it('lists active_job, sidekiq, action_mailer, action_cable and rails_initializer', () => {
    const ddl = fs.readFileSync(DDL, 'utf8');
    const table = /CREATE TABLE raw_entry_point \(([\s\S]*?)\n\);/.exec(ddl)?.[1] ?? '';
    const ruleLine = table.split('\n').find((l) => /^\s*rule\s/.test(l)) ?? '';
    for (const r of ['active_job', 'sidekiq', 'action_mailer', 'action_cable', 'rails_initializer']) expect(ruleLine).toMatch(new RegExp(`--.*\\b${r}\\b`));
  });
});
