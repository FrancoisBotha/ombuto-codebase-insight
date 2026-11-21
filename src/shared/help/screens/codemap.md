# Code Map

## What this screen shows

Code Map is an agent-built map of the open repository: its main modules, how they connect, and the most important flows through them. A local CLI (Claude Code or Gemini CLI) reads the code with read-only tools and writes the map. Insight then checks the map against its own analysis before it shows it.

The screen has four tabs: **Map**, **Flows**, **Modules** and **Report**.

## How to read it

- Header: The repository name, when the map was generated, the commit (short SHA) and the CLI · model. A "dirty" chip means the map was generated from a modified working tree.
- Progress: While a run is going, the screen shows the elapsed time. For Claude Code it also shows the files read and the last few tool actions. Gemini CLI shows elapsed time only.
- Stale banner: After a new analysis, a yellow banner lists the modules changed, new or removed since the map.
- Failed run: A red strip shows the error. **See the Report tab** opens the details and, when there is one, the raw output.
- Title bar: While a run is going, the provider indicator shows a yellow "Guard bypassed · Code Map" chip.

## What to do next

- Pick the CLI in the picker, then click **Generate code map**. Read the warnings and confirm.
- Click **Cancel** on the progress strip to stop a run. You can keep using other screens while it runs.
- Click **Update map** on the stale banner to refresh the map from the changed modules only.
- Click **Regenerate map** to build the whole map again.
- With no supported CLI installed, click **Open Settings → Local CLI** to set one up.

## Common questions

### Why do I see the warnings every time?

A code map run is different from other AI requests. The CLI reads files itself, so the outbound guard can't check what it sends, and a run can use a large share of your CLI plan. The dialog shows the repository size, the working tree state, the CLI and the timeout every time, so you decide each run.

### Why can't I use Codex or another provider?

Only Claude Code and Gemini CLI can read the repository with read-only tools here. Codex can't read files in this mode, and the embedded, Ollama, OpenRouter and direct API providers can't read the repository at all.

### Why does the dialog warn about the working tree?

The CLI reads the files on disk, but validation uses the analysed commit. If HEAD has moved or there are uncommitted changes, some of what the CLI finds may be dropped. Re-analyse first for the best result.

### How long does a run take?

Typically 5 to 30 minutes, depending on the repository size and the model. The run stops at the timeout set in Settings → Local CLI.
