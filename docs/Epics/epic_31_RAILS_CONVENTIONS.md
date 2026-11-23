# Epic 31: Rails Conventions (Autoloading, Routes and Framework Callbacks)

Status: TICKETS
Owner: human
Created: 2026-11-22
Last Updated: 2026-11-22
Depends On: epic_30_RUBY_LANGUAGE_SUPPORT, epic_19_CALL_GRAPH_AND_REQUEST_FLOW, epic_27_FLOW_REACH_AND_CHOKEPOINTS

---

## 1. Purpose
After epic 30, Insight parses Ruby, but a Rails app still looks mostly
disconnected, because Rails wires code together by convention rather than
by `require`:
- **Autoloading (Zeitwerk).** `User` in a controller *is*
  `app/models/user.rb`. There's no `require`, so there's no import edge,
  and the Architecture graph of a Rails app is nearly empty.
- **Routes.** `config/routes.rb` maps URLs to `controller#action`. Without
  them, controller actions aren't entry points. Flow reach, chokepoints and
  high-confidence security findings (epic 29) don't work, and every action
  looks like an uncalled public method.
- **The framework calls user code.** Callbacks (`before_action
  :authenticate`), validations, jobs, mailers and channels are invoked by
  Rails. Without modelling them, the call graph misses their edges, and
  dead-code and reach results are wrong.

This epic teaches Insight those conventions for Rails apps only (§3
detection).

**Working increment:** On a Rails app:
- Architecture shows `app/controllers` → `app/models` → `app/services`
  edges from constant references.
- Request flows and flow reach start from routes such as
  `GET /users/:id → UsersController#show`, including its `before_action`
  callbacks from `ApplicationController`.
- `UsersController#show` is reached by 1 route and not flagged as dead
  code.
- A `UserMailer` method and a `ReportJob#perform` are entry points.
- Epic 29's Ruby rules can rate `params` flowing into a route-reached
  action as high confidence.

## 2. User Story
As a user analysing a Rails application,
I want Insight to follow Rails' autoloading, routes and callbacks,
So that structure, flows, dead code and security findings reflect how the
app actually runs.

## 3. Scope
- **In Scope:**
  - **Rails detection.** A repo or sub-folder is a Rails app when its
    `Gemfile.lock` lists `railties`, or it has `config/application.rb`
    with `Rails::Application`. The Rails rules apply only inside detected
    app roots, so monorepos with several apps work. The Indexing screen
    notes "Rails app detected at <root>".
  - **Constant references (extraction).** The Ruby spec (epic 30) records
    constant references:
    - bare constants (`User`);
    - scoped constants (`Admin::UsersController`, `::Foo`);
    - superclass and mixin names;
    - the nesting they appear in.

    **Decision in the first ticket:** write them to `raw_import` with
    `kind = 'constant'` and the specifier as written (preferred; comment
    update only), or add a `raw_constant_ref` table. The lexical nesting
    needs a home in either case, for example a JSON column on the new
    table, or `imported_names` repurposed for `kind = 'constant'`. Record
    the choice in `Schema.ddl`.
  - **Zeitwerk resolution (Transform).**
    - Autoload roots, per app: `app/*` (every immediate subfolder,
      including `app/models/concerns` and `app/controllers/concerns`), plus
      `lib` when `config.autoload_lib` / `autoload_paths` is literal in
      `config/application.rb`.
    - Map `Admin::UsersController` → `admin/users_controller.rb` under any
      root, using Zeitwerk's default inflection (camel case → snake case).
      Acronyms come from a literal `inflect.acronym "API"` in
      `config/initializers/inflections.rb`.
    - Lexical lookup: inside `module Admin`, `User` tries `Admin::User`
      first, then `User`.
    - Resolved references become `metric_import_edge` rows. Unresolved
      ones are dropped as external (gems and stdlib).
  - **Routes** (`src/worker/parse/routes/rails.js`, `framework = 'rails'`
    in `raw_route`), from `config/routes.rb` and files it pulls in with
    `draw(:name)` (`config/routes/*.rb`):
    - `get` / `post` / `put` / `patch` / `delete` / `match … via:`, with
      `to:` / `'ctrl#action'` / `=> 'ctrl#action'`;
    - `root`;
    - `resources` / `resource`: the 7 / 6 default actions, `only:` /
      `except:`, nesting with parameter names (`:user_id`), `member` and
      `collection` blocks, `shallow: true`;
    - `namespace` (path, controller module and name prefix), and `scope`
      with `path:` / `module:` / `as:`;
    - `concern` / `concerns:`;
    - `mount Engine => '/x'` as a route to an external label.

    Dynamic routes (loops, variables, conditionals on ENV) are skipped and
    counted. `handler_text` is `admin/users#index`, and `handler_symbol_id`
    stays NULL because the handler is in another file.
  - **Route handler resolution (Transform).** `controller#action` resolves
    to the controller class's method through Zeitwerk naming
    (`admin/users` → `Admin::UsersController` →
    `app/controllers/admin/users_controller.rb`). If the action isn't
    defined, an inherited method in a repo superclass counts. These
    resolved routes are `http_route` entry points in
    `metric_entry_point`, with the handler's path and symbol. Request flow
    diagrams (epic 19) and flow reach (epic 27) use them.
  - **Framework-invoked methods.**
    - **Controller callbacks:** `before_action` / `after_action` /
      `around_action` / `skip_before_action` with a symbol (and `only:` /
      `except:`), declared in the controller or its repo superclasses.
      Each becomes a weak call edge from every action it applies to, to
      the callback method. Reach flows through authentication and loading
      callbacks.
    - **Model callbacks and validations** (`before_save :x`,
      `validate :y`, `after_commit :z`): weak call edges from a
      synthetic per-model `<lifecycle>` node, and never reported as dead
      code.
    - **Entry points** (epic 27 kinds):
      - `ApplicationJob` / `ActiveJob::Base` / `Sidekiq::Job`
        (`Sidekiq::Worker`) `perform` → `job` (`active_job`, `sidekiq`);
      - `ActionMailer::Base` subclass public methods → `event`
        (`action_mailer`);
      - `ApplicationCable::Channel` subclass public methods → `message`
        (`action_cable`);
      - `config/initializers/*.rb` top level → `main` (`rails_initializer`).
    - **Dead code allowances** (`possible_dynamic_use` = 1, never
      "likely dead"):
      - public controller methods;
      - `helper_method` targets and public `app/helpers` methods (called
        from views, which aren't parsed);
      - methods named in callbacks and validations;
      - `perform`;
      - mailer and channel methods;
      - `to_param` / `as_json` / `to_s`-style framework hooks (a short
        documented list).
  - **Rails test mapping:** `spec/<type>/x_spec.rb` and
    `test/<type>/x_test.rb` ↔ `app/<type>/x.rb` (models, controllers,
    jobs, mailers, services, …). Also `spec/requests/x_spec.rb` and
    `test/integration` ↔ the controller of the same resource name.
  - **Help:** the Architecture, Files and Hotspots (flow reach) help files
    explain Rails autoloading edges, routes and callbacks. Add glossary
    entries where metrics change meaning (for example, a weak callback
    edge).
- **Out of Scope:**
  - Views and templates (ERB, HAML, Slim) and partial rendering, which
    are not parsed. Helpers are covered by the dead-code allowance.
  - `ActiveRecord` associations as call or type edges (`has_many :posts`
    → `Post`). This is a good follow-up for class diagrams.
  - Runtime route introspection (`bin/rails routes`). No Ruby runtime is
    needed or used.
  - Rails engines' internal routes beyond the `mount` label.
  - Sinatra, Roda and Hanami routes.
  - Non-default Zeitwerk setups (custom inflectors, collapsed directories
    other than `concerns`, `push_dir` at runtime). They're unresolved and
    counted, never guessed.

## 4. Functional Requirements
1. FR-184: In a detected Rails app, constant references are resolved to
   files by Zeitwerk conventions:
   - autoload roots `app/*` (including concerns) and literal autoload
     paths;
   - snake-case inflection with literal acronyms;
   - lexical nesting.

   They become import edges, so Architecture, cycles and file
   dependencies cover Rails code.
2. FR-185: `config/routes.rb` (and `draw` files) are parsed into HTTP
   routes: verbs, `root`, `resources` / `resource` with
   `only`/`except`/nesting/`member`/`collection`/`shallow`, `namespace`,
   `scope`, concerns and `mount`. Each route resolves to its controller
   action, including inherited actions, and is an `http_route` entry point
   for request flows and flow reach. Dynamic routes are skipped and
   counted.
3. FR-186: Rails-invoked code is modelled:
   - controller callbacks are weak call edges from the actions they apply
     to (including those inherited from repo superclasses);
   - model callbacks and validations are lifecycle edges;
   - jobs, Sidekiq workers, mailers, channels and initializers are entry
     points;
   - framework-invoked methods are never reported as likely dead code.
4. FR-187: Rails test mapping links `spec/<type>` and `test/<type>` files
   to `app/<type>` files, and request and integration specs to their
   controller.

## 5. Non-Functional Requirements
1. NFR-062: On a Rails fixture app, the parsed routes must match at least
   95% of the rows in the fixture's recorded `bin/rails routes` output
   (verb, path and controller#action). That output is generated once and
   committed; no Ruby is needed at test time. Constant resolution must
   resolve at least 90% of in-app constant references in the fixture.
   Skipped dynamic routes and unresolved constants are counted and shown
   on Indexing.

## 6. UI/UX Notes
- Indexing shows "Rails app detected at `<root>` · N routes (M skipped as
  dynamic) · K constants unresolved".
- In request flows and flow reach, Rails routes use the existing route
  label format (`GET /users/:id`). The handler shows as
  `UsersController#show`.
- Weak callback edges use the existing weak-edge style in the call graph.
  The tooltip names the callback ("before_action :authenticate").

## 7. Data Model Impact
`Schema.ddl` updates in the tickets that start writing them:
- `raw_import.kind` += `constant` (or a new `raw_constant_ref` table, if
  the first ticket chooses that; layer rules hold either way).
- `raw_route.framework` += `rails`.
- `raw_entry_point.rule` += `active_job` | `sidekiq` | `action_mailer` |
  `action_cable` | `rails_initializer`.
- Edge-kind comment for weak callback and lifecycle edges on
  `metric_call_edge`, if a kind column exists (otherwise the existing weak
  flag).
- Rails detection result: a small per-commit record (app roots, route,
  skip and unresolved counts) for Indexing. Either a `metric_` table
  (`metric_rails_app`) or `pipeline_run` details; decide in the routes
  ticket.

## 8. Integration Impact
- `src/worker/parse/languages/ruby.js`: constant references with nesting.
- `src/worker/parse/routes/rails.js` and `routes/index.js`.
- `src/worker/parse/entryPoints/ruby.js`: Rails kinds.
- `src/worker/transform/imports/ruby.js`: the Zeitwerk resolver
  (`rubyConstants.js`).
- Transform route-handler resolution feeding `metric_entry_point`, and
  `callEdges.js` (callback and lifecycle edges).
- `deadCode.js` (allowances) and `testMapping.js`.
- `IndexingView.vue` (the Rails note).
- Help files and the glossary.

## 9. Acceptance Criteria
- [ ] The application builds and runs. On a Rails fixture app and one real
      open-source Rails app:
      - Architecture shows controller → model → service edges;
      - request flows start from routes;
      - flow reach counts routes per file.
- [ ] NFR-062: route parity with the recorded `rails routes` output is at
      least 95%, and constant resolution at least 90%, on the fixture.
- [ ] `before_action` callbacks, including ones inherited from
      `ApplicationController`, appear as weak edges from actions, and
      flow reach passes through them.
- [ ] Controller actions, helpers, callbacks, `perform` and mailer
      methods are not "likely dead".
- [ ] Jobs, Sidekiq workers, mailers, channels and initializers appear as
      entry points.
- [ ] `npx vitest run tests/unit/schema.test.js` and `npx vitest run`
      pass.

## 10. Risks & Unknowns
- **The route DSL is Ruby code.** Real `routes.rb` files use loops,
  constraints, lambdas and conditionals. Cover the static DSL, count what's
  skipped, and test against recorded `rails routes` output rather than
  guessing.
- **Zeitwerk edge cases.** Custom inflections, collapsed dirs and
  namespaces defined only implicitly by folders. Resolve the defaults
  well and count the rest. Never create an edge on a guess.
- **Edge inflation.** Constant references in every file could make the
  module graph dense. The resolver must use the same per-file-pair
  `import_count` as other languages, so the existing graph filters still
  work.
- **Shared Ruby spec.** Epic 30's spec gains constant references. Keep
  them off the import graph for non-Rails Ruby repos unless a Zeitwerk
  `lib` loader is detected (gems using `Zeitwerk::Loader.for_gem`; that
  case could be a small follow-up).

## 11. Dependencies
- epic_30_RUBY_LANGUAGE_SUPPORT: grammar, symbols, calls, imports and
  entry points for Ruby.
- epic_19_CALL_GRAPH_AND_REQUEST_FLOW: routes, call edges and request
  flows.
- epic_27_FLOW_REACH_AND_CHOKEPOINTS: entry point kinds, weak edges and
  reach.
- **Unblocks:** epic_29 FR-178 route-reach evidence for Ruby (high
  confidence through routes).

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- data_model: docs/Data Model/Schema.ddl
- epic: epic_31_RAILS_CONVENTIONS.md
- external: Rails routing guide; Zeitwerk README (file-name conventions)

## 13. Implementation Notes
Suggested split:
1. Rails app detection and constant-reference extraction, including the
   `raw_import` versus new-table decision.
2. Zeitwerk resolver (roots, inflection, acronyms, nesting) into
   `metric_import_edge`, with resolver unit tests.
3. Rails fixture app with recorded `bin/rails routes` output (test
   asset).
4. `routes.rb` parser, part 1: verbs, `root`, `namespace`, `scope`, `to:`.
5. `routes.rb` parser, part 2: `resources` / `resource`, nesting,
   `member` / `collection`, `shallow`, concerns, `draw`, `mount`, and the
   NFR-062 parity test.
6. Route handler resolution to controller actions (including inherited)
   into `metric_entry_point`.
7. Controller callbacks and model lifecycle edges in `callEdges.js`.
8. Rails entry points (jobs, Sidekiq, mailers, channels, initializers)
   and dead-code allowances.
9. Rails test mapping.
10. Indexing note and the help and glossary updates.
11. Closeout: real Rails app check, NFR-062 numbers, code map
    regeneration.
