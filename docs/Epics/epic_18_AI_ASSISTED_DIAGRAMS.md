# Epic 18: AI-Assisted Diagrams

Status: BUILDING
Owner: human
Created: 2026-11-19
Last Updated: 2026-11-21
Depends On: epic_17_COMPUTED_DIAGRAMS, epic_10_ASK_LOCAL_AI, epic_11_REMOTE_AI_WITH_GUARD, epic_12_AI_EXPLANATIONS

---

## 1. Purpose
Add the diagrams that need judgement the code can't give: how a request
reads as a story, which modules form a container or a domain, what an
external system is called, and what a diagram means. These diagrams are
**AI-assisted** and always labelled as such.

The rule for every diagram in this epic: **the code supplies the structure,
and the AI only interprets it.** A fixed graph node builds a *skeleton*
from the database: elements and edges with stable IDs, each tied to real
lines. The model receives the skeleton and its snippets and returns JSON
that groups, names, orders, labels, keeps or drops those elements. A
validate node rejects any ID not in the skeleton, so the AI cannot invent a
box, an edge or a participant. The result renders with the Epic 17
renderers and exports.

Diagram types:
- **Sequence diagram** for a route or function, from the Epic 19 call path.
- **C4 context and containers**, which replaces the prototype C4 view on
  Architecture.
- **Domain map**: modules grouped into named domains.
- **Annotations** on any computed diagram: a caption and per-element notes.
- **Diagram from a question**: "Show how an order becomes an invoice."

**Working increment:** With any AI provider set up, a user can generate a
sequence diagram for a route, a C4 view on Architecture, a domain map, an
annotation for any computed diagram, and a diagram from a question. Each is
labelled AI-assisted with provider and model, contains only elements that
exist in the code, and exports like a computed diagram.

## 2. User Story
As a developer or tech lead new to a codebase,
I want AI to turn the computed structure into readable sequence, container
and domain diagrams, with nothing in them that isn't in the code,
So that I get the big picture quickly and can trust that every box is real.

## 3. Scope
- **In Scope:**
  - A LangGraph.js diagram flow with fixed nodes: build skeleton → retrieve
    snippets → guard (remote providers) → generate → validate → store, with
    one retry when the JSON is invalid. Same providers, guard and badges as
    Ask.
  - Skeleton builders for each type:
    - sequence: the Epic 19 request-flow or call path for a route or
      function;
    - C4: modules, infrastructure nodes (Epic 17), direct packages mapped to
      known external systems by a bundled table
      (`resources/c4/known-externals.json`, for example `stripe` → Stripe);
    - domain map: the module graph;
    - annotation: the computed diagram itself;
    - from a question: the symbols in Ask's retrieved snippets plus the
      import, type and call edges between them.
  - A JSON output schema per type and a validator that drops unknown IDs,
    counts what it dropped and checks citations against `raw_*` lines.
  - Skeleton size caps per provider, smaller for embedded local models.
  - Architecture → C4 · Containers on real data: generate, regenerate, the
    inspector's relationship list, and an empty state when no AI provider is
    set up. Remove its Prototype banner.
  - Diagrams gallery: AI-assisted cards, the indigo notice strip with
    provider and model, "Generate diagram" options for AI types, and
    "Annotate" on computed diagrams.
  - Exports through Epic 17, with an AI-assisted header comment in `.mmd`
    and `.puml` and a footer note in SVG and PNG.
  - Storing results in `ai_*`, keyed by commit and skeleton hash, with
    "out of date" shown when the skeleton changes.
- **Out of Scope:**
  - Any AI output feeding a computed diagram, metric, score or risk
    (forbidden by Architecture §3).
  - Tool-calling or agent loops (Architecture AI orchestration rules).
  - Model-written Mermaid or PlantUML. The model returns JSON; our
    generators write the text.
  - Infrastructure described in prose without compose or Kubernetes files.
  - Batch generation of every diagram during the AI enrichment stage. All
    generation is on request.

## 4. Functional Requirements
1. FR-120 — A diagram flow runs as a LangGraph.js graph of fixed nodes
   (skeleton, retrieve, guard, generate, validate, store), uses the active
   provider, and reaches remote providers only through the guard node. Each
   request is logged in `guard_log` with request kind `diagram`.
2. FR-121 — Validation drops every element, edge, group member and label
   target whose ID is not in the skeleton, and every citation that doesn't
   point to real lines. Invalid JSON gets one retry, then fails with the
   reason. The notice strip shows how many items validation dropped.
3. FR-122 — Sequence diagram: for a route or function with an Epic 19 call
   path, the model orders the messages, merges or drops helper calls, and
   labels messages and returns. Participants and messages come only from
   the path.
4. FR-123 — C4 context and containers: the model groups modules and
   infrastructure nodes into containers, names them, links each container
   to the external systems the skeleton found, and writes short
   descriptions. Architecture → C4 · Containers shows the latest result for
   the commit, with Generate and Regenerate.
5. FR-124 — Domain map: the model groups modules into named domains with
   one-line descriptions. Every module is in exactly one domain or in
   "Unassigned".
6. FR-125 — Annotate: any computed diagram can get a caption and notes on
   up to a set number of its elements, shown in a side panel. The computed
   diagram itself is unchanged.
7. FR-126 — Diagram from a question: the question runs Ask retrieval (the
   selected Epic 16 mode, when available), and the model picks and labels
   elements and edges from the skeleton. Each element cites lines, and
   citations are shown as in Ask.
8. FR-127 — Results are stored in `ai_*` with provider, model, commit,
   skeleton hash and the validated JSON. Opening a stored diagram whose
   skeleton no longer matches the commit marks it "out of date" and offers
   Regenerate.

## 5. Non-Functional Requirements
1. NFR-034 — An AI-assisted diagram never contains an element, edge or
   participant that is not in its skeleton. Tested by feeding the
   validator model output with invented IDs.
2. NFR-035 (revised by AIDIAG-001) — With the default embedded model loaded,
   on CPU only, a domain map at the embedded skeleton cap (30 modules)
   finishes within 60 seconds, and a C4 view at its embedded cap (20
   modules, 8 infrastructure nodes, 8 external systems) finishes within 90
   seconds. Progress is shown per node. A larger repo is capped to its
   largest modules, and the cap is shown. The caps are in
   `src/main/ai/diagramSkeletonCaps.js`.
   *Reason for the revision:* the original target was 60 s for either type
   at 40 modules. AIDIAG-001 measured the 3B Q4_K_M on an 8-core CPU
   against a real repo (LibreChat). The domain map at 40 modules took
   55.4 s (worst 57.4 s), which leaves no margin for slower CPUs or for
   retrieval, validation and storage. At 30 modules it took 44 s. C4 can't
   meet 60 s at any useful size. Decoding runs at 10–13 tok/s under the
   JSON grammar, and the container list alone is about 330 output tokens
   (~34 s). C4 took 67.5 s at 10 modules with 19 infra nodes, 86.9 s at 40
   modules, and 68 s at its cap. Findings:
   `docs/ScratchPad/aidiag-001-findings.md`.
3. NFR-036 — Labels and descriptions written by the model are treated as
   untrusted: escaped in every renderer and export as in NFR-032, and shown
   as plain text, never as HTML.

## 6. UI/UX Notes
- AI-assisted cards and diagrams use the `--ai` colour, the sparkle icon and
  the indigo notice strip from the prototype: "Structure traced from code;
  labels and grouping written by <model>. Check against source before
  sharing."
- The notice strip adds "N items dropped by validation" and "out of date"
  when they apply.
- C4 follows the handoff: people round, systems blue-bordered, external
  systems dashed grey, databases as raised cards, dashed system boundary,
  labelled relationships.
- Generation shows its graph steps (building skeleton, retrieving,
  checking, generating, validating) like Ask's thinking steps, with Cancel.
- The privacy badge and the Guard bypassed state behave as in Ask.

## 7. Data Model Impact
Update `docs/Data Model/Schema.ddl` in the same ticket.
- New `ai_diagram`: id, commit, kind (sequence, c4, domain, annotation,
  question), scope reference, question text (for kind `question`), skeleton
  SHA-256, provider, model, created at, validated JSON, dropped count,
  `guard_log_id`.
- New `ai_diagram_citation`, shaped like `ai_citation`.
- `guard_log.request_kind` gains `diagram`.
- No change to `raw_*`, `metric_*` or `report_*`. Nothing outside `ai_*`
  references the new tables.

## 8. Integration Impact
- AI service in main: a new LangGraph.js diagram graph next to Ask and
  explanations, reusing the provider interface, the guard node, citation
  validation and the inference host.
- Epic 17 renderers, generators and exports. Epic 19 call paths.
- New IPC: `diagrams:generateAi` (streamed progress, cancel) and
  `diagrams:getAi`.
- New bundled resource `resources/c4/known-externals.json`: package names
  to external system names, by ecosystem.
- Architecture view: the C4 tab moves from the mock to the new IPC.

## 9. Acceptance Criteria
- [ ] The application builds and runs. With the embedded provider, a user
      can generate each of the five types on a real repo end to end, and
      each is labelled AI-assisted with provider and model.
- [ ] Architecture → C4 · Containers shows real AI output, and its Prototype
      banner is gone.
- [ ] With a remote provider, every diagram request passes through the guard
      and appears in "What was sent".
- [ ] The validator is unit-tested with invented IDs, bad citations and
      invalid JSON, and the graph is tested with a stub provider.
- [ ] Hostile labels from the model are escaped in every export format.
- [ ] `npx vitest run tests/unit/schema.test.js` passes.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- Small local models may group modules badly or return invalid JSON.
  Measure with the default 3B model, keep skeletons small, and say when a
  larger model would help.
- Skeleton size caps may hide parts of large repos. Show the cap and let
  the user narrow the scope.
- The known-externals table needs upkeep. Unknown packages stay out of C4
  rather than being guessed.
- Sequence diagrams are only as good as the Epic 19 call path. Dynamic
  dispatch and callbacks will be missing or approximate.
- Without Epic 19, sequence diagrams are unavailable. The other four types
  don't need it.

## 11. Dependencies
- epic_17_COMPUTED_DIAGRAMS: renderers, generators, exports, gallery,
  infrastructure nodes.
- epic_19_CALL_GRAPH_AND_REQUEST_FLOW (partial): call paths for sequence
  diagrams and call edges for question diagrams. Only ticket 4 waits for
  it, so it is not on the `Depends On:` line.
- epic_10_ASK_LOCAL_AI: providers, the inference host, LangGraph.js flows
  and retrieval.
- epic_11_REMOTE_AI_WITH_GUARD: the guard node and `guard_log`.
- epic_12_AI_EXPLANATIONS: the on-request explanation pattern and storage
  conventions.
- epic_16_SEMANTIC_RETRIEVAL (optional): the retrieval mode for question
  diagrams.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md (§3 AI orchestration rules, §5)
- screen spec: docs/References/Ombuto Codebase Insight prototype/design_handoff_codebase_insight/README.md (§12 Diagrams, Architecture C4 view)
- data_model: docs/Data Model/Schema.ddl
- style_guide: no StyleGuide.md yet; design tokens are in src/renderer/assets/ds/
- epic: epic_18_AI_ASSISTED_DIAGRAMS.md

## 13. Implementation Notes
Before modifying a module, use `docs/Code Map/codemap.json` to answer three questions:

1. What calls it?
2. What does it affect?
3. Which tests cover it?

Do NOT regenerate the code map inside a feature ticket. Mid-epic the map is expected to lag the code, and that drift is normal. If the map is missing, stale, or cannot answer the three questions, read the affected code directly and record in the ticket notes which questions it could not answer. The epic's final closeout ticket regenerates `codemap.html`, `codemap.json`, and `codemap.lock` together.

Suggested tickets (complexity: high, about 9 tickets):
1. Spike: measure domain map and C4 generation with the default embedded
   model and set skeleton caps (revises NFR-035).
2. Diagram graph, output schemas, validator and `ai_diagram` storage (back
   end, schema change).
3. Skeleton builders for domain map, C4 and annotation, and the
   known-externals table (back end).
4. Skeleton builders for sequence (Epic 19 paths) and question diagrams
   (back end).
5. IPC with streamed progress and cancel (scaffolding).
6. Gallery AI cards, notice strip, generate options and Annotate panel
   (front end).
7. Architecture C4 · Containers on real data (front end).
8. AI-assisted markers in exports (front end).
9. Closeout: end-to-end check and code map regeneration.

Ticket 4 depends on Epic 19 being done. Tickets 1–3 and 5–7 do not.
