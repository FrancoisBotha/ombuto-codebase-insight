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
6. NFR-028: With the default model already loaded and the default snippet
   budget (3,000 prompt tokens), on a typical laptop the answer starts
   streaming within 20 seconds on CPU only and within 8 seconds with a
   supported GPU (integrated GPUs included). The snippet budget scales down
   on slower hardware so that the target holds. Model load is shown as its
   own step and isn't counted. (Revised by ASK-001. Measured 17.9 s on CPU
   and 5.3 s on a Vulkan integrated GPU; see §14.)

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
- [x] The application builds and runs. On a machine without Ollama, a user
      can download the default model, ask a question about their real
      repo, watch the answer stream in and open the cited lines from it,
      end to end, without any other epic beyond 1–2 being complete.
      *Evidence (ASK-010, §15):* `npm run build` succeeds. In the built
      app, with an empty user-data folder, Ask showed "No model downloaded
      yet" and "Download Qwen2.5-Coder 3B (≈2 GB)". The download took 144 s
      (2,104,932,800 bytes) and passed SHA-256. Ask on this repository
      (HEAD 28d423e, 864 files) streamed 656 tokens, and its citation chip
      opened `tests/unit/renderer/SettingsView.localEmbedded.test.js` lines
      11–20 in the preview, with those 10 lines highlighted. A later answer
      cited `src/main/models/modelDownloader.js:195–201`, a valid citation.
      Several answers had no valid citation, and one ignored the question;
      see defects ASK-011 and ASK-013.
- [x] With Ollama running and selected, the same flow works and the badge
      says "Local · Ollama".
      *Evidence (ASK-010, §15):* Settings → LLM Provider → Local · Ollama
      listed the server's 9 models. Test said "Connected to Ollama at
      http://127.0.0.1:11434: 9 models available", and Use Ollama set the
      title-bar badge and the Ask pill to "Local · Ollama". On
      `qwen2.5:1.5b-instruct-q4_K_M`, Ask streamed answers, a chip opened
      `SettingsView.localEmbedded.test.js` lines 158–169, and Stop worked.
      Stored answers have `provider = ollama`. The choice survived an app
      restart.
- [x] A fabricated citation is stored with `is_valid = 0` and shown as
      invalid (test with a stubbed provider).
      *Evidence:* `tests/unit/main/ai/askGraph.test.js` "stores a fabricated
      citation with is_valid = 0 next to a valid one" (ASK-006).
      `tests/unit/renderer/AskView.test.js` "a citation chip opens the cited
      lines highlighted in the preview; an invalid chip does not" (ASK-009).
      `tests/unit/main/ai/citations.test.js` "accepts the last line and
      rejects lines past the end (fabricated)".
- [x] A corrupted download fails SHA-256 verification and is deleted.
      *Evidence:* `tests/unit/main/models/modelDownloader.test.js` "deletes
      the file and returns a readable error on a checksum mismatch"
      (ASK-002). In the ASK-010 run, the real 3B download passed the same
      check and reached `ready`.
- [x] Stop ends generation within 1 second, and killing the inference host
      mid-answer shows an error without crashing the app.
      *Evidence (ASK-010, §15):* in the built app, Stop after 20 tokens gave
      `cancelled` 5 ms after the click on the embedded model and 8 ms on
      Ollama, with no tokens after it. Stop during prompt processing gave
      `cancelled` in 2 ms (embedded, which kills and restarts the host) and
      3 ms (Ollama). Killing the inference host's own process (by PID)
      mid-answer showed "The inference host stopped unexpectedly (exit code
      1). It will restart on the next request." 693 ms later. Main and the
      renderer stayed up, and Retry restarted the host and answered.
      *Tests:* `tests/unit/main/ai/inferenceClient.test.js`, the cancel
      cases and "a crash mid-generation rejects in-flight requests with a
      readable error; the next request restarts the host".
- [x] A non-loopback Ollama endpoint is refused (NFR-017).
      *Evidence (ASK-010, §15):* in Settings, `http://192.168.1.10:11434`
      disabled Test and Use Ollama and showed "Only a loopback endpoint is
      allowed: localhost, 127.0.0.1 or ::1 …". `providers.setSettings`
      returned `not_loopback`. *Tests:*
      `tests/unit/main/ai/providers/ollamaProvider.test.js` "refuses to
      create a provider for a non-loopback endpoint" and "can test a
      candidate endpoint before it is saved, and rejects a non-loopback one
      without a request".
- [x] Markdown with HTML and script in an answer renders as inert text.
      *Evidence:* `tests/unit/renderer/askMarkdown.test.js` "renders an HTML
      / script payload as inert text: no script, img, anchor or event
      handler" and "does not use v-html anywhere in the component".
      `tests/unit/renderer/AskView.test.js` "renders an HTML / script answer
      as inert text (NFR-016)". In the app, a prompt-injection question
      produced no `script`, `img`, `b`, anchor or `on*` element, but the
      model didn't echo the payload, so the tests are the proof.
- [x] `npx vitest run` passes. Providers are stubbed in unit tests, and a
      separate opt-in test lane runs the real embedded runtime with the
      1.5B model.
      *Evidence (ASK-010, 2026-11-19):* the opt-in lane
      (`INSIGHT_REAL_LLM=1 npx vitest run
      tests/unit/main/ai/embeddedRuntime.real.test.js`) passes with
      Qwen2.5-Coder 1.5B. The full suite: 194 files, 2,161 passed, 1 skipped
      (the opt-in lane) and **2 failed, both outside this epic**:
      - `tests/unit/worker/transform/importEdges.systems.test.js` "treats
        every import as external when there is no go.mod" fails every time,
        since CQUAL-003. Filed as CQUAL-009.
      - `tests/unit/renderer/ArchitectureView.test.js` "300-module
        synthetic graph within 2 seconds" took 2.58 s under load and passes
        on its own. Filed as MODST-009.

      Every epic 10 test passes.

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
ASK-001, measured 2026-11-19. The spike code is in `scripts/spikes/ask-001/`
(not wired into the app), and the raw numbers are in
`scripts/spikes/ask-001/results.json`. To re-run it, follow the README there.

**Verdict: no blocker. The planned approach stands.** `node-llama-cpp` runs
inside an Electron `utilityProcess` forked from main, on CPU and on the GPU
through Vulkan. One finding changes how ASK-003 implements Stop (see
Cancel below).

### Setup
- **Machine:** AMD Ryzen 7 H 255 (8 cores / 16 threads), Radeon 780M
  integrated GPU (shared memory), 29 GB RAM, Windows 11 26200.
- **Software:** Electron 45.3.2 (Node 24.22.2), `node-llama-cpp` **3.22.3**,
  `@langchain/langgraph` **1.7.5** and `@langchain/core` **1.4.2**, all pinned
  exactly in `package.json`.
- **Models:** the official Qwen GGUFs. Qwen2.5-Coder-1.5B-Instruct Q4_K_M is
  1.04 GiB (sha256 `cc324af0…3bb046`). Qwen2.5-Coder-3B-Instruct Q4_K_M is
  1.96 GiB (sha256 `724fb256…4730b7`).
- **Method:** each model × backend pair gets a fresh host process. The
  context is 4,096 tokens, temperature 0, with a cold KV cache on every run.
  The prompt is real numbered snippets from this repo, trimmed to exactly
  3,000 tokens, and the answer is capped at 128 tokens. Two runs per pair; the
  runs differed by less than 3 %.

### Install (AC1)
- `npm install` of `node-llama-cpp` ran **no native compile**. On Windows x64
  the prebuilt llama.cpp binaries come as optional dependencies
  (`@node-llama-cpp/win-x64`, `-vulkan`, `-cuda`, `-cuda-ext`, `win-arm64`).
  npm 11 didn't even run the package's `postinstall` (it isn't in
  `allowScripts`), and the binary still loaded as `buildType: prebuilt`.
- Inside the `utilityProcess` it loaded and ran with no changes. When it runs
  under Electron, `getLlama()` test-loads the binary in a child process first:
  about 550 ms for Vulkan and 20 ms for CPU.
- **Recommendation for ASK-003:** call `getLlama({ build: 'never' })`. A
  machine with no matching prebuilt then fails with a clear error instead of
  trying to compile llama.cpp.

### Speed (AC2)
Time to first token (TTFT) is measured from the generate call to the first
token, with a 3,000-token prompt.

| Model | Backend | Load (cold) | TTFT | Prompt tok/s | Decode tok/s | Peak host RAM |
|---|---|---|---|---|---|---|
| 1.5B | Vulkan (780M iGPU) | 2.3 s | **2.8 s** | ~1,080 | 45 | 2.8 GB (incl. 2.4 GB shared VRAM) |
| 1.5B | CPU (8 threads) | 1.1 s | **8.9–9.0 s** | ~335 | 35 | 1.9 GB |
| 3B (default) | Vulkan (780M iGPU) | 3.8 s | **5.2–5.3 s** | ~570 | 25 | 4.7 GB (incl. 3.4 GB shared VRAM) |
| 3B (default) | CPU (8 threads) | 1.8 s | **17.9 s** | ~168 | 19 | 3.6 GB |

- Prompt processing dominates TTFT, as Cabinet found. TTFT scales roughly
  linearly with snippet tokens, so the snippet budget is the lever.
- Decode is fast enough everywhere: at least 19 tok/s.
- Load time is the model mmap plus GPU upload, and it is separate from TTFT.
  Load once and keep the model resident between questions.
- Peak RAM is the host's peak working set, from both
  `process.resourceUsage().maxRSS` and Electron `getAppMetrics()`, which
  agree. On this iGPU the "VRAM" is shared system RAM, so the Vulkan rows
  count it in the working set. The 3B model at 4k context fits the epic's
  3–4 GB estimate on CPU.

### Cancel and kill (AC3)
- **During decode**, cancelling through the `AbortSignal` stops in **21 ms**
  (1.5B) and **40 ms** (3B), measured main → host → `done` back in main. This
  is well under the 1 s target.
- **During prompt processing, the `AbortSignal` isn't honoured.**
  node-llama-cpp 3.22.3 checks the signal only between generated tokens, so
  a Stop sent while the 3,000-token prompt is being evaluated waits until
  evaluation finishes: up to 2.5 s (1.5B GPU) and 18.3 s (3B CPU). It also
  rejects with an `AbortError` even with `stopOnAbortSignal: true`, and the
  host must treat that as a clean cancel.
- **Killing the host mid-generation is safe.** `child.kill()` ended it in
  3.5 ms. Main's process id didn't change, its heartbeat kept ticking (max
  event-loop lag 13 ms), and the pending request simply never completes, so
  main must reject it on the host's `exit`. A fresh host was forked, loaded
  the 1.5B model and generated in **1.9 s**.
- **Recommendation for ASK-003:**
  - If Stop arrives before the first token, kill and restart the host instead
    of aborting. Reload is cheap because the model file stays in the OS cache.
  - After the first token, abort through the signal.
  - This satisfies NFR-026 as written, which already allows ending a hung
    generation by killing the host.

### GPU detection (AC4)
- `getLlamaGpuTypes('supported')` returns `['vulkan', false]` here, and
  `getLlama()` with the default `gpu: 'auto'` picked **Vulkan** on the
  "AMD Radeon 780M Graphics". It tries CUDA first, then Vulkan, then CPU.
  CUDA isn't usable without an NVIDIA GPU, so it was skipped.
- `getVramState()` reports 17.4 GB total, which is shared memory. Auto
  offloaded every layer: 29 for 1.5B and 37 for 3B.
- **Force CPU** with `getLlama({ gpu: false })`. This is what "Use CPU only"
  (FR-099) should call, and the bench's CPU rows use it. Alternatively set
  the environment variable `NODE_LLAMA_CPP_GPU=false`. `llama.gpu` reports
  the backend in use (`'vulkan' | 'cuda' | 'metal' | false`) for Settings.
- Threads default to `llama.cpuMathCores`, which is 8, the physical core
  count.

### LangGraph.js (AC5)
- `@langchain/langgraph` 1.7.5 plus its `@langchain/core` 1.4.2 peer adds
  **20 packages and about 62 MB** on disk. The largest are `js-tiktoken`
  (22 MB), `@langchain/core` (12 MB), `zod` (7.7 MB), `@langchain/langgraph-sdk`
  (7.5 MB) and `langsmith` (6.9 MB).
- A cold import in Electron main took **0.54 s**.
- The 3-node toy graph (`retrieve → buildPrompt → generate`, in
  `scripts/spikes/ask-001/toyGraph.mjs`) streamed one `updates` event per node
  in order. With `streamMode: ['updates', 'custom']`, the `generate` node
  streamed every real token from the inference host as a `custom` event
  (49 events) through `config.writer`. That is exactly the "thinking steps
  plus streamed answer" shape the Ask screen needs.
- **Recommendation:**
  - Keep LangGraph and import it lazily on the first Ask, so start-up doesn't
    pay the 0.5 s.
  - It pulls in `langsmith`, which uploads traces only when
    `LANGSMITH_TRACING` / `LANGCHAIN_TRACING_V2` is set. ASK-006 must force
    tracing off so that NFR-027 holds whatever the user's environment.

### Packaging needs for a future installer (AC6)
- **Unpack from asar.** node-llama-cpp loads `.node` and `.dll` files, which
  can't load from inside an asar. Its binary resolver already rewrites
  `app.asar` to `app.asar.unpacked` under Electron. Unpack:
  - `node_modules/node-llama-cpp/bins/**`
  - `node_modules/node-llama-cpp/llama/localBuilds/**` (only if local builds
    are ever used)
  - `node_modules/@node-llama-cpp/*/**`

  The inference-host entry file itself can stay in the asar.
- **Size per Windows x64 backend** (installed, unpacked). Every backend
  package also carries its own CPU-variant `ggml-cpu-*.dll` files.

  | Package | Size | Notes |
  |---|---|---|
  | `@node-llama-cpp/win-x64` | 33 MB | CPU only |
  | `@node-llama-cpp/win-x64-vulkan` | 73 MB | `ggml-vulkan.dll` is 40 MB |
  | `@node-llama-cpp/win-x64-cuda` | 185 MB | |
  | `@node-llama-cpp/win-x64-cuda-ext` | 390 MB | the CUDA runtime fallback `ggml-cuda.dll` |
  | `@node-llama-cpp/win-arm64` | 12 MB | |
  | `node-llama-cpp` itself | 43 MB | 36 MB of this is `llama/gitRelease.bundle`, llama.cpp source used only for local builds, which can be excluded |

- **Recommendation:**
  - Ship `win-x64` and `win-x64-vulkan`, about 106 MB. Vulkan also covers
    NVIDIA and Intel GPUs.
  - Exclude the CUDA packages (575 MB), or offer them as an optional download
    later.
  - Exclude `llama/gitRelease.bundle` and the other platforms' packages.
  - The full install adds **100 packages and about 742 MB** to
    `node_modules` on Windows x64, nearly all of it the GPU binaries.
- macOS (Metal) and Linux packages exist (`mac-arm64-metal`, `linux-x64-vulkan`
  and others) but weren't measured.

### NFR-028 (AC7): revised
The CPU target is confirmed: the default 3B model with a 3,000-token budget
took 17.9 s, under 20 s. The GPU target of 5 s was just missed on an
integrated GPU (5.2–5.3 s), and a discrete GPU will beat it easily. NFR-028
is revised to:
- **within 20 s on CPU only** and **within 8 s with a supported GPU,
  integrated GPUs included**;
- both measured from the question being sent with the model already loaded,
  at the default snippet budget of **3,000 prompt tokens**.

The snippet budget must scale with measured prompt throughput: ASK-005 sizes
it so that `budgetTokens / promptTokensPerSec` stays under the target. A
slower CPU then gets fewer snippets rather than a slower answer. On a CPU
half as fast as this one, the 3B model would need about 1,500 tokens to stay
under 20 s, or the user can switch to the 1.5B model (9 s at 3,000 tokens).
Model load (1–4 s) is excluded and is shown as its own "Loading model" step.

### Recommendation
Go ahead with the epic as planned: `node-llama-cpp` 3.22.3 in a
`utilityProcess`, Qwen2.5-Coder-3B as the default and 1.5B as the low-memory
option. Changes for the build tickets:
- **ASK-003:**
  - use `build: 'never'`;
  - handle Stop before the first token by killing and restarting the host;
  - treat an `AbortError` as a cancel;
  - reject pending requests on the host's `exit`;
  - keep the loaded model resident.
- **ASK-005:** size the snippet budget from prompt throughput, measured at
  host load or from the first answer.
- **ASK-006:** import LangGraph lazily and force LangSmith tracing off.
- **Installer epic:** apply the asar-unpack list above and ship only the CPU
  and Vulkan binaries.

## 15. Closeout (ASK-010)
ASK-010, run on 2026-11-19 on the ASK-001 machine (Ryzen 7 H 255, Radeon
780M iGPU, 29 GB RAM, Windows 11), with Ollama installed. HEAD was 28d423e.

### Checks
- `npm run build` succeeds.
- Full suite (`npx vitest run`): 2,161 passed, 1 skipped, 2 failed. Both
  failures are outside this epic and are filed as CQUAL-009 and MODST-009
  (see §9).
- Opt-in lane (`INSIGHT_REAL_LLM=1`, Qwen2.5-Coder 1.5B): passes.
- Environment: the shared `node_modules` was missing `node-llama-cpp`,
  although `package.json` and the lockfile pin it. `npm install
  --ignore-scripts` in the main checkout added the 100 locked packages, as
  in §14, and changed neither file. Without this step the app's Embedded
  provider and the opt-in lane both fail with "Cannot find package
  'node-llama-cpp'".

### The run in the built app
- **Launch:** `electron .` with `--user-data-dir` set to a scratch folder,
  so the user's own settings and recents weren't touched, and a DevTools
  port to drive the screens. Only the Electron PIDs this run started were
  stopped (40044, then 15480, each with `taskkill /T /PID`). The 10
  `electron.exe` processes that were already running were still running
  afterwards.
- **Opening the repo:** this repository was analysed in about 2 minutes: 864
  files, 94 commits.
- **First run, Embedded:**
  - Ask showed the no-model state with "Download Qwen2.5-Coder 3B (≈2 GB)",
    the title-bar badge "Local · Embedded" and no Prototype banner.
  - The download showed progress from 6 % to 100 % and took 144 s for
    2,104,932,800 bytes. It passed SHA-256, and Ask was then ready.
- **Ask, Embedded (3B, Vulkan):**
  - Thinking steps appeared in this order: retrieve, buildPrompt, generate,
    validateCitations, then retry when no citation was valid, then store.
  - Answers streamed token by token.
  - Citation chips opened the cited range in the preview, with those lines
    highlighted. The footer read "Grounded in N files · M lines read ·
    verify before acting".
- **Stop and kill:**
  - **Stop after the first token:** cancelled in 5 ms, with "Stopped — this
    partial answer was not saved."
  - **Stop before the first token:** cancelled in 2 ms. The host was killed
    and restarted on the next question.
  - **Killing the host by PID mid-answer:** the "inference host stopped
    unexpectedly" error appeared in 693 ms, the app stayed up, and Retry
    answered.
- **Ollama (`qwen2.5:1.5b-instruct-q4_K_M`, Ollama on CPU, num_ctx 4096):**
  - **Settings:** listed 9 models. Test connected and "Use Ollama" made it
    active, with the badge and pill reading "Local · Ollama".
  - **Ask:** answers streamed, a chip opened the cited lines, and Stop
    cancelled in 8 ms after the first token and 3 ms before it.
  - **Errors:** an unused loopback port gave the "Ollama isn't responding"
    card with Retry and LLM Settings. The endpoint
    `http://192.168.1.10:11434` was refused.
- **Entry points:** Files → "Ask About File" opened Ask with "What does
  src/main/ai/citations.js do, and how is it used?" scoped to that file.
  Ctrl+J opened Ask.
- **Persistence:** after a restart, all 10 stored answers reloaded (6
  citation chips), and the Ollama choice persisted. Stored rows carry
  `provider` (`embedded` or `ollama`), the model id and the commit.

### NFR-028 timings (model already loaded, measured send → first token)
| Backend | Context | Snippet budget | Time to first token | Target |
|---|---|---|---|---|
| Vulkan (780M iGPU), 3B | 2,048 (low free RAM) | 3,000 est. | 3.3 s | 8 s |
| Vulkan (780M iGPU), 3B | 8,192 | 3,000 est. | 6.5 s, 8.1 s | 8 s |
| CPU only (7 threads), 3B | 8,192 | 3,000 est. | **25.8 s** | 20 s |
| Ollama CPU, 1.5B | 4,096 | 3,000 est. | 12.6 s | not covered by NFR-028 |

Model load was excluded from these timings. With the load included, the first
answer after a download or a host restart took 11.4–15.7 s to start, and
30.3 s on CPU.

The CPU target is missed and the GPU target is borderline. The snippet
budget is a fixed 3,000 estimated tokens: it doesn't scale with prompt
throughput or fit the model's context, as §14 requires. At a 2,048-token
context the prompt overflowed and the answer ignored the question. Filed as
ASK-011.

### Defects filed (not fixed here)
- **ASK-011:** size the snippet budget to the model's context and its
  measured prompt throughput (FR-062, NFR-028).
- **ASK-012:** model load isn't shown as its own "Loading model" step
  (NFR-028).
- **ASK-013:** the citation parser misses the `path (blob sha) lines a-b`
  form that models echo from snippet headers.
- **CQUAL-009** and **MODST-009:** the two full-suite failures outside this
  epic.

### Code map
The project has no code map: there is no `docs/Code Map/`, so there is no
`codemap.html`, `codemap.json` or `codemap.lock`. Nothing was regenerated.
