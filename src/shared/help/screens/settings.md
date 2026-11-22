# Settings

## What this screen shows

Settings holds the app-wide options. They apply to every repository you open. The **General** tab has these sections:

- **LLM Provider**: which AI model the app uses for summaries, Q&A, tours and explanations. Deterministic analysis never uses an LLM.
- **Outbound Guard**: checks every request to a remote provider before it leaves your machine.
- **What was sent**: a log of every request sent to a remote AI provider.
- **Analysis**: what the next analysis reads and computes.
- **Appearance**: the theme, for the whole app. The title bar colour is set per repository, in **Repository Settings**.
- **Keyboard**: the main shortcuts.

Settings for a single repository, such as **Ignored Paths**, are not here. They are in **Repository Settings**, which opens when you click the repository name in the title bar.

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
- Analysis rows: **Languages Detected** lists the open commit's languages. The rows below it are switches and selects. Most of them apply from the next analysis. **Auto re-analyse on branch switch** starts an analysis when the app regains focus on a commit with no snapshot.
- **Module summaries (LLM)** shows how many modules would be summarised, and a rough time and cost estimate for the open commit.

### Keyboard shortcuts

The **Keyboard** section lists "Go to section ⌘1 – ⌘9". These shortcuts follow the sidebar order (use Ctrl instead of ⌘ on Windows/Linux):

- Core Insights: ⌘1 Overview, ⌘2 Size & Inventory, ⌘3 Hotspots, ⌘4 Code Map.
- Analyse: ⌘5 Architecture, ⌘6 Complexity, ⌘7 Code Quality, ⌘8 Dependencies.
- History: ⌘9 Commit History.

Ask the Codebase keeps ⌘J. Diagrams and Files are in **Understand** and have no number shortcut. Share Report and Analysis Pipeline also have no number shortcut.

## What to do next

- Pick a provider tab and set it up. **Local · Embedded**: **Download** a model, then **Use Embedded**. **Local · Ollama**: enter the **Endpoint**, click **Test**, then **Use Ollama**. **OpenRouter** and **Direct API**: enter an API key and a model, then click **Use This Provider**. **Local CLI**: pick a CLI under **Detected CLIs**, then **Use This Provider**.
- Add words or paths that must never be sent under **Deny-list terms** and **Deny-list paths**.
- Turn on **Local-LLM check** for a second check by the local model.
- Turn on **Keep full sent text** to store the exact text of each remote request.
- Click a row under **What was sent** to see its **Payload SHA-256**, findings and **Sent text**. Click **Show older requests** to load more.
- Set the **Git history range**, then re-analyse with ⌘R / Ctrl+R.
- Switch **Online dependency lookups**, **Scan for secrets**, **Module summaries (LLM)**, **Auto re-analyse on branch switch** or **Semantic search** on or off.
- For **Semantic search**, **Download** the **Embedding model**, then choose a **Default retrieval mode**: **Lexical**, **Semantic** or **Hybrid**.
- Under **Appearance**, pick "Light" or "Dark" for **Theme**. Pick a **Title Bar Color** to tell several windows apart.

## Common questions

### Does my code leave my machine?

It depends on the provider. **Local · Embedded** sends nothing over the network. **OpenRouter** and **Direct API** receive snippets that the outbound guard has checked. **Local CLI** sends prompts to that CLI's own provider. **Sent per request** and **Never sent** describe the active provider, and **What was sent** logs every remote request.

### Why is the What was sent log empty?

No remote requests have been made yet. Requests only appear when you use a remote provider such as **OpenRouter** or **Direct API**.

### Why is Use This Provider disabled on the Local CLI tab?

The selected CLI was not found on this machine. Install it or add it to your PATH, then click **Detect Again**.

### Why don't my Analysis changes show yet?

The git history range, online lookups, secret scan, module summaries and semantic search apply from the next analysis. Re-analyse the repository with ⌘R / Ctrl+R to use the new settings.

### What does Let the CLI read the repo directly do?

This switch is on the **Local CLI** tab. When it is on, the CLI reads files in the repository with its own read-only tools. The outbound guard does not check what it sends. Every such request is logged in **What was sent** as bypassed.

### Why can't I pick Semantic or Hybrid?

Those modes need the embedding model downloaded and the repository embedded. Embedding happens at the next analysis after you turn on **Semantic search**. The reason is shown under **Default retrieval mode**.
