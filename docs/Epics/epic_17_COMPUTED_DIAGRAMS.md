# Epic 17: Computed Diagrams

Status: NEW
Owner: human
Created: 2026-11-18
Last Updated: 2026-11-19
Depends On: epic_02_FUNCTION_COMPLEXITY, epic_06_MODULE_STRUCTURE

---

## 1. Purpose
Turn the facts the pipeline extracts into diagrams a user can read, check
and paste into docs. Every diagram in this epic is **computed**: built by
code from `raw_*` and `metric_*` rows, identical for the same analysed
commit, with no AI involved. Every box, row and edge links back to the
source line it came from.

The epic covers two kinds of diagram:
- **Diagrams from data we already have:** module dependency graph, a file's
  import neighbourhood, co-change graph, package dependency tree and a
  branch/git graph.
- **Diagrams that need new extraction:** a database ERD from the repo's SQL,
  class diagrams per module, and runtime infrastructure from
  `docker-compose` and Kubernetes manifests.

It also builds the shared diagram machinery that Epics 18, 19 and 20 reuse:
the gallery, the box, graph and git renderers, the Mermaid and PlantUML
generators, the exports, and an extractor-version mechanism that re-extracts
existing databases when an extractor changes.

Diagrams are not a PRD must-have. Epic 01 and Epic 12 left the Diagrams
screen as a prototype; this epic makes it real.

**Working increment:** A user opens a real repo, browses a gallery of
diagrams generated from it (schema, classes, infrastructure, modules,
packages, git history), switches between the drawing and its Mermaid
source, clicks through to code, generates a diagram for any module, folder
or file, and exports it as `.mmd`, `.puml`, SVG or PNG.

## 2. User Story
As a developer or tech lead new to a codebase,
I want schema, class, infrastructure and dependency diagrams generated from
the real code,
So that I can see the data model, the main types and how the pieces connect
without drawing them by hand, and paste accurate diagrams into docs and
reviews.

## 3. Scope
- **In Scope:**
  - Extractor versioning: a recorded extractor version, and a full rebuild of
    an existing database when it changes (the same path as an exclusions
    change in `src/worker/exclusionsRebuild.js`).
  - SQL extraction from `.sql` files: columns (type, primary key, unique,
    not null) and foreign keys from `CREATE TABLE`, and `ALTER TABLE` add
    and drop of columns and constraints, plus `DROP TABLE`. A transform
    replays the statements in path and line order into the effective schema
    at the analysed commit.
  - Class extraction for TS/JS/TSX, Python, Java, C#, Go and Rust: fields
    and properties, visibility, declared type text of fields and method
    return types, and type references (extends, implements, Go embedding,
    Rust trait impls, field types). A transform resolves the references to
    symbols in the repo.
  - Infrastructure extraction: vendor `tree-sitter-yaml` through
    `scripts/vendor-grammars.mjs`. Read `docker-compose*.yml` (services,
    image, ports, volumes, `depends_on`, networks) and Kubernetes manifests
    (Deployment, StatefulSet, Service, Ingress, ConfigMap and Secret names
    only). A transform resolves Service selectors and Ingress backends to
    workloads.
  - Diagrams screen: gallery, Canvas / Mermaid Source toggle, header with
    type pill and source, export menu, and "+ Generate diagram".
  - Box renderer (ERD, class, infrastructure) with `elkjs` layout and
    orthogonal connectors.
  - Graph renderer (module graph, import neighbourhood, co-change, package
    tree), reusing the Epic 06 `elkjs` layout worker.
  - Git graph renderer for a bounded commit range.
  - Mermaid generation (`erDiagram`, `classDiagram`, `flowchart`,
    `gitGraph`) and PlantUML generation (entity, class, component).
  - Exports: `.mmd`, `.puml`, `.svg`, `.png` at 2×, and Copy Mermaid.
  - Entry points: Files Dependencies tab "Open as diagram", Hotspots
    inspector "Changes Together With" "Open as diagram", Architecture
    module inspector "Class diagram".
  - Remove the Prototype banner from Diagrams, and remove the prototype's
    AI-assisted and request-flow sample cards from the gallery.
- **Out of Scope:**
  - AI-assisted diagrams (sequence, C4, domain map, annotations, diagram
    from a question): Epic 18.
  - Call graph and request flow: Epic 19.
  - State machines, test coverage map and API surface: Epic 20.
  - ERDs from ORM models (Prisma, Django, SQLAlchemy, JPA, EF Core,
    TypeORM). A candidate for a later epic.
  - Terraform, Helm templates and Kustomize overlays. Helm and Kustomize
    files are not valid manifests until rendered, and nothing from the repo
    is executed.
  - Class metrics on the Architecture Classes table (DIT, NOC, LCOM).
  - Editing diagrams, moving boxes by hand, or saving custom layouts.
  - Any change to Size & Inventory or code metrics from reading YAML.

## 4. Functional Requirements
1. FR-105 — The pipeline records an extractor version in `schema_meta`.
   When an analysis starts with a different version than the database holds,
   the run starts from an empty database, as after an exclusions change, and
   Indexing says why.
2. FR-106 — Extract files reads SQL columns (name, type, primary key,
   unique, not null) and foreign keys from `CREATE TABLE`, `ALTER TABLE`
   (add and drop of columns and constraints) and `DROP TABLE` in `.sql`
   files. Statements it can't parse are counted, not fatal.
3. FR-107 — Transform replays the SQL statements in path and line order and
   writes the effective schema at the analysed commit (tables, columns,
   resolved foreign keys), each row pointing to the statement that last
   defined it.
4. FR-108 — Extract files reads class fields and properties, visibility,
   field and return type text, and type references (extends, implements,
   field types) for TS/JS/TSX and Python.
5. FR-109 — The same extraction covers Java, C#, Go (struct embedding,
   interface methods) and Rust (struct fields, trait impls).
6. FR-110 — Transform resolves type references to repo symbols through the
   same file, resolved imports and the module, and writes type edges (kind
   extends, implements or association). References it can't resolve are
   treated as external and counted.
7. FR-111 — Extract files reads `docker-compose*.yml` and Kubernetes
   manifests with the vendored YAML grammar, and transform links services
   through `depends_on`, Service selectors and Ingress backends. Values of
   environment variables and Secrets are never read or stored, only their
   names.
8. FR-112 — The Diagrams gallery lists the diagrams available for the
   analysed commit, grouped by type: the ERD (when the repo has SQL tables),
   a class diagram per module that has classes, infrastructure (when compose
   or Kubernetes files exist), the module graph, a package tree per lockfile
   and the git graph. Each card shows type, source, counts and a "Computed"
   label. With no diagrams it shows an empty state that says what each
   type needs.
9. FR-113 — The box renderer draws ERD, class and infrastructure diagrams
   laid out with `elkjs` off the UI thread: PK rows amber, FK rows blue,
   visibility markers, orthogonal connectors with relation markers, and
   zoom, pan and fit. Clicking a box or row opens Files at its declaration
   line.
10. FR-114 — The graph renderer draws the module graph (cycles highlighted),
    a file's import neighbourhood (1 or 2 hops, imports and importers), the
    co-change graph for a file or module (edges weighted by confidence,
    NO IMPORT marked) and a package tree (direct and transitive, dev marked).
    Clicking a node opens that module, file or package.
11. FR-115 — The git graph shows branches and merges for a chosen range,
    capped at a documented commit count. Clicking a commit opens it in
    Commit History.
12. FR-116 — Mermaid Source shows the diagram as Mermaid text. The text is
    byte-identical for the same commit and options, with stable ordering
    of boxes, rows and edges.
13. FR-117 — Export writes `.mmd`, `.puml`, `.svg` and `.png` (2×) through
    a native save dialog, and Copy Mermaid puts the source on the clipboard,
    with the prototype's shortcuts. PlantUML is disabled with a reason for
    types it has no equivalent for (git graph).
14. FR-118 — "+ Generate diagram" picks a type and a scope (module, folder
    or file, where the type allows it) and opens the result. A diagram over
    the box limit shows the largest elements and says "showing N of M",
    with a prompt to narrow the scope.
15. FR-119 — Diagrams follow the analysed commit and the Epic 15 exclusions.
    Each type unlocks when the stage it reads from has finished, and shows
    why it is unavailable until then.

## 5. Non-Functional Requirements
1. NFR-031 — Layout runs off the UI thread. A diagram of 150 boxes or 300
   graph nodes lays out and renders within 2 seconds on a typical laptop.
2. NFR-032 — Names, types and labels come from the analysed repo, which may
   be hostile. They are escaped for SVG, Mermaid and PlantUML so no input
   can inject markup, script or diagram syntax. Building and exporting
   diagrams makes no network requests.
3. NFR-033 — The new extraction adds no more than 15% to Extract files time
   on the reference repo, and none on re-analysis when no blob changed.

## 6. UI/UX Notes
- Follow the prototype Diagrams screen (design handoff §12): 260px gallery,
  header with title, type pill and source, Canvas | Mermaid Source toggle,
  Export dropdown.
- Box sizes from the handoff: 230px wide, 30px header, 24px rows.
- Gallery cards say "Computed" with the function icon. Epic 18 adds the
  AI-assisted cards.
- The canvas footer shows completeness: "3 statements not parsed",
  "4 type references unresolved", "showing 40 of 112".
- Export filenames: `<repo>-<diagram>-<short sha>.<ext>`.

## 7. Data Model Impact
Update `docs/Data Model/Schema.ddl` in the same ticket as each change. The
names below are proposals; the ticket that adds each table settles its
columns.
- `schema_meta` key `extract_version`.
- `raw_symbol`: kind `field` (and `property`), and new columns `visibility`
  and `type_text`.
- New `raw_type_ref`: blob, owning symbol, kind (extends, implements,
  embeds, field_type, return_type), target name as written, line.
- New `raw_sql_statement` (or column and foreign-key tables): blob, ordinal,
  operation, table, column details, referenced table and columns, line.
- New `raw_infra_node` and `raw_infra_link`: blob, kind, name, image,
  ports, link kind (`depends_on`, selector, backend), line.
- New `metric_type_edge`, `metric_sql_column`, `metric_sql_relation` and
  `metric_infra_edge`, keyed by commit, holding the resolved results.
- `raw_blob.language` gains `yaml` only if Size & Inventory and metrics
  stay unchanged; otherwise infra files are read by path pattern without a
  language change.
- No `report_*` or `ai_*` tables. Diagrams are built by IPC queries in the
  main process from `raw_*` and `metric_*` rows.

## 8. Integration Impact
- `tree-sitter-yaml` vendored in `resources/grammars/` through
  `scripts/vendor-grammars.mjs`, with its licence and manifest entry. Update
  the grammar list in Architecture §2 in the same ticket.
- `elkjs` layout worker from Epic 06 (`src/renderer/workers/moduleLayout.worker.js`)
  generalised for box and graph diagrams.
- New IPC queries: `diagrams:list`, `diagrams:get` (type, scope, options),
  `diagrams:export` (save dialog and file write in main).
- Electron `dialog` and `clipboard`. PNG is rasterised in the renderer from
  the SVG.
- No new runtime dependencies. Mermaid and PlantUML text is generated by
  our own code; the `mermaid` library is not added.
- Extends the parse stage (`src/worker/parse/languages/*`), the transform
  stage and the stage-unlock events.

## 9. Acceptance Criteria
- [ ] The application builds and runs. A user can open a real repo and,
      end to end, browse the gallery, view each diagram type on real data,
      switch to Mermaid Source, click through to code and export every
      format, without any later epic being complete.
- [ ] Opening a database written by an older extractor version triggers a
      full rebuild and Indexing says why.
- [ ] SQL, class and infrastructure extraction is unit-tested per language
      and format on fixtures, including migrations that add, drop and alter.
- [ ] Mermaid and PlantUML output for each type matches golden files.
- [ ] A fixture with hostile names (markup, quotes, Mermaid and PlantUML
      syntax, newlines) produces escaped output in every export format.
- [ ] `npx vitest run tests/unit/schema.test.js` and
      `npx vitest run tests/unit/grammars.smoke.test.js` pass.
- [ ] `npx vitest run` passes.
- [ ] The Diagrams Prototype banner and the sample AI and request-flow
      cards are gone.

## 10. Risks & Unknowns
- SQL dialects differ (Postgres, MySQL, SQLite, T-SQL) and the SQL grammar
  won't parse every one. Aim for Postgres, SQLite and MySQL DDL first, and
  show the share of statements not parsed.
- Migration replay is best effort. Migrations that build SQL in code
  (Rails, Alembic, Knex) are not seen; that is ORM scope.
- Python and JS carry little type information, so their class diagrams
  have fewer associations. Show what is known, and don't guess.
- The extractor-version rebuild re-parses the whole repo once after
  upgrade. Indexing must say so, so it doesn't look like a regression.
- Kubernetes repos often hold Helm templates that are not valid YAML. Skip
  any file that fails to parse and count it.
- The epic is large (about 12 tickets). If it grows, split infrastructure
  out as its own epic.

## 11. Dependencies
- epic_02_FUNCTION_COMPLEXITY: the parse stage and `raw_symbol` this
  extends.
- epic_06_MODULE_STRUCTURE: resolved imports (type resolution), modules
  (class diagram scope), the module graph data and the `elkjs` worker.
- epic_15_ANALYSIS_EXCLUSIONS (soft, BUILDING): diagrams respect exclusions
  and reuse its rebuild path.
- Reads existing data from epic_03 (co-change), epic_04 (commits) and
  epic_08 (lockfiles). Each diagram type is unavailable until its data
  exists.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md (§2 Visuals, §3, §5)
- prototype port: docs/Architecture/prototype-port.md (Diagrams, `views/DiagramsView.vue`)
- screen spec: docs/References/Ombuto Codebase Insight prototype/design_handoff_codebase_insight/README.md (§12 Diagrams)
- data_model: docs/Data Model/Schema.ddl
- style_guide: no StyleGuide.md yet; design tokens are in src/renderer/assets/ds/
- epic: epic_17_COMPUTED_DIAGRAMS.md

## 13. Implementation Notes
Before modifying a module, use `docs/Code Map/codemap.json` to answer three questions:

1. What calls it?
2. What does it affect?
3. Which tests cover it?

Do NOT regenerate the code map inside a feature ticket. Mid-epic the map is expected to lag the code, and that drift is normal. If the map is missing, stale, or cannot answer the three questions, read the affected code directly and record in the ticket notes which questions it could not answer. The epic's final closeout ticket regenerates `codemap.html`, `codemap.json`, and `codemap.lock` together.

Suggested tickets (complexity: high, about 12 tickets):
1. Extractor version and full-rebuild trigger (back end, schema change).
2. SQL DDL extraction and effective-schema transform (back end, schema
   change).
3. Class members and type references for TS/JS/TSX and Python (back end,
   schema change).
4. Class members and type references for Java, C#, Go and Rust (back end).
5. Type-reference resolution transform (back end, schema change).
6. Vendor `tree-sitter-yaml`; compose and Kubernetes extraction and the
   infra transform (back end, schema change).
7. Diagram model builders and `diagrams:list` / `diagrams:get` IPC for all
   types (scaffolding).
8. Mermaid and PlantUML generators with escaping and golden tests (pure
   lib).
9. Gallery, box renderer and generalised `elkjs` worker (front end).
10. Graph and git renderers, and the entry points from Files, Hotspots and
    Architecture (front end).
11. Exports and "+ Generate diagram" dialog (front end + main).
12. Closeout: end-to-end check and code map regeneration.

Tickets 1–6 touch the parse and transform stages and `Schema.ddl`, so chain
them. Tickets 7–11 share the Diagrams view and store, so chain those too.
