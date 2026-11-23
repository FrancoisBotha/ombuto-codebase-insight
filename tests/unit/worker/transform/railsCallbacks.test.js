// Rails callbacks and lifecycle edges (RAILS-006, epic 31 FR-186):
// before_action / after_action / around_action (only: / except:,
// skip_before_action) declared in a controller or its repo superclasses are
// weak `callback` call edges from every action they apply to, to the callback
// method; model callbacks and validations are weak `lifecycle` edges from the
// model's synthetic <lifecycle> node (its class symbol). Only inside detected
// Rails app roots. Methods named in callbacks are possible dynamic use for
// dead code, and the call graph tooltip names the callback.
import { describe, it, expect } from 'vitest';
import { parseRailsCallbacks, railsCallbackMethodNames } from '../../../../src/worker/transform/railsCallbacks.js';
import { createCallContext, railsCallbackEdges, FRAMEWORK_RESOLUTIONS } from '../../../../src/worker/transform/callEdges.js';
import { STRONG_RESOLUTIONS } from '../../../../src/worker/transform/flowReach.js';
import { detectDeadCode } from '../../../../src/worker/transform/deadCode.js';
import { buildGraphView } from '../../../../src/renderer/lib/graphDiagramModel.js';
import { CALL_EDGE_STYLES } from '../../../../src/shared/diagrams/callDiagramModel.js';

const FILES = {
  'app/controllers/application_controller.rb': [
    'class ApplicationController < ActionController::Base',
    '  before_action :authenticate',
    '  after_action :log_request, except: :health',
    '',
    '  private',
    '',
    '  def authenticate; end',
    '  def log_request; end',
    'end',
  ],
  'app/controllers/users_controller.rb': [
    'class UsersController < ApplicationController',
    '  before_action :load_user, only: %i[show edit]',
    '  around_action :wrap, except: [:index]',
    '  skip_before_action :authenticate, only: :index',
    '',
    '  def index; end',
    '  def show; end',
    '  def edit; end',
    '  def health; end',
    '',
    '  private',
    '',
    '  def load_user; end',
    '  def wrap; end',
    'end',
  ],
  'app/controllers/public_controller.rb': [
    'class PublicController < ApplicationController',
    '  skip_before_action :authenticate',
    '  def home; end',
    'end',
  ],
  'app/models/application_record.rb': ['class ApplicationRecord < ActiveRecord::Base', '  primary_abstract_class', 'end'],
  'app/models/concerns/trackable.rb': [
    'module Trackable',
    '  extend ActiveSupport::Concern',
    '  included do',
    '    after_create :track_creation',
    '  end',
    '  def track_creation; end',
    'end',
  ],
  'app/models/user.rb': [
    'class User < ApplicationRecord',
    '  include Trackable',
    '  validates :email, presence: true, if: :email_required?',
    '  validate :email_domain_allowed',
    '  before_save :normalize_email, :downcase_name',
    '  after_commit :sync_to_crm, on: :create',
    '',
    '  private',
    '',
    '  def normalize_email; end',
    '  def downcase_name; end',
    '  def email_domain_allowed; end',
    '  def sync_to_crm; end',
    '  def email_required?; end',
    'end',
  ],
};

const sym = (id, path, kind, qualifiedName, startLine, endLine, visibility = null, parentId = null) => ({
  id,
  path,
  language: 'ruby',
  kind,
  name: qualifiedName.split(/::|#|\./).pop(),
  qualifiedName,
  parentId,
  startLine,
  endLine,
  visibility,
  typeText: null,
});

const AC = 'app/controllers/application_controller.rb';
const UC = 'app/controllers/users_controller.rb';
const PC = 'app/controllers/public_controller.rb';
const AR = 'app/models/application_record.rb';
const TR = 'app/models/concerns/trackable.rb';
const UM = 'app/models/user.rb';

const SYMBOLS = [
  sym(1, AC, 'class', 'ApplicationController', 1, 9),
  sym(2, AC, 'method', 'ApplicationController#authenticate', 7, 7, 'private', 1),
  sym(3, AC, 'method', 'ApplicationController#log_request', 8, 8, 'private', 1),
  sym(10, UC, 'class', 'UsersController', 1, 15),
  sym(11, UC, 'method', 'UsersController#index', 6, 6, 'public', 10),
  sym(12, UC, 'method', 'UsersController#show', 7, 7, 'public', 10),
  sym(13, UC, 'method', 'UsersController#edit', 8, 8, 'public', 10),
  sym(14, UC, 'method', 'UsersController#health', 9, 9, 'public', 10),
  sym(15, UC, 'method', 'UsersController#load_user', 13, 13, 'private', 10),
  sym(16, UC, 'method', 'UsersController#wrap', 14, 14, 'private', 10),
  sym(20, PC, 'class', 'PublicController', 1, 4),
  sym(21, PC, 'method', 'PublicController#home', 3, 3, 'public', 20),
  sym(30, AR, 'class', 'ApplicationRecord', 1, 3),
  sym(40, TR, 'module', 'Trackable', 1, 7),
  sym(41, TR, 'method', 'Trackable#track_creation', 6, 6, 'public', 40),
  sym(50, UM, 'class', 'User', 1, 15),
  sym(51, UM, 'method', 'User#normalize_email', 10, 10, 'private', 50),
  sym(52, UM, 'method', 'User#downcase_name', 11, 11, 'private', 50),
  sym(53, UM, 'method', 'User#email_domain_allowed', 12, 12, 'private', 50),
  sym(54, UM, 'method', 'User#sync_to_crm', 13, 13, 'private', 50),
  sym(55, UM, 'method', 'User#email_required?', 14, 14, 'private', 50),
];
const TYPE_EDGES = [
  { fromSymbolId: 10, toSymbolId: 1, kind: 'extends' },
  { fromSymbolId: 20, toSymbolId: 1, kind: 'extends' },
  { fromSymbolId: 50, toSymbolId: 30, kind: 'extends' },
  { fromSymbolId: 50, toSymbolId: 40, kind: 'implements' },
];
const RAILS_APP = { root: '', via: ['application_rb'], autoloadLib: false, autoloadPaths: [] };

function edgesFor({ apps = [RAILS_APP], prefix = '' } = {}) {
  const symbols = SYMBOLS.map((s) => ({ ...s, path: prefix + s.path }));
  const text = new Map(Object.entries(FILES).map(([p, lines]) => [prefix + p, `${lines.join('\n')}\n`]));
  const blobs = new Map([...text.keys()].map((p) => [p, `blob:${p}`]));
  const ctx = createCallContext({ symbols, typeEdges: TYPE_EDGES, blobs, textOf: (p) => text.get(p) ?? null });
  return railsCallbackEdges(ctx, { symbols, typeEdges: TYPE_EDGES, apps, textOf: (p) => text.get(p) ?? null });
}
const pairs = (edges, resolution) =>
  edges
    .filter((e) => e.resolution === resolution)
    .map((e) => `${e.fromSymbolId}->${e.toSymbolId}`)
    .sort();
const edgeOf = (edges, from, to) => edges.find((e) => e.fromSymbolId === from && e.toSymbolId === to);

describe('parseRailsCallbacks', () => {
  it('reads symbol arguments with only: / except: in their written forms', () => {
    const text = [
      'class C < ApplicationController',
      '  before_action :a, :b, only: %i[show edit] # comment :x',
      '  after_action(:c, except: [:index, "new"])',
      '  around_action :d, :only => :show',
      '  skip_before_action :a, except: %w[show]',
      '  before_action :e,',
      '    only: [:create,',
      '           :update]',
      '  before_action { |c| c.f }',
      '  before_action -> { g }',
      '  def show; end',
      'end',
    ].join('\n');
    const d = parseRailsCallbacks(text);
    expect(d.map((x) => [x.line, x.macro, x.methods, x.only, x.except])).toEqual([
      [2, 'before_action', ['a', 'b'], ['show', 'edit'], null],
      [3, 'after_action', ['c'], null, ['index', 'new']],
      [4, 'around_action', ['d'], ['show'], null],
      [5, 'skip_before_action', ['a'], null, ['show']],
      [6, 'before_action', ['e'], ['create', 'update'], null],
      [9, 'before_action', [], null, null],
      [10, 'before_action', [], null, null],
    ]);
  });

  it('reads model callbacks, validations and if: / unless: conditions', () => {
    const d = parseRailsCallbacks(FILES['app/models/user.rb'].join('\n'));
    expect(d.map((x) => [x.line, x.macro, x.methods, x.conditions])).toEqual([
      [3, 'validates', [], ['email_required?']],
      [4, 'validate', ['email_domain_allowed'], []],
      [5, 'before_save', ['normalize_email', 'downcase_name'], []],
      [6, 'after_commit', ['sync_to_crm'], []],
    ]);
  });
});

describe('controller callback edges', () => {
  it('are weak edges from every action a callback applies to, inherited ones included', () => {
    const edges = edgesFor();
    expect(pairs(edges, 'callback')).toEqual(
      [
        // index: authenticate skipped (only: :index), load_user only show/edit, wrap except index
        '11->3',
        // show and edit: everything
        '12->2', '12->3', '12->15', '12->16',
        '13->2', '13->3', '13->15', '13->16',
        // health: log_request except: :health, load_user only show/edit
        '14->2', '14->16',
        // PublicController#home: authenticate skipped entirely
        '21->3',
      ].sort(),
    );
    expect(FRAMEWORK_RESOLUTIONS).toEqual(['callback', 'lifecycle']);
    for (const r of FRAMEWORK_RESOLUTIONS) expect(STRONG_RESOLUTIONS.has(r)).toBe(false);
  });

  it('records the callback as written in via, with the files of both ends', () => {
    const edges = edgesFor();
    expect(edgeOf(edges, 12, 2)).toMatchObject({ via: 'before_action :authenticate', fromPath: UC, toPath: AC, callCount: 1, resolution: 'callback' });
    expect(edgeOf(edges, 12, 15)).toMatchObject({ via: 'before_action :load_user', fromPath: UC, toPath: UC, line: 2 });
    expect(edgeOf(edges, 12, 16).via).toBe('around_action :wrap');
    expect(edgeOf(edges, 21, 3).via).toBe('after_action :log_request');
  });
});

describe('model lifecycle edges', () => {
  it('are weak edges from the model class (<lifecycle>) to callback and validation methods, concerns included', () => {
    const edges = edgesFor();
    expect(pairs(edges, 'lifecycle')).toEqual(['50->41', '50->51', '50->52', '50->53', '50->54', '50->55']);
    expect(edgeOf(edges, 50, 51)).toMatchObject({ via: 'before_save :normalize_email', fromPath: UM, toPath: UM });
    expect(edgeOf(edges, 50, 53).via).toBe('validate :email_domain_allowed');
    expect(edgeOf(edges, 50, 41)).toMatchObject({ via: 'after_create :track_creation', toPath: TR });
    expect(edgeOf(edges, 50, 55).via).toBe('validates if: :email_required?');
  });
});

describe('Rails app roots', () => {
  it('adds no edges outside a detected Rails app', () => {
    expect(edgesFor({ apps: [] })).toEqual([]);
    expect(edgesFor({ apps: [{ ...RAILS_APP, root: 'web' }] })).toEqual([]);
    expect(edgesFor({ apps: [{ ...RAILS_APP, root: 'web' }], prefix: 'web/' }).length).toBe(edgesFor().length);
  });
});

describe('dead code allowance', () => {
  const files = [
    { path: TR, language: 'ruby', content: 'module Trackable\n  included do\n  end\n\n  private\n\n  def track_creation; end\nend\n' },
    { path: UM, language: 'ruby', content: 'class User < ApplicationRecord\n  include Trackable\n  after_create :track_creation\nend\n' },
  ];
  const symbols = [
    { id: 1, path: TR, kind: 'module', name: 'Trackable', parentId: null, isExported: 1, visibility: null },
    { id: 2, path: TR, kind: 'method', name: 'track_creation', parentId: 1, isExported: 0, visibility: 'private' },
  ];

  it('collects the method names Rails callbacks and validations name, per app', () => {
    const namesOf = railsCallbackMethodNames({ apps: [RAILS_APP], files: Object.entries(FILES).map(([path, l]) => ({ path, content: l.join('\n') })) });
    const names = namesOf(UM);
    for (const n of ['authenticate', 'load_user', 'track_creation', 'normalize_email', 'email_domain_allowed', 'email_required?']) expect(names.has(n)).toBe(true);
    expect(railsCallbackMethodNames({ apps: [], files: [] })(UM).size).toBe(0);
  });

  it('marks a private method named only in another file’s callback as possible dynamic use', () => {
    const plain = detectDeadCode({ files, symbols });
    expect(plain).toContainEqual({ path: TR, symbolId: 2, reason: 'unused_private', possibleDynamicUse: 0 });
    const callbackNamesOf = railsCallbackMethodNames({ apps: [RAILS_APP], files });
    const flagged = detectDeadCode({ files, symbols, callbackNamesOf });
    expect(flagged).toContainEqual({ path: TR, symbolId: 2, reason: 'unused_private', possibleDynamicUse: 1 });
    expect(flagged.filter((f) => f.possibleDynamicUse === 0 && f.symbolId === 2)).toEqual([]);
  });
});

describe('call graph tooltip', () => {
  it('names the callback and uses the weak (dotted) edge style', () => {
    expect(CALL_EDGE_STYLES.callback).toBe(CALL_EDGE_STYLES.name_only);
    expect(CALL_EDGE_STYLES.lifecycle).toBe(CALL_EDGE_STYLES.name_only);
    const model = {
      type: 'call_graph',
      nodes: [
        { id: 'a', label: 'UsersController#show', kind: 'method', attrs: {} },
        { id: 'b', label: 'ApplicationController#authenticate', kind: 'method', attrs: {} },
      ],
      edges: [
        {
          id: 'calls:a->b',
          from: 'a',
          to: 'b',
          kind: 'calls',
          weight: 1,
          source: { path: AC, line: 2 },
          attrs: { resolution: 'callback', style: CALL_EDGE_STYLES.callback, callCount: 1, via: 'before_action :authenticate' },
        },
      ],
    };
    const layout = {
      kind: 'graph',
      width: 400,
      height: 36,
      nodes: { a: { x: 0, y: 0, width: 160, height: 36 }, b: { x: 200, y: 0, width: 160, height: 36 } },
      edges: { 'calls:a->b': { points: [{ x: 0, y: 18 }, { x: 200, y: 18 }] } },
    };
    const v = buildGraphView(model, layout);
    expect(v.edges[0].title).toMatch(/^before_action :authenticate · /);
    expect(v.edges[0].style).toBe('dotted');
  });
});
