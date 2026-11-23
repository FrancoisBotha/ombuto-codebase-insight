// Rails routes.rb parser, part 2 (RAILS-004, epic 31 §3 Routes, FR-185
// remainder): resources / resource with only: / except:, nesting with parent
// parameter names, member / collection blocks and on:, shallow nesting,
// concern / concerns:, draw(:name) files read with the surrounding scope, and
// mount Engine => '/x' as a route to an external label. Dynamic routes stay
// skipped and counted.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import { parseRailsRoutes } from '../../../../src/worker/parse/routes/rails.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['ruby'] });
});

/**
 * Parses `body` inside a draw block. `files` maps repo paths to the text of
 * the files draw(:name) may pull in.
 */
function parse(body, { files = {}, appRoot = '' } = {}) {
  const trees = [];
  const parseFile = (p) => {
    if (!(p in files)) return null;
    const t = grammars.parse('ruby', files[p]);
    trees.push(t);
    return t.rootNode;
  };
  const tree = grammars.parse('ruby', `Rails.application.routes.draw do\n${body}\nend\n`);
  try {
    expect(tree.rootNode.hasError).toBe(false);
    return parseRailsRoutes(tree.rootNode, { appRoot, parseFile });
  } finally {
    tree.delete();
    for (const t of trees) t.delete();
  }
}

/** Routes as 'VERB /path handler' strings. */
function routesOf(body, opts) {
  return parse(body, opts).routes.map((r) => `${r.method} ${r.path} ${r.handlerText}`);
}

/** Routes as 'VERB /path handler name' strings. */
function namedRoutesOf(body, opts) {
  return parse(body, opts).routes.map((r) => `${r.method} ${r.path} ${r.handlerText} ${r.name}`);
}

const SEVEN = [
  'GET /photos photos#index photos',
  'POST /photos photos#create photos',
  'GET /photos/new photos#new new_photo',
  'GET /photos/:id/edit photos#edit edit_photo',
  'GET /photos/:id photos#show photo',
  'PATCH /photos/:id photos#update photo',
  'PUT /photos/:id photos#update photo',
  'DELETE /photos/:id photos#destroy photo',
];

describe('resources and resource: default actions, only: and except:', () => {
  it('resources expands to the 7 default actions (update is PATCH and PUT)', () => {
    expect(namedRoutesOf('resources :photos')).toEqual(SEVEN);
  });

  it('resource expands to the 6 singular actions, with a plural controller and no :id', () => {
    expect(namedRoutesOf('resource :account')).toEqual([
      'GET /account/new accounts#new new_account',
      'GET /account/edit accounts#edit edit_account',
      'GET /account accounts#show account',
      'PATCH /account accounts#update account',
      'PUT /account accounts#update account',
      'DELETE /account accounts#destroy account',
      'POST /account accounts#create account',
    ]);
  });

  it('honours only: and except: as a symbol, a list and %i[]', () => {
    expect(routesOf('resources :photos, only: [:index, :show]')).toEqual(['GET /photos photos#index', 'GET /photos/:id photos#show']);
    expect(routesOf('resources :photos, only: %i[index show]')).toEqual(['GET /photos photos#index', 'GET /photos/:id photos#show']);
    expect(routesOf('resources :photos, only: :create')).toEqual(['POST /photos photos#create']);
    expect(routesOf('resources :photos, except: [:new, :edit, :update, :destroy, :create]')).toEqual([
      'GET /photos photos#index',
      'GET /photos/:id photos#show',
    ]);
    expect(routesOf('resource :account, except: [:destroy, :new, :edit]')).toEqual([
      'GET /account accounts#show',
      'PATCH /account accounts#update',
      'PUT /account accounts#update',
      'POST /account accounts#create',
    ]);
    expect(routesOf('resources :photos, only: []')).toEqual([]);
  });

  it('reads several names in one call, controller:, path:, as:, param: and module:', () => {
    expect(routesOf('resources :photos, :videos, only: :index')).toEqual(['GET /photos photos#index', 'GET /videos videos#index']);
    expect(routesOf('resources :photos, controller: "images", only: :show')).toEqual(['GET /photos/:id images#show']);
    expect(routesOf('resources :photos, path: "pics", only: :show')).toEqual(['GET /pics/:id photos#show']);
    expect(namedRoutesOf('resources :photos, as: "images", only: [:index, :show]')).toEqual([
      'GET /photos photos#index images',
      'GET /photos/:id photos#show image',
    ]);
    expect(routesOf('resources :photos, param: :slug, only: :show')).toEqual(['GET /photos/:slug photos#show']);
    expect(routesOf('resources :photos, module: "media", only: :index')).toEqual(['GET /photos media/photos#index']);
  });

  it('applies namespace and scope paths, modules and name prefixes', () => {
    expect(namedRoutesOf('namespace :admin do\n  resources :users, only: [:index, :new]\nend')).toEqual([
      'GET /admin/users admin/users#index admin_users',
      'GET /admin/users/new admin/users#new new_admin_user',
    ]);
    expect(routesOf('scope "/v2", module: "api" do\n  resource :profile, only: :show\nend')).toEqual(['GET /v2/profile api/profiles#show']);
  });

  it('singularises -ies, -ses and plain -s names', () => {
    expect(namedRoutesOf('resources :categories, only: :show')).toEqual(['GET /categories/:id categories#show category']);
    expect(namedRoutesOf('resources :addresses, only: :show')).toEqual(['GET /addresses/:id addresses#show address']);
  });
});

describe('nested resources', () => {
  it('produce parent parameter names (/users/:user_id/posts/:id)', () => {
    expect(namedRoutesOf('resources :users, only: [] do\n  resources :posts, only: [:index, :show]\nend')).toEqual([
      'GET /users/:user_id/posts posts#index user_posts',
      'GET /users/:user_id/posts/:id posts#show user_post',
    ]);
  });

  it('nest several levels deep and under a singular resource', () => {
    expect(routesOf('resources :users, only: [] do\n  resources :posts, only: [] do\n    resources :comments, only: :show\n  end\nend')).toEqual([
      'GET /users/:user_id/posts/:post_id/comments/:id comments#show',
    ]);
    expect(namedRoutesOf('resource :account, only: [] do\n  resources :keys, only: :index\nend')).toEqual(['GET /account/keys keys#index account_keys']);
  });

  it('a custom param: names the parent parameter', () => {
    expect(routesOf('resources :users, param: :slug, only: [] do\n  resources :posts, only: :index\nend')).toEqual([
      'GET /users/:user_slug/posts posts#index',
    ]);
  });

  it('a verb in a resources block without on: is nested; in a resource block it is a member route', () => {
    expect(namedRoutesOf('resources :users, only: [] do\n  get :stats\nend')).toEqual(['GET /users/:user_id/stats users#stats user_stats']);
    expect(namedRoutesOf('resource :account, only: [] do\n  get :usage\nend')).toEqual(['GET /account/usage accounts#usage usage_account']);
  });

  it('the block routes come before the default actions', () => {
    expect(routesOf('resources :users, only: :index do\n  resources :posts, only: :index\nend')).toEqual([
      'GET /users/:user_id/posts posts#index',
      'GET /users users#index',
    ]);
  });
});

describe('member and collection', () => {
  it('member and collection blocks add routes with the right paths and names', () => {
    expect(namedRoutesOf('resources :users, only: [] do\n  member do\n    post :activate\n    get :card, to: "cards#show"\n  end\n  collection do\n    get :search\n  end\nend')).toEqual([
      'POST /users/:id/activate users#activate activate_user',
      'GET /users/:id/card cards#show card_user',
      'GET /users/search users#search search_users',
    ]);
  });

  it('on: :member, on: :collection and on: :new', () => {
    expect(namedRoutesOf('resources :photos, only: [] do\n  get :preview, on: :member\n  post :bulk, on: :collection\n  get :draft, on: :new\nend')).toEqual([
      'GET /photos/:id/preview photos#preview preview_photo',
      'POST /photos/bulk photos#bulk bulk_photos',
      'GET /photos/new/draft photos#draft draft_new_photo',
    ]);
  });

  it('member routes of a singular resource have no :id; namespaces prefix the names', () => {
    expect(routesOf('resource :account, only: [] do\n  member do\n    post :verify\n  end\nend')).toEqual(['POST /account/verify accounts#verify']);
    expect(namedRoutesOf('namespace :admin do\n  resources :users, only: [] do\n    post :ban, on: :member\n  end\nend')).toEqual([
      'POST /admin/users/:id/ban admin/users#ban ban_admin_user',
    ]);
  });

  it('member routes of nested resources keep the parent parameter', () => {
    expect(routesOf('resources :users, only: [] do\n  resources :posts, only: [] do\n    post :publish, on: :member\n  end\nend')).toEqual([
      'POST /users/:user_id/posts/:id/publish posts#publish',
    ]);
  });
});

describe('shallow nesting', () => {
  it('shallow: true gives nested collection routes and shallow member routes', () => {
    expect(namedRoutesOf('resources :projects, only: [], shallow: true do\n  resources :tasks\nend')).toEqual([
      'GET /projects/:project_id/tasks tasks#index project_tasks',
      'POST /projects/:project_id/tasks tasks#create project_tasks',
      'GET /projects/:project_id/tasks/new tasks#new new_project_task',
      'GET /tasks/:id/edit tasks#edit edit_task',
      'GET /tasks/:id tasks#show task',
      'PATCH /tasks/:id tasks#update task',
      'PUT /tasks/:id tasks#update task',
      'DELETE /tasks/:id tasks#destroy task',
    ]);
  });

  it('a shallow do … end block works the same, and member blocks are shallow too', () => {
    expect(routesOf('shallow do\n  resources :projects, only: [] do\n    resources :tasks, only: [:index, :show] do\n      post :done, on: :member\n    end\n  end\nend')).toEqual([
      'POST /tasks/:id/done tasks#done',
      'GET /projects/:project_id/tasks tasks#index',
      'GET /tasks/:id tasks#show',
    ]);
  });

  it('shallow member routes keep the namespace path, module and name prefix', () => {
    expect(namedRoutesOf('namespace :admin do\n  resources :projects, only: [], shallow: true do\n    resources :tasks, only: [:index, :show]\n  end\nend')).toEqual([
      'GET /admin/projects/:project_id/tasks admin/tasks#index admin_project_tasks',
      'GET /admin/tasks/:id admin/tasks#show admin_task',
    ]);
  });

  it('deeper shallow nesting keeps only the immediate parent', () => {
    expect(routesOf('resources :a, only: [], shallow: true do\n  resources :bs, only: [] do\n    resources :cs, only: [:index, :show]\n  end\nend')).toEqual([
      'GET /bs/:b_id/cs cs#index',
      'GET /cs/:id cs#show',
    ]);
  });
});

describe('concern and concerns', () => {
  it('concerns: expands the concern inside the resource, where it is used', () => {
    expect(namedRoutesOf('concern :commentable do\n  resources :comments, only: :index\nend\nresources :articles, only: :index, concerns: :commentable')).toEqual([
      'GET /articles/:article_id/comments comments#index article_comments',
      'GET /articles articles#index articles',
    ]);
  });

  it('expands a list of concerns, a concerns call inside a block, and the same concern twice', () => {
    const src = [
      'concern :commentable do',
      '  resources :comments, only: :index',
      'end',
      'concern :archivable do',
      '  post :archive, on: :member',
      'end',
      'resources :posts, only: [], concerns: [:commentable, :archivable]',
      'resources :pages, only: [] do',
      '  concerns :commentable',
      'end',
    ].join('\n');
    expect(routesOf(src)).toEqual([
      'GET /posts/:post_id/comments comments#index',
      'POST /posts/:id/archive posts#archive',
      'GET /pages/:page_id/comments comments#index',
    ]);
  });

  it('a concern on its own declares no routes', () => {
    expect(parse('concern :commentable do\n  resources :comments\nend')).toEqual({ routes: [], skipped: [] });
  });
});

describe('draw(:name)', () => {
  const files = {
    'config/routes/billing.rb': 'get "billing", to: "billing#show"\nresources :invoices, only: [:index, :show]\n',
    'config/routes/admin/reports.rb': 'get "reports", to: "reports#index"\n',
    'apps/shop/config/routes/billing.rb': 'get "shop_billing", to: "billing#show"\n',
  };

  it('pulls in config/routes/<name>.rb with the surrounding scope', () => {
    expect(routesOf('draw :billing', { files })).toEqual([
      'GET /billing billing#show',
      'GET /invoices invoices#index',
      'GET /invoices/:id invoices#show',
    ]);
    expect(namedRoutesOf('namespace :admin do\n  draw(:billing)\nend', { files })).toEqual([
      'GET /admin/billing admin/billing#show admin_billing',
      'GET /admin/invoices admin/invoices#index admin_invoices',
      'GET /admin/invoices/:id admin/invoices#show admin_invoice',
    ]);
    expect(routesOf('draw "admin/reports"', { files })).toEqual(['GET /reports reports#index']);
  });

  it('reads the draw file of the routes file\'s own app root', () => {
    expect(routesOf('draw :billing', { files, appRoot: 'apps/shop' })).toEqual(['GET /shop_billing billing#show']);
  });

  it('gives drawn routes the line of the draw call', () => {
    expect(parse('get "a", to: "a#b"\ndraw :billing', { files }).routes.map((r) => r.line)).toEqual([2, 3, 3, 3]);
  });

  it('counts a missing draw file and a computed name as skipped; a draw cycle stops', () => {
    expect(parse('draw :missing', { files }).skipped.map((s) => s.reason)).toEqual(['unreadable']);
    expect(parse('draw name', { files }).skipped.map((s) => s.reason)).toEqual(['variable']);
    const loop = { 'config/routes/a.rb': 'get "a", to: "a#a"\ndraw :a\n' };
    expect(routesOf('draw :a', { files: loop })).toEqual(['GET /a a#a']);
  });
});

describe('mount', () => {
  it('mount Engine => "/x" and at: give an ALL route to the engine label', () => {
    expect(namedRoutesOf('mount ReportsEngine::Engine => "/reports"')).toEqual(['ALL /reports ReportsEngine::Engine reports_engine']);
    expect(namedRoutesOf('mount Sidekiq::Web, at: "/sidekiq"')).toEqual(['ALL /sidekiq Sidekiq::Web sidekiq_web']);
    expect(namedRoutesOf('mount ActionCable.server => "/cable", as: :cable')).toEqual(['ALL /cable ActionCable.server cable']);
  });

  it('applies the scope path and counts a computed mount point as skipped', () => {
    expect(routesOf('namespace :admin do\n  mount Blazer::Engine, at: "blazer"\nend')).toEqual(['ALL /admin/blazer Blazer::Engine']);
    expect(parse('mount Blazer::Engine, at: path').skipped.map((s) => s.reason)).toEqual(['variable']);
  });
});

describe('dynamic routes stay skipped and counted', () => {
  it('counts resources under loops, conditionals and with computed values', () => {
    const src = [
      '%w[a b].each do |r|',
      '  resources r',
      'end',
      'if ENV["X"]',
      '  resources :beta',
      'end',
      'resources :photos, only: actions',
      'resources :users, only: [] do',
      '  [1, 2].each { |v| get "v#{v}", to: "users#v" }',
      '  resource :profile if Rails.env.development?',
      'end',
    ].join('\n');
    const { routes, skipped } = parse(src);
    expect(routes).toEqual([]);
    expect(skipped.map((s) => [s.reason, s.line])).toEqual([
      ['loop', 3],
      ['conditional', 6],
      ['variable', 8],
      ['loop', 10],
      ['conditional', 11],
    ]);
  });
});

describe('parseSource reads draw files through readFile', () => {
  it('passes readFile on to the Rails rule', () => {
    const text = 'Rails.application.routes.draw do\n  draw :billing\nend\n';
    const files = { 'config/routes/billing.rb': 'get "billing", to: "billing#show"\n' };
    const out = parseSource({
      language: 'ruby',
      text,
      paths: ['config/routes.rb'],
      railsAppRoots: [''],
      readFile: (p) => files[p] ?? null,
      grammars,
    });
    expect(out.status).toBe('parsed');
    expect(out.routes.map((r) => `${r.method} ${r.path} ${r.handlerText} ${r.line}`)).toEqual(['GET /billing billing#show 2']);
  });
});
