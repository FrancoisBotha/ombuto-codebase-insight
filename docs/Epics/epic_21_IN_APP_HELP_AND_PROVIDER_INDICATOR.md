# Epic 21: In-App Help, Metric Tooltips & LLM Provider Indicator

Status: BUILDING
Owner: human
Created: 2026-11-21
Last Updated: 2026-11-21
Depends On: epic_10_ASK_LOCAL_AI, epic_11_REMOTE_AI_WITH_GUARD, epic_13_LOCAL_CLI_AND_LLM_GUARD

---

## 1. Purpose
Make every screen explain itself. A new user looking at Hotspots or
Complexity should not need the docs to know what a number means or what
to do about it.

The epic has three parts:
- **Help panel:** a collapsible panel on the right of every screen. It
  explains what the screen shows and how to read it, and has a chatbot
  for questions about the screen ("why is this file at the top?").
- **Metric tooltips:** every metric label, column header and score
  explains itself on hover or focus: what it is, how it is computed, and
  what a high or low value means.
- **LLM provider indicator:** the title bar shows clearly which AI method
  is in use (method, provider and model) and whether it is ready. Display
  only; switching stays in Settings (decided 2026-11-21).

All three read from one source of truth: a metric glossary and per-screen
help content bundled with the app, so the tooltip, the help text and the
chatbot never contradict each other.

**Working increment:** On any screen, the user opens the help panel and
reads what the screen shows, hovers a metric and gets its explanation,
asks the help chatbot a question about what's on screen and gets an
answer grounded in the help text and the screen's data, and can see in
the title bar which provider and model answered.

## 2. User Story
As a developer opening an unfamiliar codebase in this app,
I want each screen and metric to explain itself, and to ask questions
about what I'm looking at,
So that I understand the analysis without reading separate documentation.

## 3. Scope
- **In Scope:**
  - **Metric glossary** (`src/shared/help/metrics.json`): one entry per
    metric shown anywhere in the UI. Fields: `id`, `name`, `short` (the
    tooltip sentence, at most 200 characters), `long` (the help text),
    `computedFrom` (the module or table that computes it), `formula` when
    there is one, `direction` (higher is better / worse / neutral),
    `thresholds` with labels where the UI colours values, and `screens`.
    The text must match the code that computes the metric.
  - **Per-screen help** (`src/shared/help/screens/<screen>.md`), one file
    for each of the 15 screens:
    - Welcome, Indexing, Overview, Size & Inventory, Architecture,
      Complexity, Code Quality, Dependencies
    - Hotspots, Commit History, Ask the Codebase, Diagrams, Files
      (file view), Share Report, Settings

    Each file has fixed sections:
    - "What this screen shows"
    - "How to read it"
    - "Metrics on this screen" (generated from the glossary, not
      duplicated)
    - "What to do next"
    - "Common questions"
  - **Help panel:** a collapsible right-hand column in the app shell,
    beside the current screen.
    - Opening and closing:
      - a "?" button at the right of the title bar opens and closes it,
        and so do F1 and Ctrl/Cmd+/;
      - "Help" in the command palette opens it.
    - Open/closed state and width persist in app settings, and the
      width can be changed by dragging.
    - It follows the current screen.
    - It has two tabs:
      - **About this screen:** renders the screen's help and its
        metrics.
      - **Ask about this screen:** the chatbot.
  - **Screen context:** for each screen, main builds a short, bounded
    summary of what the screen is showing right now.
    - It is built from the same query modules the screen uses
      (`src/main/queries/*`), not from the DOM.
    - Examples: Overview gives the health score, subscores and top
      risks; Hotspots gives the top 10 with their churn, complexity and
      owners.
    - The renderer sends only a small plain descriptor: the screen id,
      the selected file, tab and filters.
  - **Help chatbot:** a fixed LangGraph.js graph that follows the
    Architecture §3 AI orchestration rules (no tool-calling, no LangChain
    model wrappers, the guard is a node).
    - Nodes: loadHelp → buildContext → guard → generate → validate.
    - Grounding: it answers only from the screen's help text, the
      glossary and the screen context, and says so when the answer
      isn't there.
    - Questions about the code itself are handed off to Ask the Codebase
      with the question prefilled.
    - Answers stream and can be cancelled.
    - Remote providers: the screen context goes through the outbound
      guard and is logged in `guard_log` with request kind `help`.
    - History is per screen and kept only for the session; there is no
      `ai_*` storage.
    - It uses the active provider. If none is configured, the About tab
      still works fully and the chat tab links to LLM settings.
  - **Metric tooltips:**
    - A design-system `OmTooltip` component (hover after a short delay,
      keyboard focus, `aria-describedby`, placed within the window)
      replaces the native `title` attribute on metric labels, column
      headers, subscores and scores.
    - Each tooltip shows the glossary's name, short text, how the value
      is computed and, where the UI colours the value, which band the
      current value is in.
    - A "More in help" link opens the help panel at that metric.
  - **Provider indicator (read-only):** the title-bar badge (FR-075) is
    more visible. It shows method · provider · model, for example:
    - "Local · Embedded · Qwen2.5-Coder 3B"
    - "Local · Ollama · llama3.1:8b"
    - "OpenRouter · anthropic/claude-sonnet"
    - "Direct API · Anthropic · claude-sonnet"
    - "Local CLI · Claude Code"

    A readiness dot shows the provider's state:
    - ready;
    - not configured;
    - model not downloaded;
    - unreachable;
    - downloading.

    Hovering it shows details: where data goes, the endpoint for Ollama,
    and the guard state. Main supplies this through the privacy mode
    payload, extended with `provider`, `model` and `readiness`.
- **Out of Scope:**
  - Switching provider from the indicator (decided 2026-11-21: read-only).
  - Help content in languages other than English.
  - Fetching help from the internet; help is bundled with the app.
  - Saving help chats between sessions.
  - Guided tours or onboarding walkthroughs.

## 4. Functional Requirements
1. FR-144: Every screen has a collapsible right-hand help panel. It opens
   and closes from the title bar's "?" button, F1, Ctrl/Cmd+/ and the
   command palette, remembers its open state and width, and follows the
   current screen.
2. FR-145: The help panel's "About this screen" tab shows the screen's
   bundled help: what the screen shows, how to read it, the metrics on the
   screen (from the metric glossary), what to do next and common
   questions. It works without any AI provider.
3. FR-146: The help panel's "Ask about this screen" tab answers questions
   from the screen's help, the metric glossary and a bounded summary of
   the data the screen is showing. It streams, can be cancelled, keeps
   history per screen for the session, says when it can't answer from
   that material, and offers to hand code questions to Ask the Codebase.
   With no provider configured it links to LLM settings.
4. FR-147: With a remote provider, the help chatbot's request (including
   the screen summary) passes through the outbound guard and is logged in
   `guard_log` with request kind `help`, shown in Settings → What was sent.
5. FR-148: Every metric label, column header, subscore and score shows a
   tooltip on hover and keyboard focus with the metric's name, a short
   explanation, how it is computed and, where the value is coloured, which
   band the current value is in, plus a "More in help" link to the help
   panel.
6. FR-149: The title bar always shows the active AI method, provider and
   model (for example "OpenRouter · anthropic/claude-sonnet") with a
   readiness state (ready, not configured, model not downloaded,
   unreachable, downloading). Hovering shows where data goes and the guard
   state. The indicator is display only.

## 5. Non-Functional Requirements
1. NFR-041: Help text and tooltips come from one glossary and one help file
   per screen. A test fails when a metric shown in the UI has no glossary
   entry, a glossary entry names a module that doesn't exist, or a screen
   has no help file.
2. NFR-042: The screen summary sent to the help chatbot is at most 2,000
   tokens (estimated), contains only data the screen already shows, and is
   built in main from the query modules. Opening the panel or switching
   screens never sends anything to a provider; only a question does.
3. NFR-043: Tooltips appear within 300 ms of hover or focus, never cover
   the value they describe, stay inside the window, and are reachable and
   dismissible by keyboard (Esc).

## 6. UI/UX Notes
- The panel is 340 px wide by default (resizable 280–560 px) and pushes the
  screen content rather than overlapping it. When collapsed it takes no
  space. It uses the inspector panel styling of Architecture/Diagrams.
- The "?" button sits left of the provider badge in the title bar and is
  highlighted while the panel is open.
- Chat answers show which sources they used: "this screen's help",
  "glossary: Bus factor", "screen data". The AI block eyebrow shows the
  provider and model, matching the title-bar badge.
- Tooltip layout: metric name (bold), short text, then a muted "Computed
  from …" line, the band for the current value when relevant, and "More
  in help ›".
- Provider readiness colours: ready = mint, downloading = blue, not
  configured / model missing = yellow, unreachable = danger. The badge text
  is at full contrast (today it is 65% white at .68rem).

## 7. Data Model Impact
- No new tables. Help chats are session-only and not stored in `ai_*`.
- `guard_log.request_kind` gains the value `help`. Update the column
  comment in `Schema.ddl` (and `REQUEST_KINDS` in
  `src/main/ai/guard/guardedSend.js`) in the same ticket. This is not a
  structural change, so `SCHEMA_VERSION` stays as it is unless a
  migration is needed.

## 8. Integration Impact
- New IPC: `help:context` (screen descriptor → summary), `help:ask`,
  `help:cancel` and a help event stream, through the preload bridge and
  the data seam. All arguments are plain objects: Vue reactive proxies
  can't be cloned over IPC (see the epic 17 fix).
- The privacy mode payload (`PRIVACY_MODE_GET` / `PRIVACY_MODE_EVENT`)
  gains `provider`, `model` and `readiness`.
- The help graph reuses the provider interface, `guardedSend` and the
  streaming and cancel plumbing from the Ask flow.

## 9. Acceptance Criteria
- [ ] The application builds and runs. On every screen the help panel
      opens and closes and shows that screen's help.
- [ ] Hovering or focusing any metric shows its glossary tooltip, and
      "More in help" opens the panel at that metric.
- [ ] On Hotspots with jefffinance open, "why is the top file first?" is
      answered from the screen data (its churn and complexity) with an
      embedded or Ollama model, and through the guard with a remote
      provider (visible in What was sent).
- [ ] The title bar shows method, provider, model and readiness for each
      provider type, and changes when the provider changes in Settings.
- [ ] The glossary/help coverage test (NFR-041) passes, and
      `npx vitest run` passes, including `tests/unit/schema.test.js`.

## 10. Risks & Unknowns
- Help text drifts from the code as metrics change. NFR-041's test
  catches missing entries but not wrong wording, so metric changes must
  update the glossary in the same ticket (add this to CLAUDE.md in the
  closeout ticket).
- Small local models may answer beyond the material. The validate node
  rejects answers that cite no source and retries once, as Ask does.
- Screen summaries for large repos must be truncated sensibly (top N
  rows), not cut mid-row.

## 11. Dependencies
- epic_10_ASK_LOCAL_AI: providers, streaming, cancel, LangGraph pattern.
- epic_11_REMOTE_AI_WITH_GUARD: outbound guard, `guard_log`, privacy
  badge (FR-075).
- epic_13_LOCAL_CLI_AND_LLM_GUARD: CLI providers in the badge.
- Every screen epic (01–09, 14, 17–20): their metrics go in the glossary.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md (§3 AI orchestration rules)
- data_model: docs/Data Model/Schema.ddl
- epic: epic_21_IN_APP_HELP_AND_PROVIDER_INDICATOR.md

## 13. Implementation Notes
Tickets: HELP-001 to HELP-012 (backlog). Glossary and help content come
first, because the tooltips, panel and chatbot all read them.
