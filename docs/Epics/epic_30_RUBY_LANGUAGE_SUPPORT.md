# Epic 30: Ruby Language Support (Core)

Status: TICKETS
Owner: human
Created: 2026-11-22
Last Updated: 2026-11-22
Depends On: epic_02_FUNCTION_COMPLEXITY, epic_06_MODULE_STRUCTURE, epic_07_CODE_QUALITY, epic_08_DEPENDENCY_HEALTH, epic_17_COMPUTED_DIAGRAMS, epic_19_CALL_GRAPH_AND_REQUEST_FLOW, epic_27_FLOW_REACH_AND_CHOKEPOINTS

---

## 1. Purpose
Insight recognises Ruby files: `.rb`, `Gemfile`, `Rakefile` and
`Vagrantfile` map to `ruby` in `src/shared/files/languageByExtension.js`.
But Ruby has no grammar and no extraction spec, so every Ruby blob stays
`parse_status = skipped`. On a Ruby repo, every code screen except churn,
ownership, blame and secrets is empty:
- Complexity;
- Size & Inventory symbol counts;
- Architecture;
- the call graph;
- Code Quality;
- Dependencies;
- class diagrams;
- flow reach.

This epic makes **plain Ruby** a first-class language, on the same path as
Java, C#, Go and Rust (FNCPX-002, MODST-002, CALLG-002, CDIAG-004). Rails
conventions such as constant autoloading, `routes.rb` and callbacks follow
in epic 31, which builds on this one. Ruby security rules (epic 29,
FR-178, SECF-013) can start when this epic is done.

**Working increment:** On a plain Ruby gem repo (for example one with
`lib/`, `spec/`, `bin/`, a gemspec and a `Gemfile.lock`):
- Complexity lists methods with cognitive complexity.
- Architecture shows modules linked by `require_relative` edges.
- The call graph shows method-to-method calls.
- Code Quality shows TODOs, smells and untested files mapped to RSpec
  specs.
- Dependencies lists gems with OSV advisories.
- Class diagrams show superclasses and mixins.
- `bin/` executables and Rake tasks are entry points.

## 2. User Story
As a user analysing a Ruby codebase,
I want Insight to understand Ruby code the way it understands the other
languages,
So that complexity, structure, quality, dependencies and flow work on my
repository.

## 3. Scope
- **In Scope:**
  - **Grammar.**
    - Vendor `tree-sitter-ruby` (MIT) through `scripts/vendor-grammars.mjs`,
      then `npm run vendor:grammars`. Record source, version and sha256 in
      `grammars.json`, and add the licence file.
    - If the npm package doesn't ship a `.wasm` that loads in
      web-tree-sitter 0.27, build it from source with tree-sitter-cli, as
      for SQL.
    - Extend `tests/unit/grammars.smoke.test.js`.
    - Never `npm install` the grammar package (CLAUDE.md).
  - **Extraction spec** (`src/worker/parse/languages/ruby.js`, registered in
    `EXTRACTORS`):
    - **Symbols:** `class` (including `class << self`), `module`,
      instance methods (`def x`), singleton methods (`def self.x`,
      methods inside `class << self`), and constants (`FOO = …`).
    - **Qualified names:** follow nesting (`Admin::UsersController#index`,
      `Billing::Invoice.build`). A class reopened in several files gives
      one symbol per file.
    - **Functions:** methods, plus `define_method` blocks with a literal
      name. Lambdas and procs assigned to a constant are counted as
      functions. Other blocks belong to their enclosing method.
    - **Cognitive complexity** for Ruby:
      - `if` / `unless` / `while` / `until` / `case`-`when` / `case`-`in`;
      - modifier forms (`x if y`);
      - ternaries;
      - `rescue` clauses;
      - `&&` / `||` / `and` / `or` sequences;
      - nesting through blocks, as for JS callbacks.
    - **Visibility:** `private`, `protected` and `public`, as sections and
      as `private :x` / `private def x`. Ruby has no export keyword, so
      `is_exported` = public methods and top-level classes and modules.
    - **Documentation** (`has_doc`): a contiguous `#` comment block, or a
      YARD block, directly above the definition.
  - **Imports** (`src/worker/parse/imports/ruby.js` and
    `src/worker/transform/imports/ruby.js`):
    - `require_relative` resolves against the file's folder.
    - `require` / `load` resolve against `lib/` and the repo root, then
      gemspec `require_paths`. Anything else is an external gem (the
      specifier is kept, with no edge).
    - The `raw_import.kind` values `require_relative` and `load` are added
      to the `Schema.ddl` comment.
  - **Calls** (`raw_call`):
    - method calls with and without parentheses or a receiver;
    - safe navigation (`a&.b`);
    - `super`;
    - `send` / `public_send` / `__send__` with a literal symbol or string
      as the callee name;
    - `Foo.new` as a call to `Foo#initialize`.

    Call resolution in Transform (`callEdges.js`) follows the existing
    per-language rules:
    - `self` / implicit receiver → the same class and its ancestors in the
      repo;
    - `Const.method` → that constant's singleton method;
    - unknown receivers → external or unresolved.
  - **Class members and type references** (CDIAG-004 path):
    - superclass (`< Base`);
    - `include` / `extend` / `prepend` as type references (mixin edges);
    - `attr_reader` / `attr_writer` / `attr_accessor` as fields;
    - methods as members.

    These feed `metric_type_edge` and the class and module API diagrams.
  - **Comments and the smell lexer:**
    - `#` line comments, `=begin … =end`, string forms (`'…'`, `"…"` with
      `#{}`, `%q %Q %w %i %()`, heredocs `<<~ID` / `<<-ID`), and
      `__END__`.
    - TODO extraction and `maskSource` work for Ruby.
  - **Smells** (`smells.js`, a Ruby rule set):
    - `rescue Exception`;
    - a bare `rescue` that swallows the error (empty body or only `nil`);
    - `eval` / `instance_eval` with a string;
    - global variables (`$x`, excluding the standard `$stdout`, `$stderr`
      and `$PROGRAM_NAME`…);
    - `method_missing` without `respond_to_missing?`;
    - `# rubocop:disable` directives, counted the way TS
      `@ts-ignore`-style suppressions are.
  - **Dead code:** unused private methods and unimported files only. A
    public method with no caller is **not** reported: Ruby dispatch is too
    dynamic.
  - **Test mapping** (`testMapping.js`):
    - RSpec: `spec/**/*_spec.rb` ↔ `lib/**/x.rb` / `app/**/x.rb` by path
      and name.
    - Minitest: `test/**/*_test.rb` and `test_*.rb`.
    - Also `require_relative` from test files.
    - Test functions: `it` / `specify` / `test "…"` / `def test_*`, as
      test entry points.
  - **Entry points** (`src/worker/parse/entryPoints/ruby.js`, epic 27):
    - `if __FILE__ == $0` / `$PROGRAM_NAME` blocks (`ruby_main`);
    - executables under `bin/` and `exe/`, and gemspec `executables`
      (`ruby_bin`);
    - Rake tasks (`task :name`, `namespace`) in `Rakefile` and
      `**/*.rake`, as `cli_command` (`rake_task`);
    - Thor commands (`desc` + public method in a `Thor` subclass), as
      `cli_command` (`thor`).
  - **Dependencies:**
    - A `Gemfile.lock` parser in `src/worker/deps/lockfiles/gemfileLock.js`
      covering the `GEM` / `GIT` / `PATH` sections, `specs`,
      `DEPENDENCIES` (direct versus transitive) and `PLATFORMS`.
    - `ecosystem = 'rubygems'` in `raw_lockfile`, with a `Schema.ddl`
      comment update.
    - OSV queries with ecosystem `RubyGems`.
    - A registry client for rubygems.org (latest version, licences, yanked
      status). It runs only when online lookups are on, through the
      existing lookup client.
  - **Extractor version bump** (CDIAG-001), so Ruby repos are re-extracted.
  - **UI and help:**
    - `codeLanguage.js`: Ruby label, colour and `mdi-language-ruby` icon.
      Inventory's language units count Ruby methods.
    - Help screens that list supported languages (Complexity,
      Architecture, Code Quality, Dependencies, Diagrams) and their
      glossary entries mention Ruby (CLAUDE.md help rule).
- **Out of Scope:**
  - Rails conventions: Zeitwerk constant resolution, `routes.rb`,
    callbacks, jobs, mailers and controller actions (epic 31).
  - ERB, HAML and Slim templates; RBS and Sorbet type signatures.
  - Metaprogramming beyond literal `define_method` and `send` (no
    `method_missing` dispatch inference, no `class_eval` strings).
  - State machines (AASM) and status assignments (epic 20).
  - Ruby routes for Sinatra, Roda or Hanami; consider them after epic 31.
  - Semantic retrieval chunking changes. The symbol-based chunker picks up
    Ruby symbols automatically; check this, but don't tune it.

## 4. Functional Requirements
1. FR-179: Ruby files are parsed. Classes, modules, instance and singleton
   methods and constants are extracted with nested qualified names,
   visibility and documentation. Methods have cognitive complexity and
   appear in Size & Inventory, Complexity, Hotspots and the Files metrics.
2. FR-180: Ruby `require_relative`, `require` and `load` are resolved to
   repo files (relative, `lib/`, gemspec `require_paths`), so Architecture,
   cycles and the Files dependency tab cover Ruby. Gem requires are kept as
   external.
3. FR-181: Ruby call sites are extracted and resolved, including
   paren-less and receiverless calls, safe navigation, `super`, `Foo.new`
   and literal `send`. Superclasses, mixins (`include` / `extend` /
   `prepend`) and `attr_*` fields feed class and API diagrams, the call
   graph and request flows.
4. FR-182: Code Quality covers Ruby:
   - TODOs, with Ruby comment and string syntax;
   - Ruby smells: `rescue Exception`, swallowed rescue, string `eval`,
     globals, `method_missing` without `respond_to_missing?`, and
     `rubocop:disable`;
   - unused private methods;
   - RSpec and Minitest test mapping.

   Ruby `main` blocks, `bin/` executables, gemspec executables, Rake tasks
   and Thor commands are entry points.
5. FR-183: `Gemfile.lock` is parsed into the Dependencies screen with
   direct and transitive gems. When online lookups are on, it gets OSV
   RubyGems advisories and the latest versions, licences and yanked
   status from rubygems.org.

## 5. Non-Functional Requirements
1. NFR-060: Ruby extraction keeps NFR-006 throughput. On a synthetic Ruby
   repo of about 100k lines, Extract files runs at no less than half the
   lines/s of the existing languages, measured with
   `scripts/bench-extract.mjs`. The grammar adds no more than 15 ms to
   grammar loading. A Ruby file the grammar can't parse is
   `parse_status = error` and never fails the run.
2. NFR-061: Ruby fixtures cover the tricky syntax:
   - paren-less calls;
   - heredocs (including two on one line);
   - `%w` / `%i` literals;
   - `class << self`;
   - reopened classes;
   - modifier `if` / `unless`;
   - `define_method`;
   - `&.`;
   - `rescue` / `ensure` / `retry`.

   Each extractor (symbols, complexity, imports, calls, comments, smells,
   tests, entry points, lockfile) has golden tests on them.

## 6. UI/UX Notes
- Ruby colour: a red from the palette (`var(--om-tone-red-fg)`), icon
  `mdi-language-ruby`, label "Ruby".
- No new screens. Existing empty states that say a language isn't
  supported must now count Ruby as supported.

## 7. Data Model Impact
- No new tables. `Schema.ddl` comment updates only, in the ticket that
  starts writing each value:
  - `raw_import.kind` += `require_relative` | `load`;
  - `raw_entry_point.rule` += `ruby_main` | `ruby_bin` | `rake_task` |
    `thor`;
  - `raw_lockfile.ecosystem` (and the dependency tables'
    `ecosystem` comments) += `rubygems`.
- Smell rule ids for Ruby go in `metric_smell.rule_id` (no schema change).

## 8. Integration Impact
- `scripts/vendor-grammars.mjs`, `resources/grammars/`.
- `src/worker/parse/languages/ruby.js` and `index.js`.
- `src/worker/parse/imports/ruby.js` and `index.js`.
- `src/worker/transform/imports/ruby.js` and `index.js`.
- `src/worker/parse/entryPoints/ruby.js` and `index.js`.
- `src/worker/transform/callEdges.js`, `typeEdges.js`, `deadCode.js`,
  `fileMetrics.js`, `smellLexer.js`, `smells.js` and `testMapping.js`.
- `src/worker/deps/lockfiles/gemfileLock.js`,
  `deps/lookups/registries/rubygems.js`, the OSV ecosystem map, and
  `src/main/queries/dependencyQueries.js` (ecosystem label).
- `src/worker/extractVersion.js`.
- Renderer: `codeLanguage.js`, `InventoryView.vue` (language units), and
  help files.

## 9. Acceptance Criteria
- [ ] The application builds and runs. A plain Ruby gem fixture and one
      real open-source gem repo show non-empty Complexity, Architecture,
      the call graph, Code Quality, Dependencies, class diagrams and flow
      reach.
- [ ] `grammars.smoke.test.js` passes with Ruby; `grammars.json` records
      source, version and sha256.
- [ ] NFR-061 golden tests pass for every Ruby extractor.
- [ ] NFR-060 throughput is measured and recorded in the
      `languages/index.js` header.
- [ ] `Gemfile.lock` gems appear with direct/transitive flags. Advisories
      appear with online lookups on, and none are fetched with them off.
- [ ] `npx vitest run tests/unit/schema.test.js` and `npx vitest run`
      pass.

## 10. Risks & Unknowns
- **Grammar build.** `tree-sitter-ruby` may not ship a wasm compatible
  with web-tree-sitter 0.27. Plan for a source build (the SQL route) in the
  first ticket.
- **Dynamic dispatch.** Call resolution will miss calls through
  `method_missing`, `send` with variables, and `delegate`. Unresolved calls
  are expected. They show as unresolved, never as wrong edges.
- **Plain Ruby looks sparse on Rails apps.** On a Rails app, imports are
  sparse until epic 31 adds constant resolution. Say this in the
  Architecture help, and expect the graph to fill in with epic 31.
- **Reopened classes and monkey patches.** One class has symbols in many
  files. Qualified names collide by design. Class diagrams merge members by
  qualified name; check this doesn't double-count in Inventory.

## 11. Dependencies
- epic_02 / 06 / 07 / 08 / 17 / 19 / 27: each extension point this epic
  plugs Ruby into.
- **Unblocks:**
  - epic_31_RAILS_CONVENTIONS;
  - epic_29 FR-178 (ticket SECF-013): the Ruby security rules can start
    when this epic is done. Same-method `params` evidence works without
    epic 31; route reach needs epic 31.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- data_model: docs/Data Model/Schema.ddl
- epic: epic_30_RUBY_LANGUAGE_SUPPORT.md
- related: FNCPX-002, MODST-002, CALLG-002, CDIAG-004, DEPHL-002 (the
  per-language precedents)

## 13. Implementation Notes
Suggested split:
1. Vendor `tree-sitter-ruby` (npm or source build), the smoke test and
   `grammars.json`.
2. Ruby extraction spec: symbols, qualified names, visibility, docs and
   cognitive complexity, with golden fixtures. Extractor version bump.
3. Imports: `require_relative`, `require` and `load`, extraction and
   resolution.
4. Calls: extraction and resolution in `callEdges.js`.
5. Class members and type references (superclass, mixins, `attr_*`).
6. Comments and strings in `smellLexer`, TODOs, Ruby smell rules, and
   dead code for private methods.
7. Test mapping (RSpec, Minitest) and Ruby entry points (main, bin/exe,
   gemspec, Rake, Thor).
8. `Gemfile.lock` parser.
9. rubygems.org registry client and the OSV RubyGems ecosystem.
10. Renderer language label, icon and colour; help and glossary updates.
11. Closeout: real-repo check, NFR-060 measurement, code map regeneration.
