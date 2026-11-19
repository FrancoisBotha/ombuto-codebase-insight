# SEMRET-001 spike: embedding model and vector search

Measurement code for epic 16 (Semantic Retrieval). It is **not wired into the
app**. The decision record is in `docs/Epics/epic_16_SEMANTIC_RETRIEVAL.md`
§13 (Implementation Notes). The raw numbers are in `results.json`.

| File | What it is |
|---|---|
| `candidates.mjs` | The GGUF candidates: URL, file, SHA-256, dims, licence, query/document prefixes. Plus the ones rejected without a run. |
| `embedHost.mjs` | A draft of the `embed` op for the Epic 10 inference host. Same protocol (`src/shared/inferenceProtocol.js`) and the same load path as `src/inference/host.js`: `getLlama({ gpu: false, build: 'never' })`, threads from `deriveThreads()`. Forked as a Node child process. |
| `chunker.mjs` | The chunk rule: outermost symbol that fits, descend into long ones, line-window fallback. `CHUNK_PARAMS` holds the parameters. |
| `fixture.mjs` | Loads `tests/fixtures/semantic/`, chunks a corpus, and runs the lexical leg: the real Epic 10 `retrieve()` over a seeded temp `insight.db`. |
| `vectorMath.mjs` | Unit vectors, brute-force top-k cosine, int8 quantisation, recall@k, MRR, reciprocal-rank fusion, extrapolation. |
| `bench.mjs` | Recall (fixture alone, and with this repo's `src/` as distractors) and indexing speed for each candidate, CPU only. |
| `tuning.mjs` | Indexing speed under other thread counts, token caps and two parallel hosts. |
| `vectorSearchBench.mjs` | Storage per chunk, and query latency of brute force against sqlite-vec, at 1k to 150k chunks. |

The fixture is `tests/fixtures/semantic/`: 15 source files in five languages
(`repo/`) and 42 paraphrased questions (`questions.json`). Each question
targets one function and avoids every part of its name.

Unit tests: `npx vitest run tests/unit/spikes/semret001.test.js` (no model
needed. The protocol tests use a fake node-llama-cpp.)

## Run the bench

1. Download the candidates (about 1.1 GB) to `%LOCALAPPDATA%\semret-001-models\`
   (or set `SEMRET001_MODELS_DIR`). The URLs and SHA-256 are in
   `candidates.mjs`. The bench checks each hash before use.
2. `node scripts/spikes/semret-001/bench.mjs` takes about 45 minutes on CPU.
   Use `--only <id>,<id>` to run some candidates.
3. `node scripts/spikes/semret-001/tuning.mjs --model <id>` takes a few minutes.
4. For sqlite-vec, which is not an app dependency, install it outside the repo:
   `cd %LOCALAPPDATA%\semret-001-sqlite-vec && npm install sqlite-vec`. Then
   run `node scripts/spikes/semret-001/vectorSearchBench.mjs --dims 768`. Set
   `SQLITE_VEC_PATH` to use another `vec0.dll`.

Each script merges its section into `results.json`.
