# AIDIAG-001 spike: domain map and C4 with the default embedded model

Throwaway measurement code for epic 18 (AI-assisted diagrams), NFR-035 and
Risk 1. It is **not wired into the app**. The findings and the
recommendation are in `docs/ScratchPad/aidiag-001-findings.md`. The skeleton
caps it sets are in `src/main/ai/diagramSkeletonCaps.js`. The raw numbers are
in `results.json`.

| File | What it is |
|---|---|
| `analyse.mjs` | Runs the real pipeline worker (`attachWorker` + `STAGES`) on a repo into a throwaway userData folder. Online lookups, secret scan, summaries and embeddings are off. |
| `skeleton.mjs` | Domain-map and C4 skeletons from `insight.db` through the Epic 17 builders (`module_graph`, `infra`) and `metric_dependency` (direct, non-dev). Short ids (`m1`, `i1`, `x1`), a cap per element class, a one-line-per-item serialisation, and a stand-in for `resources/c4/known-externals.json`. |
| `prompt.mjs` | The system and user messages, and the JSON schema built per skeleton (groups, then an `assign` map with one key per element id). |
| `parse.mjs` | Did the text parse first time? Counts unknown ids, duplicates, groups that were assigned but never listed, and module coverage. |
| `metrics.mjs` | Min / median / max per step, and the projection of the largest skeleton that fits a time target. |
| `benchHost.mjs` | The real inference host (`src/inference/host.js` `attachHost`), forked as a Node child. It differs from the host's own entry in one way: `AIDIAG001_FREE_MEM_BYTES` overrides the free-RAM reading, so the bench gets the host's 8,192-token maximum context. |
| `bench.mjs` | Loads Qwen2.5-Coder 3B Q4_K_M CPU-only through `createInferenceClient`, then runs each series. For each run it times skeleton, prompt, generation and parse, and records prompt and output tokens, time to first token, throughput and the parse check. |

Unit tests: `npx vitest run tests/unit/spikes/aidiag001.test.js` (no model
needed).

## Run the bench

1. Get the default model `qwen2.5-coder-3b-instruct-q4_k_m.gguf`. The URL and
   SHA-256 are in `resources/models/registry.json`. Put it in the app's
   `<userData>/models/`, in `%LOCALAPPDATA%\ombuto-insight-spike\models\`, or
   set `INSIGHT_LLM_MODEL_PATH`.
2. Analyse the bench repo. This took 103 s for LibreChat at `0003496`:
   `node scripts/spikes/aidiag-001/analyse.mjs C:/dev/repos/LibreChat --out %LOCALAPPDATA%/aidiag-001/librechat`
3. Run `node scripts/spikes/aidiag-001/bench.mjs --repo C:/dev/repos/LibreChat --user-data %LOCALAPPDATA%/aidiag-001/librechat`.
   It takes about 40 minutes on CPU and writes `results.json`. Other options:
   - `--quick` runs one domain map and one C4 at 40 modules and writes
     `results.quick.json`.
   - `--only domain:full,c4:m20` runs only those series and writes
     `results.partial.json`.
   - `--context <n>` changes the context size (default 8192).

Every prompt starts with `Run <n>.`. Without it, a repeat run reuses the
host's cached prompt prefix: the time to first token fell from 11 s to 0.1 s,
which would hide the prompt cost. Temperature is 0, as in the app.
