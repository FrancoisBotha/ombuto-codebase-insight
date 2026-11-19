# Epic 10: Ask the Codebase (Local AI)

Status: TICKETS
Owner: human
Created: 2026-11-15
Last Updated: 2026-11-19
Depends On: epic_02_FUNCTION_COMPLEXITY

---

## 1. Purpose
Let the user ask questions about their code and get answers that cite real
lines, using a local model so nothing leaves the machine. The default model
runs **embedded in the app** (llama.cpp through `node-llama-cpp`), so Ask
works without installing anything else. Ollama stays available as an
optional second local provider.

This epic builds the AI service that the remote providers (Epic 11),
explanations (Epic 12), CLIs (Epic 13) and semantic retrieval (Epic 16)
reuse:
- a separate inference process for embedded models;
- a provider interface with two local providers, Embedded and Ollama;
- the Ask pipeline as a LangGraph.js graph: retrieve from the database,
  build the prompt, generate, validate citations, store in `ai_*`.

**Working increment:** On a machine without Ollama, a user opens Settings →
LLM Provider → Local · Embedded and downloads the default model
(Qwen2.5-Coder-3B-Instruct, about 2 GB). They then ask a question on Ask the
Codebase and watch the answer stream in. The answer is clearly labelled AI,
and its citation chips open the exact cited lines in the preview pane.
Nothing but the model download touches the network.

## 2. User Story
As a developer learning a codebase,
I want to ask "where is X handled?" and get an answer that points at the
exact lines, without setting up a model server,
So that I can check the answer myself instead of trusting it blindly.

## 3. Scope
- **In Scope:**
  - **Embedded runtime.** `node-llama-cpp` runs in its own Electron
    `utilityProcess` (the inference host), never in main or the renderer.
    It loads one model at a time, streams tokens and supports cancel. It
    uses the GPU (Vulkan, CUDA or Metal) when one is detected and falls
    back to CPU. Context size and threads are derived from free RAM and
    cores. If the host crashes or runs out of memory, main reports it and
    restarts the host on the next request.
  - **Model registry and downloader.**
    - A curated registry ships with the app as `resources/models/registry.json`.
      Each entry has an id, display name, Hugging Face URL, size, SHA-256,
      licence, minimum RAM and context length.
    - Entries: Qwen2.5-Coder-3B-Instruct Q4_K_M (**default**),
      Qwen2.5-Coder-1.5B-Instruct Q4_K_M (low-memory machines) and
      Qwen2.5-Coder-7B-Instruct Q4_K_M (strong GPU).
    - Downloads go to `<userData>/models/`. They show progress, resume from
      a partial file, can be cancelled, and are verified against SHA-256
      before first load. A mismatch deletes the file and says why.
    - Models can be deleted. Only registry URLs are downloaded, and models
      are never bundled in the installer.
  - **Provider interface.** `generate({ messages, stream, signal, format })`
    plus `describe()` (name, model, badge). Two implementations:
    - Embedded, the default.
    - Ollama, optional: endpoint, model list from `/api/tags`, Test, and a
      loopback endpoint only (NFR-017).

    The active provider and its settings are persisted in `electron-store`.
  - **Retrieval** in main, from the database only: FTS5 over
    `raw_content_fts` plus the `raw_symbol` name index, ranked and trimmed
    to a snippet budget sized to the active model's context. The repo is
    never read directly. Epic 16 adds a semantic leg to this same step.
  - **Ask graph** (LangGraph.js), with these nodes:
    1. `retrieve`
    2. `buildPrompt`, with numbered snippets (path, blob, line range) and a
       strict citation format.
    3. `generate`, which streams through the provider.
    4. `validateCitations`, which parses leniently and checks each citation
       against `raw_blob_content` line counts.
    5. `retry`, run at most once, with a correction message, when no
       citation is valid.
    6. `store`, which writes `ai_answer` and `ai_citation`.

    Nodes are fixed code: the model does not choose tools. The graph's
    state carries the question, snippets, partial answer and citations. The
    graph is where Epic 11 inserts the guard node and Epic 16 the semantic
    retrieval leg.
  - **Ask screen on real data:**
    - The model pill and starter questions.
    - Thinking steps, which are the graph's node events.
    - Streamed answers with citation chips, and a preview pane with the
      cited lines highlighted.
    - The "Grounded in N files · M lines read" footer, Stop (cancel) and
      follow-ups.
    - Error states: no model downloaded (with Download), model failed to
      load or out of memory (with a suggested smaller model), and Ollama
      isn't responding (with Retry and LLM Settings).
  - "Ask About File" (Files) and Ask (Hotspots inspector) pre-fill a
    question scoped to that file. ⌘J opens Ask.
  - Privacy badge: "Local · Embedded" or "Local · Ollama".
- **Out of Scope:**
  - OpenRouter, Direct API and the outbound guard (Epic 11).
  - Local CLI providers and the local-LLM guard tier (Epic 13). The guard
    tier will reuse this epic's provider interface.
  - Embeddings and semantic retrieval (Epic 16).
  - Hotspot and commit explanations, and module summaries (Epic 12).
  - Choosing tools or running agents with the model, and anything else in
    LangChain beyond LangGraph orchestration. We don't use LangChain's
    model wrappers: providers are our own thin interface.
  - An installer. The project doesn't package one yet. The spike (ticket
    1) records what packaging will need (unpacking native binaries,
    choosing a GPU backend) for the epic that adds it.

## 4. Functional Requirements
1. FR-061: Settings → LLM Provider → Local · Embedded lists the registry's
   models with size, licence and minimum RAM. It downloads a model with
   progress, resume, cancel and SHA-256 verification, selects the active
   model, and deletes a downloaded model. The default is
   Qwen2.5-Coder-3B-Instruct Q4_K_M. Choices persist.
2. FR-062: The AI service retrieves candidate snippets for a question from
   `raw_content_fts` and `raw_symbol` for the current commit, ranks them,
   and trims them to a snippet budget that fits the active model's
   context.
3. FR-063: The Ask graph sends the question and snippets to the active local
   provider and streams the answer to the Ask screen. Stop cancels it. It
   parses the citations, validates each one against real lines in
   `raw_*`, marks invalid ones, and retries once with a correction when
   none is valid.
4. FR-064: Each answer and its citations are stored in `ai_answer` and
   `ai_citation` with provider, model and commit. Previous answers for the
   repo reload when Ask is reopened.
5. FR-065: The Ask screen shows real conversations: starters, thinking
   steps, streamed answers with citation chips that load the cited lines
   with highlight in the preview, the grounding footer, and Stop. It has
   error states for "no model downloaded", "model failed to load" and
   "Ollama isn't responding", each with its own action.
6. FR-066: "Ask About File" in Files, Ask in the Hotspots inspector, and ⌘J
   open Ask with a question pre-filled for that file.
7. FR-067: The title-bar privacy badge shows "Local · Embedded" or "Local ·
   Ollama" for the active local provider.
8. FR-098: Ollama is an optional provider. Settings → LLM Provider → Local ·
   Ollama sets the endpoint and model (listed from the server), tests the
   connection and makes Ollama the active provider. The settings persist.
9. FR-099: The embedded runtime uses a detected GPU (Vulkan, CUDA or Metal)
   and otherwise the CPU. Settings shows the backend in use and offers
   "Use CPU only". Context size and thread count are derived from
   available RAM and cores, and a model whose minimum RAM exceeds the
   machine is marked as not recommended.

## 5. Non-Functional Requirements
1. NFR-016: AI output is rendered as sanitised Markdown with no raw HTML,
   is display-only and is never executed. Repo content can contain prompt
   injection, so links and code in answers are inert text.
2. NFR-017: Only a loopback Ollama endpoint (`localhost`, `127.0.0.1`,
   `::1`) is accepted. A non-loopback endpoint would send code off the
   machine without the guard. It is rejected with an explanation until
   Epic 11 routes it through the guard.
3. NFR-018: No code in `raw_*`, `metric_*` or `report_*` paths reads
   `ai_*`. The schema test and a module-boundary test enforce it.
4. NFR-026: Inference runs only in the inference host process. A crash,
   out-of-memory or hang there never takes down main or the renderer.
   Cancel stops token generation within 1 second, and a hung generation
   can be ended by killing the host.
5. NFR-027: The embedded provider makes no network requests. The only
   network traffic this epic adds is model downloads, which are HTTPS GETs
   to URLs in the bundled registry and are verified against SHA-256 before
   load.
6. NFR-028: With the default model at the default snippet budget on a
   typical laptop, the answer starts streaming within 20 seconds on CPU
   only and within 5 seconds with a supported GPU. The spike measures
   both and may revise these targets before the build tickets start.

## 6. UI/UX Notes
- Remove the Prototype banner from Ask and from Settings' Local · Embedded
  and Local · Ollama panes. The other provider tabs keep it.
- Every answer uses the AI block pattern (dashed indigo border,
  `mdi-creation` eyebrow, "verify before acting" footnote).
- Invalid citations render as struck-through chips with a "lines not found"
  tooltip.
- Settings model rows show: name, size, licence, "Recommended for this
  machine", and Download / progress bar / Cancel / Use / Delete. The
  first-run Ask screen offers "Download Qwen2.5-Coder 3B (≈2 GB)" inline.

## 7. Data Model Impact
- Writes `ai_answer` and `ai_citation`. `provider` is `embedded` or
  `ollama`; `model` is the registry id or Ollama model name.
  `guard_log_id` is NULL (local provider).
- No schema change. Model files, the registry and provider settings live
  outside `insight.db`.

## 8. Integration Impact
- New dependencies (approved 2026-11-19): `node-llama-cpp`, for the
  embedded runtime and its prebuilt llama.cpp binaries, and
  `@langchain/langgraph`, for the Ask graph only.
- Inference host: a second `utilityProcess` next to the pipeline worker,
  with a message protocol for load, generate (streamed), cancel, unload
  and status.
- Ollama HTTP API (`/api/tags`, `/api/chat`) over loopback, for the
  optional provider.
- Hugging Face HTTPS downloads for registry models.
- New IPC for models (list, download, progress, cancel, delete, select),
  providers (settings, test), and Ask (start, stream events, cancel,
  history).
- `mock/screens/ask.js` is deleted.

## 9. Acceptance Criteria
- [ ] The application builds and runs. On a machine without Ollama, a user
      can download the default model, ask a question about their real
      repo, watch the answer stream in and open the cited lines from it,
      end to end, without any other epic beyond 1–2 being complete.
- [ ] With Ollama running and selected, the same flow works and the badge
      says "Local · Ollama".
- [ ] A fabricated citation is stored with `is_valid = 0` and shown as
      invalid (test with a stubbed provider).
- [ ] A corrupted download fails SHA-256 verification and is deleted.
- [ ] Stop ends generation within 1 second, and killing the inference host
      mid-answer shows an error without crashing the app.
- [ ] A non-loopback Ollama endpoint is refused (NFR-017).
- [ ] Markdown with HTML and script in an answer renders as inert text.
- [ ] `npx vitest run` passes. Providers are stubbed in unit tests, and a
      separate opt-in test lane runs the real embedded runtime with the
      1.5B model.

## 10. Risks & Unknowns
- Small local models follow citation formats poorly. Use a strict format,
  a lenient parser and one corrective retry, and show invalid citations
  rather than hide them.
- CPU-only speed. Ombuto Cabinet measured about 5 tokens/s for a 1.5B model
  in a Rust build of llama.cpp. Prompt processing of a large snippet budget
  dominates the time to first token. The spike measures this, and the
  snippet budget scales with the hardware.
- Memory on 8 GB machines. The 3B model needs about 3–4 GB with context.
  Recommend 1.5B when free RAM is low, and never load two models at once.
- `node-llama-cpp` versions. Pin an exact version, because a bump changes
  llama.cpp. GPU prebuilds and their size affect a future installer, and
  the spike records them.
- LangGraph.js weight. Use only `@langchain/langgraph` and its core
  peer. If it proves heavy in the spike, the graph is small enough to
  write by hand behind the same node interface.

## 11. Dependencies
- epic_02_FUNCTION_COMPLEXITY: `raw_symbol` for the symbol index. FTS comes
  from Epic 1. Ask works without history; Hotspots' Ask button needs Epic 3
  but degrades gracefully.
- Reference implementation: `C:\dev\build\ombuto-cabinet`:
  - registry with checksums: `shared/models/registry.json`;
  - resumable, SHA-256-checked downloader:
    `core/crates/models/src/downloader.rs`;
  - RAM-based context and thread limits:
    `core/crates/resource/src/lib.rs`;
  - measurements: `docs/Epics/llmbe_017_measurement.md`.

  Cabinet runs llama.cpp in a Rust sidecar; this app uses `node-llama-cpp`
  instead (Architecture §4).

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md (§3 AI service, §4 embedded runtime, lexical retrieval and LangGraph, §5 renderer hardening and network)
- screen spec: docs/References/Ombuto Codebase Insight prototype/design_handoff_codebase_insight/README.md (Ask the Codebase, Settings)
- data_model: docs/Data Model/Schema.ddl
- style_guide: no StyleGuide.md yet; design tokens are in src/renderer/assets/ds/
- epic: epic_10_ASK_LOCAL_AI.md

## 13. Implementation Notes
Before modifying a module, use `docs/Code Map/codemap.json` to answer three questions:

1. What calls it?
2. What does it affect?
3. Which tests cover it?

Do NOT regenerate the code map inside a feature ticket. Mid-epic the map is expected to lag the code, and that drift is normal. If the map is missing, stale, or cannot answer the three questions, read the affected code directly and record in the ticket notes which questions it could not answer. The epic's final closeout ticket regenerates `codemap.html`, `codemap.json`, and `codemap.lock` together.

Tickets (ASK-001 … ASK-010):
1. Spike: `node-llama-cpp` in a `utilityProcess` on Windows. Measure load
   time, time to first token and tokens per second (CPU and GPU) for the
   1.5B and 3B models, cancel latency, LangGraph.js footprint and packaging
   needs. Record the results in this epic (§14) and confirm or revise
   NFR-028.
2. Model registry, downloader and model store (back end).
3. Inference host process and the Embedded provider behind the provider
   interface (back end).
4. Ollama provider with the loopback check (back end).
5. Retrieval: FTS5 and symbol ranking with a context-sized snippet budget
   (back end).
6. Ask graph (LangGraph.js): prompt, streamed generation, citation
   validation and retry, storage in `ai_*` (back end).
7. IPC, preload and data-seam functions for models, providers and Ask
   (scaffolding).
8. Settings → LLM Provider: Local · Embedded model manager, Local · Ollama,
   and the privacy badge (front end).
9. Ask screen on real data, plus entry points from Files, Hotspots and ⌘J
   (front end).
10. Closeout: end-to-end check and code map regeneration.

## 14. Spike Results
To be filled in by ASK-001.
