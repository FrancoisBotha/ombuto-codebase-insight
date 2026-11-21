# Epic 20: State Machine, Test Map & API Surface Diagrams

Status: DONE
Owner: human
Created: 2026-11-19
Last Updated: 2026-11-21
Depends On: epic_17_COMPUTED_DIAGRAMS, epic_19_CALL_GRAPH_AND_REQUEST_FLOW, epic_07_CODE_QUALITY

---

## 1. Purpose
Add three more computed diagrams that answer specific onboarding
questions:
- **State machines:** "What states can an order be in, and what moves it
  between them?"
- **Test map:** "Which parts of this code have tests, and which tests cover
  what?"
- **API surface:** "What does this service expose, and what does each
  module expose to the rest of the code?"

All three are **computed** from static analysis, like Epic 17, and reuse
its renderers, generators and exports. None of them runs the repo, so test
coverage here means "has a test that maps to it", not line coverage from a
test run.

**Working increment:** A user opens a real repo and, in the Diagrams
gallery, sees state diagrams inferred from status enums and from state
machine definitions, a test map of the repo or a module, and the API
surface of the service (routes) and of each module (exports), all clickable
through to code and exportable.

## 2. User Story
As a developer or tech lead new to a codebase,
I want diagrams of the code's state machines, its test coverage and the API
it exposes,
So that I understand the lifecycle rules, see where changes are unprotected
and know which entry points matter, without reading every file.

## 3. Scope
- **In Scope:**
  - **State machines**, from two sources:
    - declared machines: XState `createMachine` configurations (TS/JS) and
      Python `transitions` machine definitions, read from object or list
      literals;
    - inferred machines: an enum (or SQL `CHECK`/enum type) used as a
      status, where a function assigns a member to a field under a guard
      on the same field (`if (o.status === Paid) o.status = Shipped`,
      `case`/`switch`, `match`). Supported for TS/JS, Python, Java and C#.
      The transition records the function and line.
  - A transform that builds states and transitions per machine, marking
    inferred machines and transitions as such.
  - **Test map:** per module or folder, source files coloured by whether a
    test maps to them (`metric_file.has_test`, Epic 07), and a bipartite
    graph of test files and the source files they import or map to by
    name. A repo-level view shows the tested share per module.
  - **API surface:**
    - service routes from Epic 19, grouped by path prefix, with method,
      handler and module;
    - a module's public API: exported symbols with signatures, for the
      module boxes (Epic 17 box renderer);
    - OpenAPI files in the repo (YAML or JSON, `openapi:` or `swagger:` at
      the root), compared with detected routes: each route tagged
      documented, undocumented, or declared but not found.
  - Mermaid output: `stateDiagram-v2` for state machines, `flowchart` for
    the test map and route tree, `classDiagram` for module API. PlantUML
    equivalents where they exist.
  - Gallery groups and "+ Generate diagram" options for the three types,
    and entry points: Code Quality's missing-tests view ("Test map") and
    the Architecture module inspector ("Public API").
- **Out of Scope:**
  - Line or branch coverage from coverage reports (lcov, Cobertura,
    JaCoCo). The repo is never run, and reading a report from outside the
    repo is a separate decision. A candidate follow-up.
  - State machines from Spring Statemachine, Stateless (.NET), Rust or Go
    patterns, and machines spread across services.
  - GraphQL schema surface. No GraphQL grammar is vendored.
  - Any change to Epic 07 test mapping rules or the health score.

## 4. Functional Requirements
1. FR-136 — Extract files reads declared state machines from XState
   configurations and Python `transitions` definitions: machine name,
   states, initial state, events and transitions, with lines. It bumps the
   extractor version (FR-105).
2. FR-137 — Extract files records guarded status assignments in TS/JS,
   Python, Java and C#: the enum, the field, the guard values, the assigned
   value, the function and the line. Transform groups them into inferred
   machines per enum and field, with states from the enum members or SQL
   check values.
3. FR-138 — The state diagram shows states, the initial state when known,
   and transitions labelled with the event or function. Inferred machines
   and transitions are marked "inferred", and states with no incoming or
   outgoing transitions are flagged. Clicking a transition opens its line.
4. FR-139 — The test map for a module or folder shows its source files
   coloured tested, untested or not analysed, and the test files linked to
   the files they cover. The repo-level view shows the tested share per
   module. Clicking a file opens it in Files.
5. FR-140 — The route surface diagram groups Epic 19 routes by path prefix
   and shows method, path, handler and module for each. Clicking a route
   opens its handler or its request flow.
6. FR-141 — The module API diagram shows each exported symbol of a module
   with kind and signature (parameters and return type text where known),
   and which other modules use it (from import edges).
7. FR-142 — OpenAPI files in the repo are read with the vendored YAML
   grammar (or as JSON), and their paths and methods are matched to
   detected routes. The route surface tags each route documented,
   undocumented, or declared but not found.
8. FR-143 — The gallery lists the three types where data exists, "+
   Generate diagram" offers them with a scope picker, and Code Quality and
   the Architecture inspector link to the test map and module API.

## 5. Non-Functional Requirements
1. NFR-039 — Inferred state machines are reported only when at least two
   transitions are found for the same enum and field, so a single
   assignment doesn't produce a diagram. The rule and its threshold are
   documented next to the transform.
2. NFR-040 — The new extraction adds no more than 10% to Extract files time
   on the reference repo. OpenAPI files over a documented size are skipped
   and counted.

## 6. UI/UX Notes
- State diagrams use rounded state boxes, a filled start dot and labelled
  arrows. Inferred machines carry a "Computed · inferred" label on the card
  and a dashed border.
- Test map colours reuse the Code Quality missing-tests tones.
- Route pills reuse the Epic 19 method colours. Undocumented routes get an
  amber tag, and declared-but-not-found routes a grey one.
- Footers state limits: "inferred from 7 assignments", "3 OpenAPI paths
  not matched".

## 7. Data Model Impact
Update `docs/Data Model/Schema.ddl` in the same ticket. The ticket that adds
each table settles its columns.
- New `raw_state_machine` and `raw_state_transition` for declared machines.
- New `raw_status_assignment` for guarded assignments.
- New `metric_state_machine` and `metric_state_transition`, keyed by
  commit, for declared and inferred machines together (with an `inferred`
  flag).
- New `raw_openapi_operation`: blob, method, path, operation ID, line.
- New `metric_route_doc`: commit, route, OpenAPI operation, match status.
- Test map and module API read existing tables (`metric_file`,
  `metric_import_edge`, `raw_symbol`, `raw_route`). No new tables.
- Extractor version bump (FR-105).

## 8. Integration Impact
- Extends the parse stage per language and the transform stage.
- Uses the YAML grammar vendored in Epic 17 for OpenAPI.
- Extends `diagrams:list` and `diagrams:get`, and adds `stateDiagram-v2`
  and PlantUML state output to the Epic 17 generators.
- Links from Code Quality (Epic 07) and the Architecture inspector (Epic 06).
- No new dependencies.

## 9. Acceptance Criteria
- [ ] The application builds and runs. A user can open a real repo and view
      a state machine, a test map and both API surface diagrams on real
      data, click through to code and export them, end to end.
- [ ] Declared and inferred state machine extraction is unit-tested on
      fixtures per supported language, including a single assignment that
      must not produce a machine.
- [ ] OpenAPI matching is unit-tested with documented, undocumented and
      missing routes, and path parameters written differently
      (`/orders/{id}` and `/orders/:id`).
- [ ] Mermaid output for each new type matches golden files.
- [ ] `npx vitest run tests/unit/schema.test.js` passes.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- Inferred state machines can be noisy or incomplete. Status changes made
  through SQL updates, ORMs or setters with no guard are not seen. The
  "inferred" label must be visible everywhere.
- The test map is only as good as Epic 07's mapping rules, and Epic 07 is
  still being built. "Has a test" is not coverage, so the UI must say so.
- OpenAPI files are often generated or split across `$ref` files. Resolve
  local `$ref`s only; skip remote ones and count them.
- Three diagram types in one epic. If one grows, split it out vertically.

## 11. Dependencies
- epic_17_COMPUTED_DIAGRAMS: renderers, generators, exports, gallery, the
  YAML grammar and extractor versioning.
- epic_19_CALL_GRAPH_AND_REQUEST_FLOW: detected routes for the API surface.
- epic_07_CODE_QUALITY: `metric_file.has_test` and the test mapping rules.
- epic_06_MODULE_STRUCTURE: modules and import edges.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- screen spec: docs/References/Ombuto Codebase Insight prototype/design_handoff_codebase_insight/README.md (§12 Diagrams)
- data_model: docs/Data Model/Schema.ddl
- style_guide: no StyleGuide.md yet; design tokens are in src/renderer/assets/ds/
- epic: epic_20_STATE_TEST_AND_API_DIAGRAMS.md

## 13. Implementation Notes
Before modifying a module, use `docs/Code Map/codemap.json` to answer three questions:

1. What calls it?
2. What does it affect?
3. Which tests cover it?

Do NOT regenerate the code map inside a feature ticket. Mid-epic the map is expected to lag the code, and that drift is normal. If the map is missing, stale, or cannot answer the three questions, read the affected code directly and record in the ticket notes which questions it could not answer. The epic's final closeout ticket regenerates `codemap.html`, `codemap.json`, and `codemap.lock` together.

Suggested tickets (complexity: medium-high, about 9 tickets):
1. Declared state machine extraction (XState, Python `transitions`) (back
   end, schema change).
2. Guarded status assignment extraction and the state machine transform
   (back end, schema change).
3. State diagram builder, renderer and `stateDiagram-v2` / PlantUML output
   (front end + pure lib).
4. Test map builder and diagram (back end + front end).
5. Module API diagram builder and view (back end + front end).
6. OpenAPI extraction and route matching (back end, schema change).
7. Route surface diagram with documentation tags (front end).
8. Gallery groups, Generate options, and links from Code Quality and
   Architecture (front end).
9. Closeout: end-to-end check and code map regeneration.

Tickets 1, 2 and 6 touch the parse stage and `Schema.ddl`, so chain them.
