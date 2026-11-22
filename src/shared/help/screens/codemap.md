# Code Map

## What this screen shows

Code Map is an agent-built map of the open repository: its main modules, how they connect, and the 3 to 5 most important flows through them. A local CLI (Claude Code or Gemini CLI) reads the code with read-only tools and writes the map. Insight then checks the map against its own analysis of the analysed commit before it shows it.

Before every run a dialog shows three warnings:

- **Reads the codebase**: the CLI reads files directly, the outbound guard does not check what it sends, and the run is logged in "What was sent" as bypassed.
- **Uses a lot of context**: a full map can read hundreds of files and use a large share of your CLI plan.
- **Takes a long time**: typically 5 to 30 minutes.

The screen has four tabs:

- **Map**: the model's own interactive viewer, fed with the validated map and Insight's computed facts. It runs in a locked-down sandbox with no network and no access to the app.
- **Flows**: each flow told step by step, as rendered by Insight.
- **Modules**: the overview, a "start here" reading list and a table of the main modules.
- **Report**: the run, and everything validation dropped, flagged or could not find.

Open **Code Map** from **Core Insights**, the first sidebar group, or press ⌘4 (Ctrl+4 on Windows/Linux).

## How to read it

- Header: The repository name, when the map was generated, the commit (short SHA) and the CLI · model. A "dirty" chip means the map was generated from a modified working tree.
- Map: Click a module to highlight its callers, dependencies, tests and flows; pick a flow to highlight its path. What the viewer can do depends on the HTML the model wrote. A link in it can only open a file of the analysed commit in Files. If the HTML is missing, over 2 MB or fails to load, the tab says so: the other tabs show the same map.
- **AI** and **computed** tags: Text tagged AI is written by the model and shown as plain text. Values tagged computed come from Insight's static analysis, not from the model.
- Flows: The entry point is the computed entry point the flow starts at, with its kind. Click its label to open the handler; an HTTP route also has **Request flow ›** for its request flow diagram. A flow whose entry point is not one of the computed entry points is flagged **unanchored**: it is shown, but could not be checked.
- Step moves: Each step shows how Insight's call graph supports the move into it. **strong** means a path of resolved calls; **weak** means only through name-only (unresolved) calls; **unverified** means it was not found in the static graph. Unverified does not mean wrong: dependency injection, events and dynamic calls are invisible to the static graph.
- Modules: Type, role, summary, entrypoints, tests and evidence are the model's (AI). Evidence the analysed commit does not contain is marked unverified. **Flow reach** (entry points whose call graph reaches the module), **Chokepoints** and **Tested share** are computed.
- Report: Dropped modules, edges and steps with the reason, unverified evidence, unanchored flows, step moves that are not strong, calls and imports edges that are weak or not in the graph, and remaining unknowns (edges with no verified evidence). For a failed run, the raw output.
- Coverage: The Report lists the production entry points among the 10 with the highest reach that no flow starts from: what the map leaves out.
- Stale banner: After a new analysis, a yellow banner lists the modules changed, new or removed since the map.
- Progress: While a run is going, the screen shows the elapsed time. For Claude Code it also shows the files read and the last few tool actions.

## What to do next

- Pick the CLI in the picker, then click **Generate code map**. Read the warnings and confirm.
- Click **Cancel** on the progress strip to stop a run. You can keep using other screens while it runs.
- Click **Update map** on the stale banner to refresh the map from the changed modules only. The agent revisits only the flows whose entry points reach a changed file.
- Click **Regenerate map** to build the whole map again.
- Click a path in Flows, Modules or Report to open it in Files.
- With no supported CLI installed, click **Open Settings → Local CLI** to set one up.

## Common questions

### Why do I see the warnings every time?

A code map run is different from other AI requests. The CLI reads files itself, so the outbound guard can't check what it sends, deny-list paths and secret redaction do not apply, and a run can use a large share of your CLI plan. The dialog shows the repository size, the working tree state, the CLI and the timeout every time, so you decide each run.

### Is the model's HTML safe to show?

It runs in a sandboxed frame that allows scripts only: it has no network (Insight's content security policy and a block in the app on every request from the frame), can't open windows or reach the app, and can only ask Insight to open a file of the analysed commit. Everything outside the frame shows the model's text as plain text.

### What does an unverified step move or unanchored flow mean?

Unverified means the static call graph has no path between the two modules. The move may still be real: dependency injection, events and dynamic calls are invisible to it. Unanchored means the flow does not start at one of Insight's computed entry points, so it could not be checked at all.

### Why are some modules or edges missing?

Validation drops modules whose path is not in the analysed commit or is excluded, and edges or steps that name a dropped module. The Report tab lists each one with the reason. Re-analyse before generating when the working tree has changed.

### How long does a run take?

Typically 5 to 30 minutes, depending on the repository size and the model. The run stops at the timeout set in Settings → Local CLI.
