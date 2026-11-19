# ASK-001 spike: node-llama-cpp in a utilityProcess

Throwaway measurement code for epic 10 (Ask the Codebase, Local AI). It is
**not wired into the app**. The results and the recommendation are in
`docs/Epics/epic_10_ASK_LOCAL_AI.md` §14. The raw numbers are in `results.json`.

| File | What it is |
|---|---|
| `inferenceHost.mjs` | utilityProcess entry. Wraps node-llama-cpp behind a small message protocol (`load`, `generate` streamed, `cancel`, `unload`, `status`). A first draft of what ASK-003 builds. |
| `electronMain.mjs` | Electron main entry with no window. Forks the host for each model × backend, measures, runs the kill test and the LangGraph toy graph, then writes `results.json`. |
| `metrics.mjs` | Time to first token, tokens/s and the peak-RAM sampler. |
| `prompt.mjs` | Builds a deterministic, numbered-snippet prompt from this repo's source. The host trims it to exactly 3,000 tokens. |
| `toyGraph.mjs` | 3-node LangGraph.js graph (`retrieve → buildPrompt → generate`) streaming `updates` and `custom` (token) events. |

Unit tests: `npx vitest run tests/unit/spikes/ask001.test.js` (fakes only, no model).

## Run the bench

1. Download the two models (about 3.2 GB) to
   `%LOCALAPPDATA%\ombuto-insight-spike\models\` (or set `ASK001_MODELS_DIR`):
   - `https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF/resolve/main/qwen2.5-coder-1.5b-instruct-q4_k_m.gguf`
     sha256 `cc324af070c2ecbfd324a30884d2f951a7ff756aba85cb811a6ec436933bb046`
   - `https://huggingface.co/Qwen/Qwen2.5-Coder-3B-Instruct-GGUF/resolve/main/qwen2.5-coder-3b-instruct-q4_k_m.gguf`
     sha256 `724fb256bec1ff062b2f65e4569e871ad2e95ab2a3989723d1769c54294730b7`
2. `npx electron scripts/spikes/ask-001/electronMain.mjs`. This takes a few
   minutes. Set `ASK001_QUICK=1` to run only the 1.5B model once, which writes
   `results.quick.json`.

Force CPU with `getLlama({ gpu: false })`, which is what the bench's `cpu`
rows use. Alternatively set the environment variable `NODE_LLAMA_CPP_GPU=false`.
