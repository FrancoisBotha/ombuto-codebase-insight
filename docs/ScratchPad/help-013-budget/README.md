# HELP-013 build notes

Run: ef619234-4cc6-44fd-93ef-53daeebdcf1c, 2026-11-21.

The external ticket JSON was read before implementation. These are the
ticket's implementation notes within the writable checkout; the live ticket
JSON is outside the permitted write root and was not modified.

## Budget and protected material

The guard node resolves the active provider and awaits `budgetInfo()` before
building messages. Embedded reports its loaded context; Ollama reports 4096.
Remote API and CLI providers without that method use a documented fixed 8192
context assumption; a guarded remote Ollama uses 4096. Failed/invalid context
reports fall back to 2048, as Ask does. The input allowance is
`floor((contextSize - ANSWER_RESERVE_TOKENS) * CONTEXT_ESTIMATE_SAFETY)`.
The builder counts message overhead, a 64-token template allowance, the
shortening notice and the registry's retry correction. Generation is capped
at the reserved 1024 answer tokens. The retry resends the ungrounded reply only when it fits (see retry 2 below).

`HELP_TRIM_ORDER` beside the builder defines the fixed sequence: glossary long
text (including formula detail), unmentioned glossary entries, oldest history
turns, then optional help sections. Each step stops when the request fits.
The registry composes the remaining material; its rules and overrides are not
rewritten. Validation only accepts glossary sources still in the prompt.

## Ollama limit finding (verified in the live log)

The provider's `/api/chat` body sets `options.num_ctx: 4096`, and the runner
really applies it. Ollama's own `server.log` (Ollama 0.40.16, `gpt-oss:20b`)
shows `load_model: ... n_slots = 1, n_ctx_slot = 4096` and
`llama_context: n_ctx = 4096`. HELP-012's lines read
`truncating input prompt limit=2050 prompt=4691 keep=4 new=2050`, followed by
`n_ctx_slot = 4096 ... task.n_tokens = 2050`. So `limit` is the size the
prompt is cut **to** after an overflow of the 4,096 slot:
`4096 - (4096 - keep 4) / 2 = 2050`. It is not the context size. The budget
correctly uses 4,096 (`OLLAMA_CONTEXT_SIZE`, via `budgetInfo()`).

## Retry decision: a fifth cut so Overview fits 2,048

The first build could not fit the real Overview material into 2,048 tokens.
The eval failed it on that point. This retry ran non-interactively, so no
one could be asked; this is the decision taken, recorded here for review.

- **What "2,048-token budget" means.** It is the builder's input allowance,
  the `tokenBudget` argument of `buildBudgetedHelpMessages`. It is not a
  total context. A 2,048 total context leaves `floor((2048-1024)*0.85) = 870`
  input tokens. The registry rules (~174) plus the 3,394-char screen data
  (~849) alone are larger than that, and the criterion forbids cutting
  either one. That case still throws `help_context_too_small`, and a test
  covers it. No real provider here runs that small: Ollama runs 4,096 and
  embedded runs at least that on this machine (see below).
- **Fifth cut.** After the four cuts in the spec, the builder also removes
  `glossary entries named only in the screen data`. These are the entries
  named in the screen data but not in the question. The criterion protects
  only the screen data and the rule/marker lines, not glossary entries. The
  screen data still carries those names and values, and entries the user's
  question names are kept. Cuts 1 to 4 run first, in the spec's order, so
  the order is respected. `HELP_TRIM_ORDER` documents all five.
- **Result on the real fixture** (20 entries, 3,394-char screen data,
  question "Which sub-score is the lowest?"):

| Input budget | Estimated prompt tokens (without retry) | Glossary entries kept | Cuts |
|---|---|---|---|
| 2,048 | 1,882 | 8 | long text, unmentioned entries, help sections, entries named only in screen data |
| 2,611 (4,096 context) | 2,393 | 15 | long text, unmentioned entries, help sections |
| 4,096 | 3,954 | 20 | long text |

There was no history in these runs, so the history cut marked nothing. The
retry message and the 64-token framing are counted in every case.

## Retry: resend the reply when it fits, and accept 【】 markers (retry 2)

- **Reply resent when it fits.** The first build sent only the correction on
  retry, without the model's ungrounded answer. On the embedded 3B model the
  bare correction reads as a new question, and the model gave up ("I can't
  answer…") even after a correct first answer. `retryMessages()` in
  `validate.js` now resends the reply when prompt + reply + correction still
  fit the input budget. The guard puts `tokenBudget` into graph state for
  this. A reply too large for the budget (up to the 1,024-token reserve) is
  left out, as before. Both cases are tested.
- **Fullwidth markers.** On one Ollama run gpt-oss cited Overview as
  `Quality (35/100)【screen data】`. That marker was not recognised, so the
  answer came back unverified with no sources. The marker pattern now
  accepts `【…】` as well as `[…]`. This is tested.

## End to end in the running app (jefffinance), 2026-11-22

HELP-012's `drive.mjs` was taken unchanged from `ticket/HELP-012` into a temp
folder and run as
`PART=rest CHAT_SCREENS=hotspots,overview OVERVIEW_Q="which sub-score is the lowest?" npx electron drive.mjs <worktree> C:/dev/build/jefffinance <tempOut> gpt-oss:20b`.
The embedded run added `CHAT_PROVIDER=embedded`. Each run used a throwaway
userData folder. For embedded, the user's `models.json` was copied and the 3B
model file was hard-linked in, read only. The Overview context was 3,394
characters each time. Raw answers are in [`results.json`](results.json).

Electron main PIDs started by this ticket: 17860 (embedded), 19876 (Ollama,
first run), 31908 (Ollama, final run). Each ended itself with `app.exit(0)`,
so none had to be killed. The other `electron.exe` processes were not
touched.

### Ollama `gpt-oss:20b`: pass (final run, PID 31908)

| Screen | Answer | Sources |
|---|---|---|
| Hotspots, "why is the top file first?" | "…highest score for the metric you're looking at (the default Churn × Complexity hotspot score)…" | this screen's help, screen data |
| Overview, "which sub-score is the lowest?" | "The lowest sub-score is Quality (35/100)." | **screen data** |

The new `server.log` lines show `n_ctx_slot = 4096` and `task.n_tokens = 2490`
and `2488`, with **0 `truncating input prompt` lines**. The first Ollama run
(PID 19876) also had no truncation. Its Overview answer used `【screen data】`,
which led to the marker fix above. Screenshots: `chat-hotspots-ollama.png`,
`chat-overview-ollama.png`.

### Embedded Qwen2.5-Coder 3B (registry default): budget OK, criterion not met

`budgetInfo()` reported 8,192, so the full prompt was sent uncut. The run
log has **0 context-shift, "compress chat history" or "too long" errors**.
The budgeting part of the criterion holds. The answers fail:

| Screen | First attempt (outside the app, same code and model) | Shown in the app |
|---|---|---|
| Hotspots | correct explanation (highest churn_x_complexity), **no marker** | retry → "I can't answer that from this screen's help or data." |
| Overview | "The lowest sub-score is Ownership / bus factor, which is not analysed." no marker | same text after the retry, unverified, no sources |

Screenshots: `chat-hotspots-embedded.png`, `chat-overview-embedded.png`.

I reproduced both outside the app with a Node harness. It used the real
inference host, `runHelp` and the live contexts, at 8,192, 4,096 and 3,500
token contexts. The failures are the 3B model's, not the budget's:

1. **It does not write source markers.** On the first attempt it never
   marks. On retry, even with its own answer resent, it either gives up
   (Hotspots) or repeats the answer without markers (Overview).
2. **It misreads `- Ownership / bus factor: not analysed` as the lowest
   sub-score.** It does this at every budget, with or without cuts.
   Annotating the line, or moving it to a separate "Not scored" line, did
   not help. Only when the line was removed from the screen data did it
   answer "Quality … 35/100". Even then it cited `[glossary:subscore_quality]`,
   not `[screen data]`.

Getting a `[screen data]`-marked "Quality 35/100" from the 3B model would
need changes outside this ticket: the Overview screen-data builder
(HELP-007 / NFR-042), the help prompt wording (Epic 25 registry), or a
larger default model. Criterion 3 forbids cutting screen data, and the
locked prompt lines must not change. **A decision or follow-up ticket is
needed**: for example, leave unscored sub-scores out of the Overview
"Sub-scores" list *and* strengthen the marker instruction for small models,
or judge criterion 7 on embedded by "no context-shift error" only.

### Decision (ticket doctor, 2026-11-22)

The product owner accepted criterion 7 for embedded as "the budgeted prompt
fits and there is no context-shift error". That part holds (see above). The
3B model's answer quality on Overview and Hotspots is moved to a follow-up
ticket, which should:

- leave unscored ("not analysed") sub-scores out of the Overview screen-data
  "Sub-scores" list (HELP-007 / NFR-042);
- strengthen the source-marker instruction for small models through the
  Epic 25 prompt registry, or change the default embedded model;
- rerun `drive.mjs` with `CHAT_PROVIDER=embedded` and record the results.

Ollama meets criterion 7 in full.

## Build verification

Targeted tests pass: `npx vitest run tests/unit/main/ai/helpBudget.test.js
tests/unit/main/ai/helpGraph.test.js tests/unit/main/ai/helpAskIpc.test.js`
(56 tests).
The full `npx vitest run` on 2026-11-22 had 43 failures in 10 files, all in
code this ticket does not touch (they come from master: `insightDb.js`
ai_code_map boundary, SCHEMA_VERSION in askAgain, the yaml grammar mapping,
QualityView, extractBlame, incrementalEquivalence, duplication performance).
They are pre-existing and out of scope. The two new tests (retry resends the reply when it fits;
fullwidth markers) failed before the implementation. Section 10 of the test
strategy lists no formatter, linter or type gate.
