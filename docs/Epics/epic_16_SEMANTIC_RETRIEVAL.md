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
1. NFR-029 (revised by SEMRET-001; it was 5 minutes): the first embedding of
   a repo of about 100k lines completes within 15 minutes on CPU only on a
   typical laptop. It runs after the report is ready and blocks neither the
   report nor lexical Ask. It shows per-chunk progress on Indexing and adds
   no time to re-analysis when no blob changed. The measurements are in
   §13.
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
- Vector table size: measured at about 4.1 KB per chunk (768 float32
  dimensions plus row data) in SEMRET-001. A large monorepo may need int8
  vectors, which measured at about 1 KB per chunk.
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

### SEMRET-001 decision record: embedding model and vector search

Measured 2026-11-19 by the spike in `scripts/spikes/semret-001/` (README
there). The raw numbers are in `scripts/spikes/semret-001/results.json`.

**Setup.** Windows 11, AMD Ryzen 7 H 255 (8 cores, 16 threads), 31 GB RAM,
Node 24.22.3, node-llama-cpp 3.22.3, CPU only. The models ran in
`embedHost.mjs`, a draft of the inference host's `embed` op. It speaks the
Epic 10 host protocol and loads models the same way:
`getLlama({ gpu: false, build: 'never' })`, with 7 threads from
`deriveThreads()`. The bench forks it as a Node child process.

**Fixture.** `tests/fixtures/semantic/` holds 15 files in five languages
(JS, TS, Python, Go, Java), which make 57 chunks. It has 42 paraphrased
questions, each with one target function. No question uses any part of its
target's name (a unit test enforces this). The bench measures recall in two
ways:

- on the fixture alone;
- with this repo's `src/` (268 files, 47,816 lines, 4,142 chunks) added as
  distractors.

A hit is a result in the target file whose line range overlaps the target.
The lexical leg is the real Epic 10 `retrieve()` over a seeded `insight.db`.

#### Recall and speed (AC1–AC3)

| Candidate (Q8_0 GGUF) | Dims | R@1 / R@5 / R@10, fixture | R@1 / R@5 / R@10, with distractors | MRR, with distractors | Chunks/s (CPU) | Est. for 100k lines |
|---|---|---|---|---|---|---|
| **jina-embeddings-v2-base-code** (161M) | 768 | 0.71 / 0.95 / 1.00 | **0.52 / 0.69 / 0.81** | **0.61** | 9.9 | 874 s |
| Qwen3-Embedding-0.6B | 1024 | 0.69 / 0.95 / 1.00 | 0.38 / 0.64 / 0.74 | 0.50 | 3.1 | 2,793 s |
| CodeRankEmbed (137M) | 768 | 0.62 / 0.93 / 0.98 | 0.21 / 0.45 / 0.62 | 0.32 | 9.5 | 914 s |
| nomic-embed-text-v1.5 (137M, general-text baseline) | 768 | 0.52 / 0.76 / 0.93 | 0.21 / 0.36 / 0.43 | 0.27 | 9.6 | 898 s |
| Lexical leg (Epic 10 FTS5 + symbols) | — | 0.24 / 0.31 / 0.31 | 0.02 / 0.14 / 0.17 | 0.07 | — | — |

Notes on the table:

- With distractors, jina finds 24 of the 42 targets in its top 5 that the
  lexical leg misses there.
- Hybrid (RRF, c = 60, overlapping ranges merged) with jina scored R@5 0.69
  and R@10 0.74. That is no better than semantic alone on this
  paraphrase-only fixture, because the lexical leg contributes mostly
  noise here. Ticket 4 should keep the semantic list first on ties and
  measure fusion on questions that use the code's own words.
- The time estimate uses the chunk density of this repo's `src/`: 0.0866
  chunks per line, so about 8,660 chunks for 100k lines. Chunks average
  158 tokens with jina.

**Speed tuning (jina, 600 chunks).** The measured speeds were:

- 7 threads (the host default): 11.4 chunks/s
- 8 threads: 11.6 chunks/s
- 16 threads (SMT): 11.1 chunks/s
- two hosts with 4 threads each: 12.0 chunks/s
- 7 threads with a 256-token cap: 12.3 chunks/s

Embedding is compute-bound. No setting gains more than 8%.

**NFR-029: revised.** On CPU, a 100k-line repo takes about 13 to 15 minutes
(760 to 874 s) with the fastest good model, and no candidate gets close to 5
minutes. The revised target in §5 is 15 minutes for the first embedding, in
the background, with no time added when no blob changed.

#### Storage and query latency (AC4)

These figures are for 768 dims, top-10 over 30 queries. The brute-force
"load" time is a one-off read of every vector BLOB from SQLite into a
`Float32Array`.

| Chunks (≈ repo lines) | Brute-force cosine p50 / p95 | Brute-force load, resident | sqlite-vec 0.1.9 `vec0` p50 / p95 | Bytes/chunk: float32 table / int8 table / vec0 |
|---|---|---|---|---|
| 1,000 (≈ 12k) | 0.6 / 1.0 ms | 5 ms, 3 MB | 2.4 / 2.7 ms | 4,112 / 1,032 / 3,199 |
| 10,000 (≈ 115k) | 5.9 / 6.4 ms | 56 ms, 29 MB | 24.1 / 27.4 ms | 4,106 / 1,027 / 3,175 |
| 50,000 (≈ 580k) | 32.3 / 43.9 ms | 348 ms, 147 MB | 113.8 / 124.4 ms | 4,106 / 1,027 / 3,110 |
| 150,000 (≈ 1.7M) | 92.5 / 141.6 ms | 1,307 ms, 440 MB | 341.3 / 393.9 ms | 4,106 / 1,027 / 3,110 |

- The two mechanisms returned the same top 10 at every size.
- sqlite-vec 0.1.x `vec0` is itself an exhaustive scan, and was 3.5 to 4
  times slower than a JS scan.
- The vec0 bytes/chunk figure excludes the chunk metadata (about 70 bytes
  per row), which would still need a `raw_*` table.

#### Licences (AC5)

All four candidates allow redistribution of the downloaded weights.

| Candidate | Licence | Publisher of the GGUF |
|---|---|---|
| jina-embeddings-v2-base-code | Apache-2.0 | ggml-org (llama.cpp maintainers) |
| Qwen3-Embedding-0.6B | Apache-2.0 | Qwen (first party) |
| CodeRankEmbed | MIT | community upload; no first-party GGUF exists |
| nomic-embed-text-v1.5 | Apache-2.0 | Nomic AI (first party) |

Two models were rejected without a run:

- nomic-embed-code: 7B parameters (4.4 GB at Q4), so not small.
- embeddinggemma-300m: the Gemma Terms of Use add use restrictions.

#### Decision (AC6)

- **Model:** jina-embeddings-v2-base-code, Q8_0.
  - URL: `https://huggingface.co/ggml-org/jina-embeddings-v2-base-code-Q8_0-GGUF/resolve/main/jina-embeddings-v2-base-code-q8_0.gguf`
  - File: `jina-embeddings-v2-base-code-q8_0.gguf`, 172,869,280 bytes.
  - SHA-256: `3bd1722f09350209aa3ada93df55882666c58194bfbbbe81c30545d731cb4e7a`
  - 768 dimensions; trained context 8192 (the spike used a 2048 context).
  - Licence: Apache-2.0 (https://huggingface.co/jinaai/jina-embeddings-v2-base-code).
  - It needs no query or document prefix.
  - Vectors are unit-normalised, so cosine is a dot product.
- **Vector search:** brute-force cosine in the pipeline worker / Ask. Vectors
  are stored as float32 BLOBs (768 × 4 = 3,072 bytes) in a `raw_*` chunk
  table, and the matrix is read once per commit and cached. No sqlite-vec and
  no new native dependency, so **AC7's approval stop does not apply.**
- **Lever for large monorepos:** int8 vectors (about 1 KB per chunk, 4×
  less resident memory). This was not needed at the measured sizes, and its
  effect on recall was not measured.
- **Chunking** (`scripts/spikes/semret-001/chunker.mjs`, `CHUNK_PARAMS`):
  - One chunk per outermost `raw_symbol` range of at most **80** lines
    (`maxSymbolLines`). A longer symbol descends into its child symbols. A
    long symbol with no children is cut into 80-line windows overlapping by
    **10** lines.
  - Lines no symbol chunk covers, including files without symbols, become
    line windows of **40** lines (`windowLines`) overlapping by **10**
    (`windowOverlap`). A run needs at least **3** non-blank lines
    (`minGapLines`) to become a window.
  - The text embedded is `path (kind name)` on the first line, then the code.
    It is capped at **512** tokens (`maxChunkTokens`). 8.5% of real chunks
    hit the cap.
