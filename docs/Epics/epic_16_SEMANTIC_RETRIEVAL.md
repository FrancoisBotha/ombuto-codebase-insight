# Epic 16: Semantic Retrieval (Embedded Embeddings)

Status: NEW
Owner: human
Created: 2026-11-19
Last Updated: 2026-11-19 (retrieval mode toggle added)
Depends On: epic_10_ASK_LOCAL_AI

---

## 1. Purpose
Make Ask find code by meaning, not only by shared words. "Where do we
retry failed payments?" should find `scheduleChargeAttempt()` even though
no word matches. Epic 10 retrieves lexically (FTS5 plus the symbol index).
This epic adds an embedded embedding model and a vector leg, and merges
both into hybrid retrieval.

Architecture §4 chose lexical retrieval partly because embeddings needed a
separate model server. With the embedded runtime from Epic 10, they don't.
Lexical retrieval stays the base: it is exact, cheap and needs no model.

**Working increment:** After downloading the embedding model and
re-analysing, a user's paraphrased question returns a cited answer from
files that the lexical leg alone did not retrieve. Ask shows which
snippets came from the semantic leg. The user can switch the same question
between Lexical, Semantic and Hybrid retrieval and compare the answers.

## 2. User Story
As a developer who doesn't know a codebase's vocabulary yet,
I want Ask to find code by what it does, not only by the words in it,
So that I get grounded answers even when I guess the wrong names.

## 3. Scope
- **In Scope:**
  - **Embedding model:** a code-capable GGUF embedding model run by the
    Epic 10 inference host (`node-llama-cpp`), added to the model registry
    with SHA-256. It is downloaded on demand like chat models and is
    optional: without it, Ask stays lexical. The exact model is chosen in
    ticket 1 from small code-capable candidates (for example
    nomic-embed-code-class or jina-code-class GGUF models), by measured
    recall on a fixture and by indexing speed.
  - **Chunking:** by function and class, using `raw_symbol` and
    `raw_function` ranges from the tree-sitter parse, with a line-window
    fallback for files without symbols. Each chunk records path, blob and
    line range, so a hit maps straight to a citation.
  - **New pipeline stage**, "Embed code", after Transform. It is optional
    and off unless the model is downloaded and "Semantic search" is on.
    It embeds chunks keyed by blob SHA, so unchanged blobs are never
    re-embedded (Epic 14's incremental rule). A failure marks the stage
    failed and never fails the run.
  - **Vector storage** in `insight.db`. A `raw_*`-layer table holds the
    chunks and their vectors. The search mechanism, sqlite-vec or
    brute-force cosine in the worker, is chosen in ticket 1 by repo-size
    measurement.
  - **Hybrid retrieval:** a `semanticRetrieve` leg in the Epic 10 Ask graph
    runs next to `retrieve`. Results merge by reciprocal-rank fusion
    within the same snippet budget, and duplicate or overlapping line
    ranges are merged.
  - **Retrieval mode toggle.** There are three modes:
    - **Lexical:** FTS5 and symbols only, as in Epic 10.
    - **Semantic:** vectors only.
    - **Hybrid:** both legs, fused.

    The default mode is set in Settings → Analysis → Semantic search. It is
    Hybrid when the embedding model and vectors are present, and Lexical
    otherwise. On Ask, a segmented control next to the model pill
    overrides the mode for the next question. "Ask again with…" on an
    answer re-runs the same question in another mode, so the answers can
    be compared side by side. The graph routes on the mode: Lexical skips
    `semanticRetrieve`, Semantic skips `retrieve`, and Hybrid runs both
    and fuses. Semantic and Hybrid are disabled, with the reason as a
    tooltip, when the model is not downloaded or the repo has no vectors
    yet.
  - **Mode on each answer:** every answer records the mode it used and
    shows it as a chip ("Lexical", "Semantic", "Hybrid").
  - **Ask screen:** a thinking step "Searched by meaning: N matches", and a
    small marker on snippets and citations that came from the semantic
    leg.
  - **Settings → Analysis:** a "Semantic search" toggle with the embedding
    model's download state.
- **Out of Scope:**
  - Remote embedding APIs. Vectors are computed only on this machine.
  - Using embeddings for anything but Ask retrieval: no clustering, no
    duplicate detection, no module summaries.
  - Re-ranking with a cross-encoder model.

## 4. Functional Requirements
1. FR-100: The model registry includes at least one embedding model.
   Settings → Analysis → Semantic search downloads it (with the Epic 10
   download behaviour), turns embedding on or off for all repos, and sets
   the default retrieval mode: Lexical, Semantic or Hybrid. When the model
   or vectors are missing, the effective default is Lexical.
2. FR-101: When semantic search is on and the model is present, the "Embed
   code" stage chunks every included text blob by symbol, with a
   line-window fallback, and stores one vector per chunk keyed by blob SHA
   and line range. Blobs already embedded with the same model are skipped.
3. FR-102: Ask retrieval follows the selected mode. Lexical runs only the
   FTS5 and symbol leg. Semantic runs only the vector leg. Hybrid runs both
   and merges them by reciprocal-rank fusion within the snippet budget.
   Each snippet records which leg produced it. When Semantic or Hybrid is
   unavailable, Ask runs Lexical and says so in its thinking steps.
4. FR-103: The Ask screen marks snippets and citations found by the
   semantic leg and shows the semantic match count as a thinking step.
5. FR-104: The Ask screen has a retrieval mode control (Lexical / Semantic
   / Hybrid) that overrides the default for the next question. Each answer
   shows and stores the mode it used, and offers "Ask again with…" to
   re-run the question in another mode. Unavailable modes are disabled
   with the reason.

## 5. Non-Functional Requirements
1. NFR-029: Embedding a repo of about 100k lines completes within 5 minutes
   on CPU only on a typical laptop, shows per-chunk progress on Indexing,
   and adds no time to re-analysis when no blob changed. Ticket 1 confirms
   this target.
2. NFR-030: Code and vectors never leave the machine. The embedding model
   runs only in the inference host, and the only network traffic is the
   registry download.

## 6. UI/UX Notes
- The semantic marker is a small `mdi-vector-link` icon with the tooltip
  "Found by meaning".
- The retrieval mode control is a three-way segmented control (Lexical ·
  Semantic · Hybrid) beside the model pill. The answer's mode chip sits in
  the AI block eyebrow next to the provider and model.
- Indexing lists "Embed code" as a skippable stage with the reason when
  skipped ("Semantic search is off" or "Embedding model not downloaded").

## 7. Data Model Impact
- `ai_answer` gains `retrieval_mode` (TEXT: `lexical`, `semantic` or
  `hybrid`). Answers from before this epic read as `lexical`.
- New `raw_*` table(s) for code chunks and vectors (path, blob, line
  range, model id, vector), plus any sqlite-vec virtual table if ticket 1
  picks it. Update `Schema.ddl` and `SCHEMA_VERSION` in the same ticket,
  following the CLAUDE.md layer rules. Vectors are extracted facts about
  blobs for a given model, so they sit in `raw_*`, not `ai_*`. If review
  disagrees, stop and ask (CLAUDE.md: architecture-affecting change).

## 8. Integration Impact
- Inference host (Epic 10): an `embed` message next to `generate`. The
  pipeline worker sends it batches during "Embed code" without blocking
  Ask.
- Possibly `sqlite-vec` (a native SQLite extension), which needs approval
  in ticket 1 if chosen.
- The Ask graph gains the `semanticRetrieve` node and a fusion step.

## 9. Acceptance Criteria
- [ ] The application builds and runs. With semantic search on, a
      paraphrased question on a fixture repo retrieves and cites a
      function that the lexical leg misses, end to end.
- [ ] With semantic search off, or without the model, Ask behaves exactly
      as in Epic 10.
- [ ] The same question asked in Lexical, Semantic and Hybrid mode runs the
      matching graph legs (verified with node events in a test), stores
      each answer's `retrieval_mode`, and shows the mode chip; Semantic and
      Hybrid are disabled with a reason when no vectors exist.
- [ ] Re-analysis after a change to one file re-embeds only that blob's
      chunks.
- [ ] `npx vitest run` passes, including `tests/unit/schema.test.js`.

## 10. Risks & Unknowns
- The inference host is shared: embedding during indexing competes with
  Ask. Embedding yields to generate requests.
- Vector table size: about 1.5 KB per chunk at 384 dimensions. A large
  monorepo may need sqlite-vec or quantised vectors.
- Embedding-model licences must allow redistribution of downloads; record
  them in the registry.

## 11. Dependencies
- epic_10_ASK_LOCAL_AI: inference host, model registry and downloader, Ask
  graph.
- epic_02_FUNCTION_COMPLEXITY: symbol and function ranges for chunking.
- epic_14_FAST_REANALYSIS_AND_TRENDS: the incremental extraction rules the
  new stage follows.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md (§4 retrieval)
- data_model: docs/Data Model/Schema.ddl
- epic: epic_16_SEMANTIC_RETRIEVAL.md

## 13. Implementation Notes
Before modifying a module, use `docs/Code Map/codemap.json` to answer three questions:

1. What calls it?
2. What does it affect?
3. Which tests cover it?

Suggested tickets (created when this epic moves to TICKETS):
1. Spike: choose the embedding model and vector search (recall on a fixture,
   indexing speed, storage size).
2. Registry entry and `embed` support in the inference host (back end).
3. Chunking and the "Embed code" stage, with a schema change (back end).
4. Hybrid retrieval: `semanticRetrieve` node, fusion, mode routing in the
   graph and `ai_answer.retrieval_mode` (back end, schema change).
5. Settings (embedding on/off, default mode), Indexing stage, Ask mode
   control, mode chip, "Ask again with…" and semantic markers (front end).
6. Closeout: end-to-end check and code map regeneration.
