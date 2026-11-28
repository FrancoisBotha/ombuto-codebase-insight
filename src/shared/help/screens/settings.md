# Settings

## What this screen shows

Settings holds the app-wide options. They apply to every repository you open. There are four tabs: **General**, **Prompts**, **MCP** and **Databases**. The **General** tab has these sections:

- **LLM Provider**: which AI model the app uses for summaries, Q&A, tours and explanations. Deterministic analysis never uses an LLM. The **Local LLM only** switch at the top of the card makes sure no request goes to an external LLM service.
- **Outbound Guard**: checks every request to a remote provider before it leaves your machine.
- **What was sent**: a log of every request sent to a remote AI provider.
- **Defaults for new repositories**: the Analysis options a repository starts with. A repository copies them the first time it is opened. Changing a default later never changes an existing repository.
- **Appearance**: the theme, for the whole app.
- **Keyboard**: the main shortcuts. "Go to section ⌘1 – ⌘9" follows the sidebar order (use Ctrl instead of ⌘ on Windows/Linux):
  - Core Insights: ⌘1 Overview, ⌘2 Size & Inventory, ⌘3 Hotspots, ⌘4 Code Map.
  - Codebase: ⌘5 Commit History, ⌘6 Files.
  - Analyse: ⌘7 Architecture, ⌘8 Complexity, ⌘9 Code Quality. Dependencies, the last screen in Analyse, has no number shortcut.
  - Ask the Codebase keeps ⌘J. Diagrams is in **Understand** and has no number shortcut. Share Report and Analysis Pipeline also have no number shortcut.

The **Prompts** tab shows every AI prompt and lets you edit its instructions. The **MCP** tab is for external AI agents: how to connect one to the app's local MCP server, **AI tool access** (whether agents may query what the app has learned, and what they may read) and the **Available tools** they can call. The **Databases** tab lists the local database the app keeps for each analysed repository, and lets you delete one.

Settings for a single repository are not here. Its own Analysis options, **Ignored Paths**, **Risks** and **Entry points** are in **Repository Settings**. Open it from the sidebar item under the repository name, or click the repository name in the title bar.

### Local LLM only

This switch is at the top of the **LLM Provider** card and is off by default. While it is on, no request is sent to an external LLM service, that is, one that leaves this machine for an LLM:

- **OpenRouter** and **Direct API** (Anthropic, OpenAI).
- **Local CLI** (Claude Code, Codex, Gemini CLI), which sends the prompt to its own provider.
- Ollama with an endpoint not on this machine. Only `localhost`, `127.0.0.1` and `::1` are local.

**Local · Embedded** and Ollama on this machine keep working. Turning it on moves a remote provider to **Local · Embedded**; a remote Ollama endpoint is kept but can't be used. The remote tabs are disabled (hover to see why) and the title-bar badge says **Local only**. Every AI feature follows it, and a refused request is neither sent nor logged. Turning it off changes nothing else: pick a provider again.

Not covered, since they are not LLM requests: **Online dependency lookups** (they have their own switch), model downloads, and the **MCP** server (external agents calling in).

## How to read it

### Prompts

The **Prompts** tab lists every AI prompt grouped by flow, with the screens that use it. Select a prompt to see all its parts in send order. Edit instruction wording in the editor. Grey parts with a lock stay fixed; hover over the lock to see why. The «name» markers describe content inserted at request time. In editable wording, keep the corresponding `{name}` tokens.

**Save** stores changed instructions app-wide and marks the prompt **Customised**. **Discard changes** restores the last saved text. **Reset to default** removes that prompt's overrides and restores the shipped wording. Leaving with unsaved edits asks first. Validation errors appear beside the prompt. The LLM guard is **view only** because it is a security control.

If an update changes a shipped default under your override, **The default changed since you edited this** appears. Use **View new default** to inspect the new wording or **Reset to default** to adopt it.

Saved edits apply to the **next request**. Stored answers, explanations, summaries and diagrams are **not regenerated**.

### General

- Provider tabs: **Local · Embedded**, **Local · Ollama**, **OpenRouter**, **Direct API** and **Local CLI**. A green dot on a tab and **Active:** at the right show the provider in use. The open tab shows **ACTIVE** when it is the one in use.
- **Sent per request** and **Never sent**: What the active provider receives with each request, where it goes, and what is never sent. They change when you switch provider.
- Guard actions: **Secrets**, **Personal data** and **Deny-list** each have an action: **Off**, **Warn** (show the flagged spans and ask first), **Redact** (replace them) or **Block** (refuse the request).
- The **What was sent** table: **Time**, **Provider**, **Model**, **Kind**, **Bytes**, **Action** and **Findings**, newest first. Local providers send nothing, so they are not listed.
- **Defaults for new repositories** has the same switches and selects as the Analysis card in **Repository Settings**, without **Languages Detected**. The note "Each repository can change these in Repository Settings." is a reminder that these are only starting values.

### AI tool access

**Allow AI tools to query this app's data** is off by default. While it is off, the MCP server lists no tools and refuses every call. "Tools can only read. They can't change your analysis or your repo." Each scope decides what the tools may read:

- **metrics**: the metric_* and report_* tables: health, hotspots, flow reach, chokepoints, risks and dependencies. Always on.
- **raw**: the raw_* tables without file contents: modules, symbols, the call graph and commit history.
- **source**: file contents and the full-text index (read_file, search_code). A remote model sees this code, so turn it off to keep code out.
- **ai**: stored AI answers, summaries and diagrams, and outbound guard decisions. Results are labelled model-generated.

**Connect an external agent** has a tab each for Claude Code, Codex and Cursor. Each shows a command and a config snippet for the open repository. Each repository is its own MCP server. **Recent tool calls** lists the last 50 calls from tool-calls.jsonl: **Time**, **Caller**, **Tool**, **Rows**, **Duration** and **Status**. Arguments are logged, never file contents.

**Available tools** shows each tool's **Scope**, **Arguments** and **Max rows**. Agents can't see **scope off** tools.

### Databases

The header shows the totals, for example "6 databases · 1.8 GB · embedding models 2.2 GB". **Refresh** reloads the list.

- Columns: **Repository** (name and path), **Size**, **Snapshots**, **Last analysed** and **State**. Largest first; click a header to sort.
- Badges: **Open**, **Analysing**, **Not in recent list** (an orphan, shown with its old path) and **Folder missing** (the repository folder is gone).
- **State**: **Current**, **Migrates on open** (an older schema), **Rebuilds on next run** (hover to see why) or **Unreadable**.

## What to do next

- Pick a provider tab and set it up. **Local · Embedded**: **Download** a model, then **Use Embedded**. **Local · Ollama**: enter the **Endpoint**, click **Test**, then **Use Ollama**. **OpenRouter** and **Direct API**: enter an API key and a model, then click **Use This Provider**. **Local CLI**: pick a CLI under **Detected CLIs**, then **Use This Provider**.
- To keep every AI request on this machine, turn on **Local LLM only** at the top of the **LLM Provider** card. Turn it off to pick **OpenRouter**, **Direct API** or **Local CLI** again.
- Add words or paths that must never be sent under **Deny-list terms** and **Deny-list paths**.
- Turn on **Local-LLM check** for a second check by the local model.
- Turn on **Keep full sent text** to store the exact text of each remote request.
- Click a row under **What was sent** to see its **Payload SHA-256**, findings and **Sent text**. Click **Show older requests** to load more.
- Under **Defaults for new repositories**, choose the values a newly opened repository starts with, for example turn **Online dependency lookups** or **Scan for secrets** off so a new repository's first analysis already runs without them.
- To change the open repository's own Analysis options, use **Repository Settings** instead.
- For **Semantic search**, **Download** the **Embedding model**. The model is shared by all repositories.
- If **Local · Embedded** or **Semantic search** shows "Local AI runtime not installed", click **Install local AI runtime** first, then download the model. The built-in model and on-device embeddings run on node-llama-cpp, the local AI runtime, which an app installed with npx doesn't include. It is downloaded once with your npm; the size for your platform is shown (largest on Windows and Linux x64), and you can **Cancel**. If it fails, the message says why (npm not found, no network, or the install failed) and what to do next. Ollama doesn't need it, and neither do the cloud providers (OpenRouter, Direct API) or Local CLI. A build from source already includes it.
- To let Claude Code, Codex or Cursor query this repository, open the **MCP** tab and follow **Set it up**: turn on **Allow AI tools to query this app's data**, pick the agent under **Connect an external agent**, then **Copy** the command into a terminal (or the config into the named file) and restart the agent. Click **Refresh** under **Recent tool calls** to see its calls.
- Under **Appearance**, pick "Light" or "Dark" for **Theme**.
- To free disk space, open the **Databases** tab and use a row's ⋮ menu. The dialog names the repository, its path and the space freed.
  - **Delete data** removes the database only. The repository stays in the recent list with its settings. Use it for a repository you will open again.
  - **Forget repository** also removes it from the recent list and deletes its settings. Use it for one you are done with. An orphan offers only **Delete**.
  - Both are disabled while the repository is being analysed ("Wait for the analysis to finish").
- Welcome's ✕ remove button now does **Forget repository**, with the same dialog, so it also clears the repository's settings.

## Common questions

### Does my code leave my machine?

It depends on the provider. **Local · Embedded** sends nothing over the network. **OpenRouter** and **Direct API** receive snippets that the outbound guard has checked. **Local CLI** sends prompts to that CLI's own provider. **Sent per request** and **Never sent** describe the active provider, and **What was sent** logs every remote request. The log stays empty until you use a remote provider. To be sure no request goes to an external LLM service, turn on **Local LLM only**. It doesn't cover online dependency lookups, model downloads or the MCP server.

### Why is Use This Provider disabled on the Local CLI tab?

The selected CLI was not found on this machine. Install it or add it to your PATH, then click **Detect Again**.

### Why didn't changing a default change my open repository?

**Defaults for new repositories** are copied once, the first time a repository is opened. After that, changing a default never changes an existing repository. Change the open repository's options in **Repository Settings**.

### What does Let the CLI read the repo directly do?

This switch is on the **Local CLI** tab. When it is on, the CLI reads files in the repository with its own read-only tools. The outbound guard does not check what it sends. Every such request is logged in **What was sent** as bypassed.

### Why can't I pick Semantic or Hybrid?

Those modes need the embedding model downloaded (and, in an npx install, the local AI runtime) and the repository embedded. Embedding happens at the next analysis after you turn on **Semantic search**. The reason is shown under **Default retrieval mode**.

### What happens when I delete a repository's data?

**Delete data** removes only the app's database for it. The repository folder itself is not touched. It stays in the recent list with its settings, and re-opening it analyses it from scratch. **Forget repository** also removes it from the recent list and deletes its ignored paths, risks, entry points, stages and other per-repo settings. If the repository is open, confirming closes it and returns to Welcome first.
