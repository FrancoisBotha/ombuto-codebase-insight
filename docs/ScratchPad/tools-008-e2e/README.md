# TOOLS-008 end-to-end check: epic 36 closeout on jefffinance

This check ran on 2026-11-23 on the `ticket/TOOLS-008` branch, on Windows 11
with Node 24.22.3. Ollama runs on the **CPU only** here (`/api/ps` reports
`size_vram: 0`). There is no OpenRouter key.

## Set-up

- **Repo:** `C:\dev\build\jefffinance`, HEAD `788b35a` (2 May 2026, the
  newest commit).
- **userData:** a throwaway folder, `C:\tmp\tools008-e2e\userData`.
  - It started with a copy of the app's jefffinance `insight.db`. That copy
    was at schema 30, so the first run re-analysed the repo (361 files).
  - The downloaded Qwen2.5-Coder 3B model was hard-linked in.
  - Nothing in the real userData was changed.
- **Drivers:**
  - `drive.mjs` runs the real app (`npx electron drive.mjs <worktree> <repo> <outDir>`).
    It writes its PID to `electron.pid` and quits itself; no Electron process
    was left running.
  - `mcp-check.mjs` drives `src/mcp/server.js` over stdio, as an agent does.
  - Claude Code ran with `claude -p … --mcp-config mcp-config.json
    --strict-mcp-config --allowedTools mcp__insight`, with its built-in file and
    shell tools disallowed.
- **Raw results:** `results.json` (every run, including the earlier failed
  ones) and `claude-code-mcp.json` (Claude Code tool calls, answers and the
  hashes).

Question asked: **"which files are chokepoints with no tests that changed this month?"**

## Results

| Check | Result |
|---|---|
| Switch beside the provider badge, off by default, §6 tooltip | **Pass.** `aria-checked=false`, title is the §6 text, next to the pill (`01-switch-on-ollama.png` after turning it on). |
| Remembered per repo | **Pass**, covered by unit tests. In the app it stayed on across provider changes and reopening Ask. |
| Disabled with the provider's reason | **Pass.** With Local CLI · Claude Code it is disabled. The title says "Investigate isn't available: Use the Insight MCP server with this CLI instead" (`07-switch-disabled-cli.png`). |
| Steps stream as "Step N · tool · rows" | **Pass**, for example "Step 1 · describe_schema · 88 rows" and "Step 2 · list_chokepoints · 2 rows" (`02-steps-streaming-ollama.png`). |
| Steps list above Sources: tool, arguments, rows, result table, open link | **Pass.** It is collapsible and sits above the citation chips. Each step has an expandable result table with the rows as returned. The `list_chokepoints` step shows "Open Hotspots" (`03-…`, `04-…`, `05-…`). |
| Steps stored | **Pass.** `ai_answer.mode = 'investigate'`, with one `ai_tool_call` row per step. They reload from history. |
| **Investigate on Ollama answers with validated step and line citations** | **Pass** (second retry, see "Second retry" below). gpt-oss:20b on Ollama, on the Radeon 780M iGPU, answered correctly: no file matches, because both chokepoints are reached by tests. It cited `[step:1]` and three lines, all validated: `[src/jefffinance/__main__.py:1]`, `[tests/test_smoke.py:8]` and `[tests/test_geometry_persistence.py:31]` (`12-ollama-gpt-oss-cited-answer.png`, `13-ollama-gpt-oss-steps-and-lines.png`, `results.json` → `retry-2026-11-23-gpu` → `retry11-g2.json`, answer id 41). Earlier, in the first retry: qwen2.5 7B gave the correct answer ("no file matches: the most recent changes were months ago") with 3 validated step citations and both steps stored (`09-…`, `10-…`, `results.json` → `retry-2026-11-23` → `retry7-qwen7b-2.json`, answer id 20). In a separate run it gave validated step **and** line citations (`retry6-qwen7b-4.json`), but its claims were wrong; in that retry no local run gave a correct answer with a validated line citation. |
| OpenRouter guard chips and `guard_log` `tool` rows | **Not run:** no key. Covered by unit tests (`AskView.investigate.test.js`, TOOLS-007's graph tests). |
| Embedded default model | **Documented limit** (see below; `08-embedded-limit.png`). |
| Claude Code + MCP answers the same question | **Pass.** 6 tool calls: `list_chokepoints`, `describe_schema`, 2 × `get_file_insights` and 2 × `get_history`. Answer: no file matches. The two chokepoints (`src/jefffinance/main.py`, `src/jefffinance/ui/main_window.py`) both have tests, and both last changed on 2 May 2026. Every call is in `userData/tool-calls.jsonl`. |
| Source scope off, Investigate's caller | **Pass.** Through the same scoped registry Investigate uses: `read_file` and `search_code` returned `scope_off: the source scope is turned off in Settings`. `run_sql` on `raw_blob_content` returned "table raw_blob_content needs the source scope, which is turned off in Settings". Asked in Investigate, the model's `run_sql` on `raw_blob_content` failed and it answered CANNOT_ANSWER (`06-source-off-investigate.png`). |
| Source scope off, MCP | **Pass.** `tools/list` drops `read_file` and `search_code` (17 tools). A direct `read_file` call gets `scope_off`, and `run_sql` on `raw_blob_content` is rejected naming the scope. Claude Code reported that `read_file` isn't offered and that `run_sql` was rejected. With source on, both return content. |
| `insight.db` SHA-256 unchanged by the MCP and tool runs | **Pass.** The hash of `insight.db` and `-wal`, and the mtime, were the same before and after each run: both `mcp-check.mjs` runs (`unchanged: true`), both Claude Code runs and the in-app direct tool calls (`sourceOffDirect.unchanged: true`). Investigate's own answer and steps are written by the Ask store node, as designed (§3.1). |

The epic says `raw_file_content`; the source-scope table in `Schema.ddl` is
`raw_blob_content`. That is the table these checks used.

## Investigate on Ollama: what happened

1. **First run (gpt-oss:20b).** The model passed `commit: "latest"`. The
   schema check rejected it, and the 2-minute bound was hit.
2. **Cause.** The tool definitions are about 3,300 tokens. At Ask's `num_ctx`
   of 4,096, Ollama cut the start of the prompt, which held the system prompt
   and its tool rules.
   - **Fix:** Ollama runs chats with tools at `OLLAMA_TOOLS_CONTEXT_SIZE =
     16384`; plain chats keep 4,096.
   - **Fix:** Investigate's tool-output budget for Ollama is now sized from
     that context, less the tool definitions.
3. **`commit` arguments.** Models filled the optional `commit` argument with
   "latest", "HEAD" or "", so every call failed. **Fix:** Investigate answers
   about the current analysed commit, so `commit` is no longer offered, and is
   ignored if sent.
4. **After the fixes:**
   - **gpt-oss:20b** made valid calls: `describe_schema`, 88 rows. That result
     used the tool-output budget, and on CPU each turn took minutes. It hit
     the budget and time bounds and answered CANNOT_ANSWER.
   - **qwen2.5 1.5B** (`…-ombuto-32k`) called `list_chokepoints` correctly
     (2 rows) and answered in 34 s, but its answer was a bare list with no
     step or line citations.

So the Investigate loop, guard path, storage and UI work end to end, but on
this CPU-only machine no local model produced a cited answer within the
bounds. Follow-ups:

- Rerun the working increment on a GPU, or on a remote provider with a key.
- Consider a compact `describe_schema` result (tables only, columns on request).
- Hide Ask's "Grounded in N files" footer on investigate answers.

## Retry: Investigate on Ollama (after the FAIL verdict)

I reran the check on the same CPU-only machine. 25 runs are recorded under
`retry-2026-11-23` in `results.json`, failures included. I pulled more
tool-capable models: qwen2.5 3B and 7B, and qwen2.5-coder 7B.

**Fixes from these runs** (all in Investigate, with unit tests in
`tests/unit/main/ai/investigateCloseoutFixes.test.js`):

1. **Today's date.** The system prompt now says "Today is YYYY-MM-DD." Before
   this, "this month" couldn't be resolved, and models guessed (one used
   2023).
2. **Cited "nothing matches".** The default instructions now ask the model,
   when no file matches, to say so and cite the steps that show it. Before,
   models answered CANNOT_ANSWER. The instructions also point the model at
   `get_file_insights` for per-file facts, and ask it to cite lines that the
   results give.
3. **Citation retry**, as Ask already has (`investigate.retry`). If an answer
   built on tool steps has no valid citation, it is asked once more. The
   retry lists the steps the model can cite.
   - Shown as "No citation checked out — asking again".
   - There is no retry for CANNOT_ANSWER, or when no step ran.
4. **Empty optional arguments.** `""` for an optional argument that can't be
   empty (for example `get_history`'s `path`) counts as not given. Models
   sent it, and every call failed.
5. **Unknown arguments.** The error now lists the arguments the tool takes,
   and the step message says to fix a failed call and call it again. Before,
   models invented `filter_tests`, `exclude_tests` and `with_tests`, then
   gave up.

**Results by model:**

- **qwen2.5-coder 7B:** writes its tool calls as plain text, which is a known
  issue with its Ollama template, so no tool ran.
- **qwen2.5 1.5B and 3B:** fast (5–36 s), but they filter on made-up
  prefixes (`tests`, `src/app/`). One 3B answer has valid step citations but
  is wrong.
- **qwen2.5 7B:** the most capable model here.
  - **Correct answer:** `retry7-qwen7b-2`, 293 s; screenshots `09-…`, `10-…`
    and `11-…`. It called `list_chokepoints` (2 rows) and `get_history` (50
    rows). It answered "no recent changes to files that are chokepoints
    without tests", with `[step:1]`, `[step:2]` and `[step:2]`, all valid.
    The answer is stored with mode `investigate` and two `ai_tool_call`
    rows.
  - **Step and line citations, wrong claims:** `retry6-qwen7b-4`, 366 s.
    Every citation validated (`[step:1]`, `[step:2]`,
    `[src/jefffinance/main.py:1-61]` and
    `[src/jefffinance/ui/main_window.py:1-61]`). But it said both chokepoints
    have no tests and changed this month, which is wrong. Its screenshots
    were overwritten by an overlapping run, so it is recorded only in
    `results.json`.
  - **The other runs:** CANNOT_ANSWER after a failed call, or wrong
    reasoning. With the `get_file_insights` hint, two of the last three runs
    called it on invented paths (`src/main/java/...`), hit the 8-call bound
    and answered CANNOT_ANSWER.

**Findings:**

- **Validated is not correct.** A valid citation proves that the step or the
  lines exist and hold the files named. It doesn't prove the claim. The help
  now says so.
- **The 2-minute bound is checked between turns**, so a single slow CPU turn
  runs past it. The 7B runs took 141–432 s, and one first turn passed 500 s.
  NFR-069 holds for the loop, not for wall time. Follow-up: bound the turn
  itself, or warn on CPU-only Ollama.
- **The open gap after this retry:** a correct answer that also has a
  validated line citation, on a local model. The second retry closes it.

## Second retry: Investigate on Ollama (after the second FAIL verdict)

21 more runs are recorded under `retry-2026-11-23-gpu` in `results.json`,
failures included.

**Hardware.** Ollama had been running on the CPU (~36–74 prompt tokens/s).
I started a **second** Ollama server, leaving the user's own server alone:
`OLLAMA_HOST=127.0.0.1:11435 OLLAMA_VULKAN=1 OLLAMA_IGPU_ENABLE=1 ollama
serve`. It runs on the Radeon 780M iGPU over Vulkan (~236–286 prompt
tokens/s). The driver takes `OLLAMA_ENDPOINT`, and the server was stopped
by its PID afterwards. I pulled qwen3:8b and qwen3:4b-instruct. I also made
`qwen3-8b-ombuto-nothink`, a copy of qwen3:8b whose template always takes
the no-think path.

**Changes** (Investigate only, with unit tests in
`investigateCloseoutFixes.test.js`):

1. The default instructions ask for a `[path:start-end]` citation for each
   file the answer names. The lines must be ones a result gives: a row's
   startLine and endLine, a function's lines, or an entry point's line.
2. **Line-hint retry.** If an answer names files, cites no valid lines, and
   the step results give lines for those files, it is asked once more. The
   correction lists those lines, for example `[src/app.js:3] (GET /items,
   step 1)`, and they come from `investigateLineHints`. Only lines whose
   path was sent to the model count, so a step the guard withheld gives
   none. This was the change that got line citations: before it, five of
   eight answers on the iGPU were correct, and none cited lines.

**Result: met** (`retry11-g2`, gpt-oss:20b, 193 s). It called
`list_chokepoints` (2 rows) and reached the time bound. Its answer named
both chokepoints and cited `[step:1]`. The line-hint retry ran, and the
final answer added `[src/jefffinance/__main__.py:1]`,
`[tests/test_smoke.py:8]` and `[tests/test_geometry_persistence.py:31]`.
Those are the `__main__` module and the `test_package_import` and
`test_main_window_has_settings_dao` functions; I checked them against the
source. All four citations show as valid chips in the UI, and the first one
opens `__main__.py` at line 1. The answer is correct: both chokepoints are
reached by tests (`reachTest` 4 and 46), and both last changed on 2 May
2026. It is stored as answer 41 (`investigate`), with one `ai_tool_call`
row. The `insight.db` hash was the same before and after.

**Other runs:**

- gpt-oss: correct with step citations only (2 runs), or a misread question
  ("tests that changed this month").
- qwen3 8B (thinking off) and qwen2.5 7B: mostly correct reasoning, but
  CANNOT_ANSWER or no lines.
- One gpt-oss run ran out of iGPU memory while another model was loaded.
- On the CPU, qwen3 8B with thinking spent the 2-minute bound before its
  first call. qwen3 8B without thinking gave a 13k-token turn that passed
  Node fetch's 300 s headers timeout (Ollama sends headers only after
  prompt processing), and the app reported "Ollama isn't responding".

**Follow-ups:**

- Give Ollama chats a longer fetch headers timeout, or say "still
  processing" instead of "not reachable".
- Ask's Markdown renderer shows pipe tables as raw text (screenshot 12).

## Embedded default model

The model is Qwen2.5-Coder 3B, and the provider reports it as supporting
tools. Investigate fails at once: "The default context shift strategy did
not return a history that fits the context size. This may happen due to the
system prompt being too long". The Investigate system prompt plus the tool
definitions don't fit the embedded host's context. The error card shows the
message, with Retry and LLM Settings. This is the "may need a larger model"
risk in epic 36 §10.
