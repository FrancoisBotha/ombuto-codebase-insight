# Epic 36: Insight Tools (Read-Only Tool Surface for AI)

Status: IMPLEMENTED (closeout TOOLS-008, 2026-11-23). The Ollama working increment is met: gpt-oss:20b on Ollama (Vulkan on the closeout machine's Radeon 780M iGPU) answered correctly with a validated step citation and three validated line citations (§14).
Owner: human
Created: 2026-11-22
Last Updated: 2026-11-23
Depends On: epic_10_ASK_THE_CODEBASE, epic_11_OUTBOUND_GUARD, epic_25_PROMPTS_IN_SETTINGS, epic_27_FLOW_REACH_AND_CHOKEPOINTS

---

## 1. Purpose
Each analysis leaves a lot of data in `insight.db`: metrics, reports, the
call and import graphs, flow reach, history, dependencies, AI outputs. Today
that data reaches AI in only two ways:
- the fixed retrieval of each AI flow;
- screen data the app chooses.

An AI can't ask its own question of the data, such as "which chokepoints have
no tests and changed in the last 30 days?".

This epic adds a **read-only tool surface** over `insight.db` that AI can
call. It has two kinds of tool:
- **Curated tools:** named and parameterised, for the main insights.
- **One guarded SQL tool:** for questions the curated tools don't cover.

Two kinds of caller use the same tools:
- **External agents** (Claude Code, Codex, Cursor and others) through a
  local MCP server.
- **In-app models** through a new opt-in **Investigate** mode in Ask the
  Codebase, where the model calls tools in a bounded loop.

No tool and no tool call can change the database. That's the main
requirement, and it is enforced in layers (§3.1).

**Working increment:** Ask, with Investigate on and Ollama, answers "which
files are chokepoints with no tests that changed this month?" on
jefffinance. It shows its steps: `list_chokepoints`, then `run_sql` joining
`metric_file` and history. Each step shows its arguments and row count, and
the answer cites files and steps. Claude Code, with the Insight MCP server
added, answers the same question from the terminal. In both cases the
`insight.db` hash is unchanged afterwards.

## 2. User Story
As a developer, I want AI tools to query everything Insight has learned about
my repo, safely and without being able to change it, so that I can get
answers that the screens and fixed AI flows don't give.

## 3. Scope

### 3.1 Read-only enforcement (all tools)
- Tools get only a **dedicated connection**, opened with
  `readonly: true, fileMustExist: true` and `PRAGMA query_only = ON`. They
  never get the pipeline's writer or the main-process connection.
- Tool handlers are the only code that touches that connection, and they live
  in `src/main/ai/tools/`. A boundary test fails if anything else imports the
  read-only opener or the registry's handlers.
- The SQL tool adds statement checks (§3.3). The adversarial test suite
  (NFR-068) proves that a list of write attempts fails and that the database
  file's hash and mtime don't change.
- Nothing the tools do is written to `insight.db`:
  - The MCP server logs calls to a file in userData.
  - Investigate's steps are stored in `ai_tool_call` by the Ask graph's
    store node, on the normal AI-service writer, never on the tools'
    connection.

### 3.2 Curated tools
Each tool has:
- a name;
- a one-line description;
- a JSON schema for its arguments, checked before it runs;
- a scope (§3.4);
- a handler that reuses the existing query modules in `src/main/queries/`,
  so a tool answers exactly what the screen shows.

Results are JSON rows with a `truncated` flag and a `total`.

| Tool | Scope | Returns |
|---|---|---|
| `get_overview` | metrics | health score, scored sub-scores, top risks, counts (as Overview) |
| `list_hotspots` | metrics | ranked files by a metric, with path prefix and limit |
| `get_file_insights` | metrics | one file's metrics, owners, churn, tests, flow reach, chokepoint marks |
| `list_entry_points` | metrics | entry points by kind with reach (Epic 27) |
| `list_chokepoints` | metrics | chokepoint files and the entry points they dominate |
| `list_risks` | metrics | report risks by level |
| `list_dependencies` | metrics | packages, versions, vulnerabilities, licences |
| `list_quality_findings` | metrics | duplication, dead code, TODOs, untested files |
| `list_modules` | raw | modules with size, complexity, imports in/out |
| `list_symbols` | raw | symbols in a file or matching a name |
| `get_callers` / `get_callees` | raw | call-graph neighbours of a symbol or file, with edge strength |
| `get_history` | raw | commits touching a path, authors, dates |
| `search_code` | source | FTS5 search over file content: path:line and snippet |
| `read_file` | source | a line range of a file at the analysed commit (capped at 400 lines) |
| `list_ai_outputs` | ai | stored AI answers, summaries, diagrams and the code map, each labelled `model_generated: true` |
| `list_guard_log` | ai | guard decisions (kind, provider, decision, reason), never the payloads that were blocked |
| `describe_schema` | (always) | tables and columns from `Schema.ddl` with the layer rules, for `run_sql` |
| `run_sql` | per table | §3.3 |

Secret findings are always returned **masked**, as the Dependencies >
Secrets screen shows them. No tool, `run_sql` included, returns a secret's
value or the full matched text.

### 3.3 Guarded SQL tool (`run_sql`)
The SQL tool:
- accepts **one** statement. better-sqlite3's `prepare` rejects more than
  one.
- requires `stmt.reader === true` and `stmt.readonly === true`. This rejects
  INSERT, UPDATE, DELETE, REPLACE, CREATE, DROP, ALTER, ATTACH, DETACH,
  VACUUM, REINDEX and DML in CTEs.
- rejects `PRAGMA` except an allowlist of read pragmas (`table_info`,
  `table_xinfo`, `index_list`, `index_info`, `foreign_key_list`).
- rejects `load_extension` and any table outside `Schema.ddl` and
  `sqlite_schema`.
- applies scopes per table:
  - `raw_file_content` and the FTS tables count as `source`;
  - `ai_*` and `guard_log` count as `ai`;
  - a query naming a table whose scope is off is rejected and says which
    one.
- masks secret columns (a column mask list kept next to the registry and
  tested against `Schema.ddl`).
- runs in a **query host** child process with a 5 s limit. On timeout the
  child is killed and restarted, and the call returns `timeout`.
- has limits: 100 rows by default and at most 500, cells cut at 2,000
  characters, and the whole result capped at 6,000 estimated tokens. It
  reports `truncated`.

### 3.4 Scopes
There are four scopes. Settings > AI tool access turns each one on or off,
and the settings apply to both callers.

| Scope | Default |
|---|---|
| `metrics` (metric_*, report_*) | always on |
| `raw` (raw_* without file contents) | on |
| `source` (file contents, FTS) | on |
| `ai` (ai_*, guard_log) | on |

- `ai` results are labelled model-generated, and the Investigate prompt
  says they are unverified.
- The `ai_*` quarantine (NFR-018) still holds: only `src/main/ai/` names
  those tables. The tool registry lives there.

### 3.5 MCP server for external agents
- It's a stdio MCP server, `insight-mcp`, with a small JSON-RPC
  implementation of `initialize`, `tools/list` and `tools/call` and the
  protocol version pinned. There is no new dependency.
- It's started as `electron <app>/src/mcp/server.js --repo <path>` with
  `ELECTRON_RUN_AS_NODE=1`, so better-sqlite3's Electron build loads.
- It resolves `insight.db` through `src/shared/db/insightDb.js` and uses the
  latest analysed commit unless a tool is given `commit`.
- It's **off by default**. When Settings > AI tool access is off, the
  server starts, lists no tools, and answers every call with "Insight tool
  access is turned off in Settings".
- It has no network listener.
- Every call is appended to `userData/tool-calls.jsonl` (time, caller
  `mcp`, tool, arguments, rows, truncated, duration). File content is never
  logged.
- Settings shows, for Claude Code, Codex and Cursor:
  - the command to copy;
  - the config snippet to copy;
  - the scopes;
  - the last 50 calls from the log.

### 3.6 Investigate mode (in-app tool-calling)
This is a deliberate change to Architecture §3, "The model never chooses
tools" (decided 2026-11-22, see §4 there).

- Ask gets an **Investigate with tools** switch. It is off by default and
  remembered per repo. With it off, Ask is unchanged.
- **Graph `investigate`**: guard-check the question → loop
  {generate → parse tool call → validate arguments → run tool → guard node
  on the result → append} → final answer → validate → store.
  - The loop is bounded: at most 8 tool calls, 2 minutes, and a tool-output
    budget from the provider's context (HELP-013 / `snippetBudget`). When a
    bound is hit, the model is told to answer with what it has.
  - The model can call only registry tools in enabled scopes. An unknown
    tool or bad arguments returns an error result, which counts as a call.
- **Guard:** for a remote provider, every tool result goes through the guard
  node before it's sent, just as Ask's snippets do:
  - deny list and PII rules;
  - the LLM guard when it is on.

  A blocked result is replaced with "[withheld by the outbound guard]" and
  logged in `guard_log` with `request_kind` `tool`. Local providers skip
  the guard, as today.
- **Citations:** code claims cite `path:line`, as Ask does. Data claims
  cite the step, `[step:3]`. The validator checks that each step exists and
  that each cited path appears in that step's result or in `raw_file`.
  Unsupported claims are marked unverified, as in Ask.
- **Providers:** providers get a new `supportsTools()` method and tool
  definitions in `generate`:
  - Ollama: `tools` in `/api/chat`;
  - OpenRouter and the direct API: native tools;
  - embedded: node-llama-cpp functions;
  - local CLI providers: not supported; Settings points their users to the
    MCP server instead.

  When the active provider or model doesn't support tools, the switch is
  disabled and says why.
- **Prompt** `investigate.system` in the prompt registry (Epic 25):
  - editable instructions;
  - locked parts: tool rules, the citation format, the
    "AI outputs are unverified" rule and the CANNOT_ANSWER sentence.
- **Storage:** each step is stored in `ai_tool_call`. The answer stays in
  `ai_answer`, with `mode = 'investigate'`.
- **UI:** the answer shows a **Steps** list. Each step shows the tool,
  arguments and row count, an expandable result table (rows as returned),
  and guard decisions. Steps open the related screen where there is one
  (file view, Hotspots).

### 3.7 Out of scope
- Write tools of any kind, including "annotate" or "save query".
- Tools that read the repo working tree. Tools read only `insight.db`; Code
  Map's CLI run (Epic 26) is the only place an agent reads the repo.
- A network (HTTP/SSE) MCP transport.
- Tool-calling in other AI flows (help, explanations, diagrams, report).
- Saved or shared SQL queries.

## 4. Functional Requirements
1. FR-199: A tool registry in `src/main/ai/tools/` has the curated tools of
   §3.2. Each has a JSON-schema-checked argument set, a scope and a handler
   built on the existing query modules. Results are JSON rows with `total`
   and `truncated`, secrets are always masked, and AI outputs are labelled
   model-generated.
2. FR-200: `run_sql` runs one read-only SELECT (or an allowlisted read
   pragma) on the tools' read-only connection in a query host, with per-table
   scopes, secret-column masking, a 5 s timeout and row, cell and token caps.
   `describe_schema` returns the tables, columns and layer rules from
   `Schema.ddl`.
3. FR-201: A local stdio MCP server exposes the registry to external agents
   for one repo. It is off by default and controlled by Settings > AI tool
   access, which has scopes, setup snippets for Claude Code, Codex and
   Cursor, and the last 50 calls from a local call log.
4. FR-202: Ask has an opt-in Investigate mode. The model calls registry
   tools in a bounded loop (at most 8 calls, 2 minutes, context-sized
   budget). Every result goes through the guard node for remote providers.
   The answer cites code lines and steps, both validated. The steps are
   stored in `ai_tool_call` and shown as an expandable Steps list.
5. FR-203: Providers report whether they support tool calls and accept tool
   definitions (Ollama, OpenRouter, direct API, embedded). The Investigate
   switch is disabled, with the reason, for providers and models that don't.

## 5. Non-Functional Requirements
- NFR-068: The tool surface can't change `insight.db`.
  - An adversarial suite runs each write attempt through `run_sql` and the
    curated tools' arguments, and checks that each is rejected and that the
    file's SHA-256 and mtime are unchanged. The attempts:
    - INSERT, UPDATE, DELETE, REPLACE and UPSERT;
    - CREATE, DROP and ALTER, including temp tables;
    - ATTACH, DETACH, VACUUM and VACUUM INTO, REINDEX;
    - write pragmas, including `writable_schema`;
    - multiple statements and DML inside CTEs;
    - `load_extension`;
    - SQL injected through curated tool arguments.
  - A boundary test checks that only `src/main/ai/tools/` imports the
    read-only opener, and that the opener sets `readonly` and `query_only`.
- NFR-069: Tool calls are bounded:
  - `run_sql` stops at 5 s, and the query host is killed and restarted;
  - results are capped at 500 rows, 2,000 characters per cell and 6,000
    estimated tokens;
  - the Investigate loop stops at 8 calls or 2 minutes.

  A test with a slow recursive CTE checks the timeout.
- NFR-070: Tool access is local and visible:
  - the MCP server is off by default and has no network listener;
  - every MCP call is logged locally, without file content;
  - in Investigate, every tool result sent to a remote provider passes the
    guard node, and blocked results are logged in `guard_log`;
  - the scopes apply to both callers.
- NFR-072: Curated tools agree with the screens. Known-answer tests on the
  fixture database compare `get_overview`, `list_hotspots`,
  `list_chokepoints` and `get_file_insights` with the query modules the
  screens use, field for field.

## 6. UI/UX Notes
- **Settings > AI tool access** (a new section on the General tab):
  - an "Allow AI tools to query this app's data" switch (off);
  - the four scope checkboxes;
  - "Connect an external agent", with a Claude Code / Codex / Cursor picker,
    the command and config snippet, and Copy buttons;
  - "Recent tool calls": a table of the last 50 calls with time, caller,
    tool, rows and duration;
  - a note: "Tools can only read. They can't change your analysis or your
    repo."
- **Ask:**
  - an "Investigate with tools" switch beside the provider badge, with a
    tooltip explaining it ("The model chooses which queries to run, up to 8
    steps. Slower, and it uses more of the model's context.");
  - while running, steps stream in as "Step 2 · list_chokepoints · 14 rows";
  - the answer has a collapsible Steps list above Sources;
  - with a remote provider, each step shows a guard chip (sent, redacted or
    withheld).
- **Help:** `ask.md` gains an Investigate section, and a new
  `settings-tools.md` section explains scopes and the MCP setup. Glossary
  entries: "tool call", "scope".

## 7. Data Model Impact
- New table `ai_tool_call`:
  - `answer_id` (references `ai_answer`), `seq`;
  - `tool`, `args_json`, `status` (ok, error, timeout, rejected, withheld);
  - `rows`, `truncated`, `result_json` (capped as returned);
  - `guard_decision`, `duration_ms`, `created_at`.
- `ai_answer` gains `mode` (`ask` or `investigate`, default `ask`).
- `guard_log.request_kind` gains `tool`.
- `Schema.ddl` and `SCHEMA_VERSION` are updated in the same ticket, per
  CLAUDE.md.
- Nothing is written to `insight.db` by the MCP server. Its call log is
  `userData/tool-calls.jsonl`, rotated at 5 MB.

## 8. Integration Impact
- **Providers:** `supportsTools()` and a `tools` argument in `generate()`.
  Tool calls come back as `{ toolCalls: [{ id, name, arguments }] }` next to
  the text.
- **Guard:** a `tool` request kind. The guard node runs on tool results.
- **Prompt registry:** `investigate.system` and `investigate.stepResult`.
- **Architecture §3:** the "model never chooses tools" rule gains this third
  exception. §4 records the decision.

## 9. Acceptance Criteria
- [x] Every curated tool and `run_sql` run against the fixture database and
      return the documented shapes; the known-answer tests match the screens.
- [x] The NFR-068 adversarial suite passes, and the database hash is
      unchanged after the full suite.
- [x] Claude Code, with the MCP server configured for jefffinance, lists the
      tools and answers a chokepoint question. Turning the setting off makes
      the server refuse calls. Calls appear in the log.
- [x] Investigate on Ollama answers the working-increment question with
      validated step and line citations. On a remote provider (OpenRouter,
      if a key is available) the guard chips show and `guard_log` has `tool`
      rows. **Met** (§14): gpt-oss:20b on Ollama, running on the iGPU,
      answered correctly ("no file matches": both chokepoints are reached by
      tests) with `[step:1]` and three validated line citations (answer 41,
      `docs/ScratchPad/tools-008-e2e/12-…`, `13-…`). No OpenRouter key
      was available, so the remote half was not run (unit tests cover it).
- [x] Turning off the `source` scope makes `read_file`, `search_code` and
      `run_sql` on `raw_file_content` (the table is `raw_blob_content`)
      refuse, in both callers.
- [x] The Investigate switch is disabled, with the reason, on a provider
      without tool support.

## 10. Risks & Unknowns
- **Small models call tools badly.** The embedded 3B model may loop or
  invent tools. The bounds and argument validation keep this safe, not
  useful. Investigate may need a larger model; the Settings hint says so.
  To measure in ticket 8.
- **Remote providers see more of the code.** With `source` on, `read_file`
  can send any file to a remote model. The guard runs on it, but this is more
  exposure than Ask's snippets. The tooltip and help say so, and `source` can
  be turned off.
- **The query host adds a process.** It's only started on the first
  `run_sql` call.
- **MCP protocol drift.** The version is pinned. A newer client that refuses
  the older version would need an update.

## 11. Dependencies
- Epic 10 (Ask graph and citation validator), Epic 11 (guard node and
  `guard_log`), Epic 25 (prompt registry) and Epic 27 (entry points, flow
  reach, chokepoints) are required.
- HELP-013's budget helper (`snippetBudget`, `budgetInfo`) sizes the tool
  output budget.

## 12. References
- `docs/Architecture/Architecture.md` §3 (AI orchestration rules), §4
  ("Insight tools", 2026-11-22)
- `docs/Data Model/Schema.ddl`
- `src/main/queries/`, `src/shared/db/insightDb.js`,
  `src/main/ai/guard/`, `src/main/ai/prompts/promptRegistry.js`

## 13. Implementation Notes
- Order: registry + read-only connection → remaining tools and scopes →
  `run_sql` and the adversarial suite → MCP server → Settings panel →
  provider tool support → Investigate graph → Ask UI and closeout.
- The MCP server and Investigate share the registry. Callers differ only in
  how they're scoped, logged and guarded.

## 14. Closeout (TOOLS-008, 2026-11-23)
Recorded in `docs/ScratchPad/tools-008-e2e/README.md`, with screenshots and
raw results.

- **Ask UI.** The switch, the streamed "Step N · tool · rows" lines, the Steps
  list (tool, arguments, rows, result table, open-screen link) and the
  disabled state with the provider's reason all work in the running app.
- **Claude Code + MCP:** pass. It answered the working-increment question
  from six tool calls ("no file matches": the two chokepoints have tests and
  last changed in May 2026). With `source` off, `read_file` is not listed
  and `run_sql` on `raw_blob_content` is refused. `insight.db` SHA-256 and
  mtime were unchanged.
- **Source scope in Investigate:** with `source` off, `read_file` and
  `search_code` return `scope_off` and `run_sql` on `raw_blob_content` is
  rejected naming the scope, through the same scoped registry; hash unchanged.
- **Investigate on Ollama: not met.** The machine runs Ollama on CPU only.
  - At `num_ctx` 4,096 the tool definitions (~3,300 tokens) left no room, and
    Ollama cut the system prompt. Tool chats now run at 16,384
    (`OLLAMA_TOOLS_CONTEXT_SIZE`), and the budget is sized from it.
  - Models filled the optional `commit` argument with "latest", "HEAD" or
    "". Investigate no longer offers `commit`, and ignores it.
  - After both fixes, gpt-oss:20b called valid tools but hit the bounds: CPU
    turns took minutes, and `describe_schema` (88 rows) used the whole
    budget. qwen2.5 1.5B called `list_chokepoints` correctly and answered in
    34 s, but without citations.
  - Follow-ups: rerun on a GPU or with a remote provider, and consider a
    compact `describe_schema` result.
- **Investigate on Ollama, retry: partly met.** 25 more runs with qwen2.5
  1.5B, 3B and 7B, and qwen2.5-coder 7B, led to five fixes:
  - The system prompt states today's date.
  - When no file matches, the model is asked for a cited answer instead of
    CANNOT_ANSWER.
  - Like Ask, Investigate asks once more (`investigate.retry`) when an
    answer built on steps has no valid citation.
  - `""` for an optional argument that can't be empty counts as not given.
  - An unknown-argument error lists the arguments the tool takes.

  Results:
  - **qwen2.5 7B, correct answer:** "no recent changes to chokepoints
    without tests" (the latest commit is from May 2026). Three validated
    step citations; stored as `investigate` with two `ai_tool_call` rows.
  - **qwen2.5 7B, another run:** step and line citations all validated, but
    its claims were wrong.
  - In that retry, no local run gave a correct answer with a validated line
    citation.
  - **Timing:** the 2-minute bound is checked between turns, so on CPU one
    turn can run past it (141–432 s per question). Follow-up: bound the
    turn, or warn when Ollama runs on the CPU.
- **Investigate on Ollama, second retry: met.** Two changes, then runs on a
  second Ollama server with Vulkan on the Radeon 780M iGPU (prompt processing
  about 6× faster than on the CPU):
  - The default instructions ask for a `[path:start-end]` citation for each
    file the answer names, from the lines a result gives (startLine and
    endLine, a function's lines, an entry point's line).
  - The retry also fires when an answer names files, cites no lines, and the
    results give lines for those files. It lists those lines
    (`investigateLineHints`). The lines come only from what was sent to the
    model, so a withheld step gives none.

  Results (`results.json` → `retry-2026-11-23-gpu`):
  - **gpt-oss:20b, met (`retry11-g2`, 193 s):** "There are no chokepoint
    files in this repository that both have no tests reaching them, and
    have been changed in the last month", because both chokepoints are
    reached by tests (`reachTest` 4 and 46). That is correct. Citations: `[step:1]`,
    `[src/jefffinance/__main__.py:1]`, `[tests/test_smoke.py:8]` and
    `[tests/test_geometry_persistence.py:31]`, all valid; the lines are
    the cited entry points. Stored as answer 41, mode `investigate`, one
    `ai_tool_call` row. `insight.db` hash unchanged.
  - The other runs: gpt-oss was often correct with step citations only, or
    misread the question. qwen3 8B (thinking off) and qwen2.5 7B were mostly
    correct or CANNOT_ANSWER. On the CPU, qwen3 8B with thinking hit the
    2-minute bound before its first call. A 13k-token turn passed the
    client's 300 s fetch headers timeout and was reported as "not
    reachable" (follow-up). One gpt-oss run ran out of iGPU memory.
- **Embedded default model (Qwen2.5-Coder 3B): documented limit.** The system
  prompt plus tool definitions don't fit its context. node-llama-cpp fails
  with "The default context shift strategy did not return a history that fits
  the context size". Investigate needs a larger model, as §10 expected.
- **OpenRouter:** not run, because no key was available. Guard chips and
  `guard_log` `tool` rows are covered by unit tests only.
