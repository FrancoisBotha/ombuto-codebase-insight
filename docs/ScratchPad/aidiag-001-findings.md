# AIDIAG-001 findings: domain map and C4 with the default embedded model

Spike for epic 18 (AI-assisted diagrams), NFR-035 and Risk 1. Measured
2026-11-20. Harness: `scripts/spikes/aidiag-001/` (README there). Raw numbers:
`scripts/spikes/aidiag-001/results.json`. Caps:
`src/main/ai/diagramSkeletonCaps.js`.

## Set-up

- **Repo:** LibreChat at `0003496`, analysed by the real pipeline in 103 s.
  It has 58 folder modules (MODULE_DEPTH 2), 90 module edges, 19 compose
  services and 19 direct non-dev packages. The spike's known-externals table
  maps 5 of those packages to external systems (OpenID Connect provider,
  SAML identity provider, OpenTelemetry collector, Redis, Prometheus). The
  "about 40 modules" series uses the 40 largest modules by LOC, which is the
  cap rule. The repo's full 58 modules were measured as well.
- **Skeleton:** the module graph through the Epic 17 `module_graph` builder,
  compose services through the `infra` builder, and direct packages from
  `metric_dependency`. Short ids (`m1`, `i1`, `x1`), one line per element or
  edge. No code snippets.
- **Model and host:** Qwen2.5-Coder 3B Instruct Q4_K_M (the registry
  default). It ran in the existing inference host (`src/inference/host.js`
  `attachHost`) through `createInferenceClient`, forked as a Node child.
  CPU only (`cpuOnly: true`, `gpu=false`), 7 threads, context 8,192 and
  temperature 0, with the JSON schema passed as `format`, which the host
  turns into a grammar. The model was loaded and warmed up first, so load
  time (2.6 s) is excluded, as NFR-035 says.
- **Machine:** AMD Ryzen 7 H 255 (8 cores, 16 threads), 28.8 GB RAM,
  Windows 11.
- **Per run:** a nonce first in the system prompt, so no run reuses the
  host's cached prompt prefix. Without it, repeat runs started in 0.1 s
  instead of 11 s.

## Results (CPU only, medians; min–max for 3-run series)

| Type | Modules | Infra | Externals | Edges | Runs | Prompt tok | Output tok | Skeleton | Prompt | Generation | Parse | Total | Parsed 1st time |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| domain | 10 | – | – | 22 | 2 | 571 | 226 | 20 ms | 1 ms | 20.5 s | <1 ms | **20.5 s** | 2/2 |
| domain | 20 | – | – | 44 | 2 | 987 | 344 | 15 ms | 1 ms | 33.6 s | <1 ms | **33.6 s** | 2/2 |
| domain | 30 | – | – | 62 | 2 | 1,337 | 438 | 14 ms | 1 ms | 44.1 s | <1 ms | **44.2 s** | 2/2 |
| domain | **40** | – | – | 74 | 3 | 1,649 | 548 | 11 ms | 1 ms | 55.3 s (54.8–57.4) | <1 ms | **55.4 s** (54.8–57.4) | 3/3 |
| domain | 58 (all) | – | – | 90 | 3 | 2,097 | 705 | 14 ms | 2 ms | 76.9 s (74.9–77.0) | <1 ms | **76.9 s** | 3/3 |
| domain, no grammar | 40 | – | – | 74 | 3 | 1,650 | 568 | 12 ms | 1 ms | 43.2 s (39.9–44.4) | <1 ms | 43.2 s | 3/3 (but 2 modules missing) |
| c4 | 10 | 19 | 5 | 22 | 2 | 1,172 | 628 | 13 ms | 2 ms | 67.5 s | <1 ms | **67.5 s** | 2/2 |
| c4 | 20 | 8 | 5 | 44 | 2 | 1,250 | 606 | 11 ms | 2 ms | 68.1 s | <1 ms | **68.2 s** | 2/2 |
| c4 | 20 | 19 | 5 | 44 | 2 | 1,588 | 712 | 11 ms | 2 ms | 81.6 s | <1 ms | **81.6 s** | 2/2 |
| c4 | **40** | 19 | 5 | 74 | 3 | 2,250 | 871 | 14 ms | 2 ms | 86.9 s (86.5–94.9) | <1 ms | **86.9 s** (86.6–94.9) | 3/3 |
| c4 | 58 (all) | 19 | 5 | 90 | 2 | 2,697 | 1,160 | 12 ms | 3 ms | 142.2 s | <1 ms | **142.2 s** | 2/2 |

Prompt tokens were counted with the model's own tokenizer over the ChatML
text the host feeds it.

**Throughput:** prompt evaluation ran at about 145 tok/s. Grammar-constrained
decoding ran at 10–13 tok/s: about 12 for the domain map and 10 for C4,
falling slightly as the context grows. Without a grammar, decoding ran at
18 tok/s. Time to first token was 3.8 s at 10 modules and 11.4 s at 40.

**Where the time goes:** generation was over 99% of every run. Building the
skeleton from `insight.db` took 10–25 ms, building the prompt 1–3 ms and the
parse under 1 ms. Decoding is about 80% of generation. For the domain map at
40 modules, that is 44 s of decoding against 11 s of prompt. Shrinking the
answer helps far more than shrinking the prompt.

**Cost per element** (by difference between series):

| | Prompt tokens | Output tokens | CPU time |
|---|---|---|---|
| A module, with its share of edges | ~36 | ~11 | ~1.1 s |
| An infra node | ~31 | ~10 | ~1.0 s |
| C4's container list (fixed) | ~220 | ~330 | ~34 s |

## JSON

- **All 23 grammar runs parsed first time.** No unknown ids. Every module
  was assigned exactly once (coverage 1.0), and none hit the output limit.
  The grammar makes "parsed first time" a given. The open question moves to
  what the JSON says.
- **The first output shape failed.** It was
  `{"domains":[{"name","description","members":[ids]}]}`. Under the grammar
  the 3B closed the array straight away: `{"domains":[]}` in 9 tokens, for
  both types. Without the grammar it produced valid JSON, but 51–72 module
  ids appeared in more than one domain.
- **The chosen shape** is a short group list, then
  `"assign": {"m1": "<group>", …}`. The schema is built per skeleton: one
  `assign` key per module (and infra node for C4), `minItems` 2 and
  `maxItems` 8 groups, and `uses` limited to an enum of the skeleton's
  external ids. The grammar then enforces FR-124 ("every module in exactly
  one domain") and NFR-034 ("no invented ids") for the element ids itself.
  AIDIAG-002 should adopt this shape. Its validator still needs to handle
  the next point.
- **Assignments to groups that were never listed.** Group names are free
  text, so the grammar can't tie `assign` values to the listed names.
  Domain map: 0 at 10–20 modules, 3 at 30, 4 at 40, 7–9 at 58. These were
  sensible extra groups ("Scripts", "Search", "Tests"). C4: 13–14 at 10
  modules with 19 infra nodes, 7–38 at 40 modules, and 40–41 at 58 modules.
  The 3B mostly made one container per infra service name. The validator
  should either add an unlisted name as a group or move its members to
  "Unassigned", and count them in "N items dropped".
- **No grammar (domain, 40 modules):** 22% faster (43 s), but the same 2
  modules were left out on all 3 runs, and two runs listed 11 domains. Keep
  the grammar.

## Quality (3B)

- **Domain maps** were usable but shallow. The domains mostly mirror
  top-level folders (API, Client, Config, E2E, Helm, Packages), and the
  descriptions are generic ("Modules related to the API layer"). Up to 20
  modules they were clean. From 30 modules on, extra unlisted groups
  appeared.
- **C4 was poor at every size measured.**
  - The main Node.js API was labelled technology "Go".
  - Every container's `uses` listed every external system.
  - It made duplicate container names (two "api").
  - It made one "container" per compose service instead of grouping, so
    most assignments went to unlisted names.

## Other findings

- **The low-RAM context.** At the start of the session this machine had
  2.1 GB free, so the host's `deriveRuntimeConfig` would choose the 2,048
  minimum context. A 40-module domain map (1,649 prompt + 548 output
  tokens) does not fit in 2,048, and a 40-module C4 (2,250 + 871) does not
  either. The bench overrides the free-RAM reading to get 8,192
  (`benchHost.mjs`). The diagram graph must size the skeleton to the loaded
  context: prompt + expected output ≤ context, with output estimated at
  ~11 tokens per module plus the fixed group list. It must not assume
  8,192. The embedded `maxPromptTokens` (1,400) leaves 648 tokens to answer
  at 2,048, which covers the capped outputs measured (438 domain, 606 C4).
- **Snippets.** Epic 18 has the model receive "the skeleton and its
  snippets". At ~145 tok/s, every 1,000 snippet tokens adds ~7 s on CPU, and
  the measurements above use none. For the embedded provider, AIDIAG-002
  should send no snippets with the domain map and C4, or a few hundred
  tokens at most inside `maxPromptTokens`.
- **Prefix cache.** Regenerating the same skeleton reuses the host's KV
  cache, and the first token arrives in about 0.1 s instead of 11 s. That
  saves only the prompt share, about 20% of the total.
- **Mapped externals.** Only 19 direct packages were found, because
  `metric_dependency` reads LibreChat's root lockfile. The packages under
  `packages/*` and `api/` (e.g. `mongoose`) did not show up as direct. The
  C4 skeleton will under-report external systems in workspaces until
  AIDIAG-003 or the deps stage covers workspace manifests.

## NFR-035: revised

60 s is reachable for the **domain map at 40 modules**: 55.4 s median and
57.4 s worst on this CPU. That leaves under 5 s of margin on a fast 2025
laptop CPU, with no snippets and no time for retrieve, validate or store.

60 s is **not reachable for C4** on the 3B on CPU at any useful size. The
container list alone costs ~34 s of decoding. C4 took 67.5 s at only 10
modules with the repo's 19 infra nodes, and 86.9 s at 40 modules.

Revised target (written into the epic and the NFR register):

- **Domain map:** within 60 s on CPU only, with the default embedded model
  loaded, at the embedded cap (30 modules). Measured 44 s. A repo with more
  modules is capped to its 30 largest, and the cap is shown.
- **C4 view:** within 90 s on CPU only at the embedded cap (20 modules,
  8 infra nodes, 8 external systems). Measured 68 s.
- Progress is shown per graph node, unchanged.

Reason: generation time is set by output length, about 11 tokens per
assigned element at 10–13 tok/s. C4 adds a fixed ~330-token container list
that a grammar can't shorten without losing names and descriptions.

## Skeleton caps (in `src/main/ai/diagramSkeletonCaps.js`)

| Class | Modules (domain) | Modules (C4) | Infra | Externals | Edges | Prompt tokens | What limits it |
|---|---|---|---|---|---|---|---|
| embedded | 30 | 20 | 8 | 8 | 60 | 1,400 | time on CPU (NFR-035); fits a 2,048 context |
| ollama | 60 | 40 | 20 | 15 | 120 | 2,600 | the 4,096 `num_ctx` (C4 at 40 modules = 3,121 tokens; at 58 = 3,857, too tight) |
| remote / CLI | 150 | 100 | 60 | 40 | 400 | 12,000 | readability, and the payload the guard shows |

## Recommendation: larger local model

**Yes, for C4 at any size from 10 modules, and for domain maps above 30
modules.**

- **Domain maps up to 30 modules:** the 3B is adequate and keeps the
  default. Up to 20 modules there were no stray groups, and 30 modules took
  44 s on CPU.
- **Domain maps above 30 modules:** stray groups grow (4 at 40, up to 9 at
  58), and the time passes 60 s past about 40 modules. Recommend a 7B
  model, or a remote provider, when the repo has more than 30 modules,
  instead of a capped 3B map.
- **C4 from 10 modules:** the 3B mislabels technology and doesn't group
  services, and it exceeded 60 s at every size measured (10 modules and
  up). Recommend Qwen2.5-Coder 7B, which is already in the registry
  (minRamMb 12,288), with a GPU or through Ollama, or a remote provider.
  The C4 screen should say so when the active model is the 3B, as epic 18
  §10 asks.
- **The 7B on CPU was not measured.** At roughly 2.3× the parameters,
  expect about 2× the decode time, ~2 minutes for a 30-module domain map.
  That is a quality choice, not a speed one. A GPU (ASK-010 measured
  Vulkan on the 780M iGPU at about 3× CPU prompt speed) is the way to
  bring the 7B back near the targets. A follow-up measurement belongs with
  AIDIAG-009 (closeout) or a separate spike, not this ticket.

## Advice for the next tickets

- **AIDIAG-002:** use the `assign` output shape and build the JSON schema
  per skeleton. Keep one retry for invalid JSON (none happened under the
  grammar). Count assignments to unlisted groups as dropped or as
  "Unassigned". Cap `maxTokens` from the estimate: about 11 per element,
  plus 150 for a domain list or 400 for a C4 list.
- **AIDIAG-003:** apply `skeletonCapsFor(provider)`, keeping the largest
  modules by LOC and the heaviest edges. Scale the caps down further when
  the loaded context is under 8,192.
- **AIDIAG-006/007:** show the cap ("30 of 58 modules") in the notice strip
  and offer narrowing the scope. On C4 with the embedded 3B, suggest a
  larger model.
