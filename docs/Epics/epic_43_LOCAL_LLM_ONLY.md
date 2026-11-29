# Epic 43: Local LLM Only

Status: DONE
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-28
Depends On: epic_10_ASK_LOCAL_AI, epic_11_REMOTE_AI_WITH_GUARD, epic_13_LOCAL_CLI_AND_LLM_GUARD

---

## 1. Purpose
The owner wants one switch on the Settings screen, **Local LLM only**,
that guarantees no external LLM service is used. Today the user has to
remember not to pick OpenRouter, the Direct API, a Local CLI or a remote
Ollama endpoint, and nothing stops a later change of the provider.

## 2. What counts as external
A request is external when it leaves this machine for an LLM. That is
the same rule `describe().remote` already uses (`providers/provider.js`):
- OpenRouter and the Direct API (Anthropic, OpenAI);
- the Local CLI providers (Claude Code, Codex, Gemini CLI), which send
  the prompt to their own provider;
- an Ollama endpoint that is not on the loopback interface.

Local: the embedded runtime, and Ollama on `127.0.0.1`, `::1` or
`localhost`.

**Out of scope.** Network calls that are not LLM requests: online
dependency lookups (they have their own switch), embedding or LLM model
downloads, and the MCP server (outside agents calling in). The setting's
help text says so.

## 3. Behaviour
- **Setting.** `localLlmOnly` in the provider settings store, default
  off, saved in main.
- **Turning it on.** If a remote provider is active, the active provider
  becomes Local · Embedded. A remote Ollama endpoint also switches to
  Embedded; the endpoint value is kept but can't be used.
- **While it is on (main, defence in depth).**
  - `setActiveProvider` refuses OpenRouter, Direct API and CLI ids.
  - Activating Ollama with a non-loopback endpoint, or saving one while
    Ollama is active, is refused.
  - `guardedSend` builds no remote client: `providerFor`, `describe`,
    `supportsTools`, `listOpenRouterModels` and `testCli` refuse with
    `ProviderError` code `local_only` instead of reaching the network.
    A refused request writes no guard_log row, since nothing was sent.
  - Every LLM caller (Ask, Explain, module summaries, diagrams, help,
    report narrative, investigate, code map) goes through that path, so
    none needs its own check; a test proves the code map and summaries
    refuse too.
- **Turning it off** changes nothing else; the user picks a provider again.

## 4. Settings UI
- A toggle **Local LLM only** at the top of the LLM Provider card, with
  the sub-line "No request is sent to an external LLM service. OpenRouter,
  Direct API, Local CLI and remote Ollama are turned off."
- While on, the OpenRouter, Direct API and Local CLI tabs are disabled
  with a tooltip saying why; the Ollama pane says a remote endpoint
  can't be used.
- The title-bar privacy badge says **Local only**.
- Help: `settings.md`, `screenContext.js`.

## 5. Tickets
| Ticket | Title | Depends on |
|---|---|---|
| LOCLLM-001 | Local LLM only setting and enforcement (backend) | – |
| LOCLLM-002 | Local LLM only toggle on Settings (frontend) | LOCLLM-001 |
| LOCLLM-003 | Local LLM only closeout: in-app check and help | LOCLLM-001, LOCLLM-002 |
