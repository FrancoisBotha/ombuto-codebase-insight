# Epic 19: Call Graph & Request Flow

Status: DONE
Owner: human
Created: 2026-11-19
Last Updated: 2026-11-21
Depends On: epic_17_COMPUTED_DIAGRAMS, epic_06_MODULE_STRUCTURE

---

## 1. Purpose
Record which function calls which, find the HTTP routes the code declares,
and turn both into computed diagrams: a call graph around any function, and
a request flow that traces a route from its handler through the calls it
makes. This is the static analysis that Epic 18's sequence diagrams and
Epic 20's API surface build on.

The call graph is **approximate by design**. The repo is parsed, never run,
so calls are resolved from names, imports and declared types. Every edge
records how it was resolved (exact, through an import, through a typed
receiver, or by name only), and every diagram shows how much it couldn't
resolve.

**Working increment:** A user picks a function and sees its callers and
callees as a graph, or picks a route and sees a request-flow sequence from
the handler down through the repo's own code. They can click through to
each call site and export both diagrams like any Epic 17 diagram.

## 2. User Story
As a developer tracing how a feature works,
I want to see what a function calls, what calls it, and what happens when a
route is hit,
So that I can follow a request through unfamiliar code without stepping
through it in a debugger.

## 3. Scope
- **In Scope:**
  - Call-site extraction for TS/JS/TSX, Python, Java, C#, Go and Rust: the
    calling function, callee name, receiver text, call kind (call, `new`,
    `await`, method) and line.
  - A call-resolution transform: same file, imported names (through
    `metric_import_edge` and `raw_import.imported_names`), `this`/`self`
    members, receivers whose type is known from Epic 17 field and return
    types, and static or qualified calls. Each edge carries how it was
    resolved. Unresolved calls are counted per function.
  - Route detection for a first set of frameworks:
    - Express and Fastify (`app.get('/x', handler)`, routers and prefixes);
    - NestJS, Spring and ASP.NET Core controllers (route attributes and
      decorators with class-level prefixes) and ASP.NET minimal APIs
      (`MapGet`);
    - FastAPI and Flask (route decorators, routers and blueprints with
      prefixes).
  - Call graph diagram: callers and callees of a function, 1–3 levels, using
    the Epic 17 graph renderer; edges styled by how they were resolved.
  - Request flow diagram: from a route's handler, a depth-limited walk of
    resolved calls in source order, drawn as a sequence (participants are
    files or classes, messages are calls, returns carry the declared return
    type when known). Recursion and repeated calls are collapsed.
  - Sequence renderer (lifelines, numbered messages, dashed returns,
    self-calls) and Mermaid `sequenceDiagram` and PlantUML sequence output,
    added to the Epic 17 generators and exports.
  - Gallery: a Request flows group listing detected routes, and "+ Generate
    diagram" options for call graph and request flow.
  - Entry points: Complexity's Most Complex Functions table and the Files
    view (function at the cursor) get "Call graph".
- **Out of Scope:**
  - AI-written sequence diagrams (Epic 18 builds on this).
  - The API surface diagram and OpenAPI comparison (Epic 20 builds on the
    routes found here).
  - Other frameworks: Koa, Django URLconf, Go `net/http` and gin, Rust axum
    and actix, Spring WebFlux functional routes. Candidates for a follow-up.
  - Runtime tracing, dynamic dispatch through callbacks, event emitters,
    dependency-injection containers and reflection.
  - Using the call graph for dead-code detection or metrics. That would
    change Epic 07's results and needs its own ticket.

## 4. Functional Requirements
1. FR-128 — Extract files records every call site in a function or method
   (caller symbol, callee name, receiver text, kind, line) for every
   supported language. It bumps the extractor version (FR-105).
2. FR-129 — Transform resolves call sites to repo functions and writes call
   edges keyed by commit, with call count and resolution kind (exact,
   import, typed receiver, name only). Calls to external packages are
   stored as external with the package name, not as edges.
3. FR-130 — Extract files detects HTTP routes for Express, Fastify, NestJS,
   Spring, ASP.NET Core (controllers and minimal APIs), FastAPI and Flask,
   with method, full path (prefixes applied), handler symbol (or handler
   text when it can't be resolved), framework and line.
4. FR-131 — The call graph diagram shows a function's callers and callees to
   a chosen depth (1–3). Edges are styled by resolution kind, external
   calls appear as grey leaf nodes when enabled, and the footer shows the
   unresolved share. Clicking an edge opens the call site.
5. FR-132 — The request flow diagram traces a route from its handler
   through resolved calls in source order, to a documented depth and
   message cap. Participants are files or classes, and each message links
   to its call site. Calls that only happen under a condition are marked
   but not evaluated.
6. FR-133 — The sequence renderer and the Mermaid `sequenceDiagram` and
   PlantUML sequence generators produce request flows that are
   byte-identical for the same commit and options, escaped as in NFR-032.
7. FR-134 — The Diagrams gallery lists detected routes under Request flows
   (method, path, framework), and "+ Generate diagram" offers call graph
   (pick a function) and request flow (pick a route).
8. FR-135 — Complexity's Most Complex Functions table and the Files view
   offer "Call graph" for a function, which opens the diagram for it.

## 5. Non-Functional Requirements
1. NFR-037 — Call extraction and resolution together add no more than 25%
   to analysis time on the reference repo, and resolution is recomputed only
   for files whose blobs or imports changed.
2. NFR-038 — Resolution never guesses beyond its rules. A name-only edge is
   created only when exactly one repo function has that name in scope, and
   is always shown as name-only.

## 6. UI/UX Notes
- Sequence layout follows the handoff (§12 Renderers): participants,
  dashed lifelines, numbered messages, dashed returns and self-calls.
- Edge styles: solid for exact and import, dashed for typed receiver,
  dotted for name only. Add a legend.
- The footer shows "12 of 87 calls unresolved", "depth 3 · 40 messages
  (cap)" and similar.
- Route lists show method pills in the Dependencies screen's tone colours.

## 7. Data Model Impact
Update `docs/Data Model/Schema.ddl` in the same ticket. The ticket that adds
each table settles its columns.
- New `raw_call`: blob, caller symbol, callee name, receiver text, kind,
  line.
- New `raw_route`: blob, framework, method, path, handler symbol (nullable),
  handler text, line.
- New `metric_call_edge`: commit, from symbol, to symbol, call count,
  resolution kind; and `metric_call_external` (or a column on the edge
  table) for calls into packages.
- Extractor version bump (FR-105), so existing databases are rebuilt once.

## 8. Integration Impact
- Extends the parse stage per language and adds route rules per framework
  (`src/worker/parse/routes/`).
- Extends the transform stage with call resolution, reusing import
  resolution from Epic 06 and type references from Epic 17.
- Extends `diagrams:list` and `diagrams:get` with call graph and request
  flow, and the Epic 17 generators and exports with sequence output.
- No new dependencies.

## 9. Acceptance Criteria
- [ ] The application builds and runs. A user can open a real repo, view a
      function's call graph and a route's request flow, click through to
      call sites and export both, end to end.
- [ ] Call extraction and resolution are unit-tested per language on
      fixtures, including method calls on typed fields, imported functions,
      recursion and an ambiguous name that must stay unresolved.
- [ ] Route detection is unit-tested per framework on fixtures, including
      router and class-level prefixes.
- [ ] Sequence Mermaid and PlantUML output matches golden files.
- [ ] `npx vitest run tests/unit/schema.test.js` passes.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- Resolution in Python and JS is weak without types. Expect a high
  name-only and unresolved share, and show it rather than hide it.
- Dependency injection (NestJS, Spring, ASP.NET) hides the concrete type
  behind an interface. Resolving to the interface's single implementation
  is a reasonable rule; more than one implementation stays unresolved.
- Request flows on big handlers get long. The depth and message caps must
  keep them readable; tune them on real repos.
- Call sites can be numerous on large repos. Watch database size and the
  NFR-037 budget.

## 11. Dependencies
- epic_17_COMPUTED_DIAGRAMS: extractor versioning, type references, the
  graph renderer, generators, exports and the gallery.
- epic_06_MODULE_STRUCTURE: resolved imports.
- epic_02_FUNCTION_COMPLEXITY: function symbols, and the Complexity table
  entry point.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- screen spec: docs/References/Ombuto Codebase Insight prototype/design_handoff_codebase_insight/README.md (§12 Diagrams, Request flow and Sequence)
- data_model: docs/Data Model/Schema.ddl
- style_guide: no StyleGuide.md yet; design tokens are in src/renderer/assets/ds/
- epic: epic_19_CALL_GRAPH_AND_REQUEST_FLOW.md

## 13. Implementation Notes
Before modifying a module, use `docs/Code Map/codemap.json` to answer three questions:

1. What calls it?
2. What does it affect?
3. Which tests cover it?

Do NOT regenerate the code map inside a feature ticket. Mid-epic the map is expected to lag the code, and that drift is normal. If the map is missing, stale, or cannot answer the three questions, read the affected code directly and record in the ticket notes which questions it could not answer. The epic's final closeout ticket regenerates `codemap.html`, `codemap.json`, and `codemap.lock` together.

Suggested tickets (complexity: high, about 10 tickets):
1. Call-site extraction for TS/JS/TSX and Python (back end, schema change).
2. Call-site extraction for Java, C#, Go and Rust (back end).
3. Call resolution transform (back end, schema change).
4. Route detection for Express, Fastify and NestJS (back end, schema
   change).
5. Route detection for Spring, ASP.NET Core, FastAPI and Flask (back end).
6. Call graph and request flow model builders and IPC (scaffolding).
7. Sequence renderer, and Mermaid and PlantUML sequence generators (front
   end + pure lib).
8. Call graph diagram, gallery Request flows group and Generate options
   (front end).
9. Entry points from Complexity and Files (front end).
10. Closeout: end-to-end check and code map regeneration.

Tickets 1–5 touch the parse stage and `Schema.ddl`, so chain them.
