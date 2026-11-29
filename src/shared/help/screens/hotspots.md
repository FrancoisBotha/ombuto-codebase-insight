# Hotspots

## What this screen shows

Hotspots shows where risk concentrates in the open repository. It combines how complex each file is with how often it changes, who owns it and how often it needs fixes. All of this comes from the last analysis of HEAD and its git history.

The screen has three parts: a treemap of the source files, a **Top Files** list of the ten highest-ranked files, and an inspector for the file you select.

Open **Hotspots** from **Core Insights**, the first sidebar group, or press ⌘3 (Ctrl+3 on Windows/Linux).

## How to read it

- **Treemap.** Each tile is a file. Its area is its lines of code. Its colour is the metric you picked, from the low end of the legend to the high end. Tiles are grouped into frames by folder. On large repositories only the largest files are drawn, and a note says how many are shown.
- *Metric tabs.* **Churn × Complexity** (the default), **Churn**, **Complexity**, **Code Age**, **Ownership** and **Bug Fixes** each recolour the treemap and re-rank the list.
- **Include test files.** By default the treemap and the ranking hold source files only, and **Churn × Complexity** leaves out files with a score of 0. Click **Include test files** to rank test files too. The stored ranking on the Overview and in the report stays source files only.
- **Period.** The period select (**All history**, **Last 2 years**, **Last 12 months**, **Last 6 months**, **Last 3 months**) counts churn and fix commits from that date only. Periods older than the analysed history window are disabled.
- **Top Files.** The ten highest-ranked files for the current metric, with their value.
- **Flow reach.** Once flow reach is analysed, Top Files has a **Flow reach** column: how many production entry points (HTTP routes, CLI commands, mains, jobs, handlers, public API, your own) reach the file through the call graph, out of all of them, with a small bar. Hover it for the breakdown by kind and the count including name-only (weak) calls. A branch icon marks a chokepoint: a file that most of an entry point's code must pass through. A test-tube icon marks a file no test maps to.
- *Rails apps.* In a detected Rails app, each route in `config/routes.rb` (and the files it pulls in with `draw`) is an HTTP route entry point. Its handler is the controller action, such as `GET /users/:id` → `UsersController#show`, or an action inherited from a superclass in the repo. Routes built in loops or from variables are skipped and counted on the Analysis Pipeline screen. Jobs and Sidekiq workers (`perform`) are jobs, mailer methods are events, Action Cable channel methods are messages and each `config/initializers` file is a main. Callbacks are weak edges: a `before_action :authenticate` links every action it applies to, including those inherited from `ApplicationController`, to the callback method. Model callbacks and validations such as `before_save :normalise` are weak edges from the model's `<lifecycle>` node. Like name-only calls, weak edges count in the hover breakdown, not the headline number.
- *Inspector header.* The file name, its rank, its path and a ranking reason. The reason is computed from the metrics, not written by AI.
- *Metric cells.* **Churn**, **Complexity**, **Lines**, **Code age**, **Authors**, **Top owner**, **Fix commits**, **Bus factor** and **Fix ratio**. Fix commits and Fix ratio are a heuristic based on commit subjects. Hover the cell to see the keywords.
- **Change Timeline · 26 Weeks.** One bar per week, showing how many commits touched the file.
- **Top Authors.** Who wrote the file's current lines, from git blame. A "—" means the file was not blamed, for example because it is binary, generated or empty.
- **Changes Together With.** Files that often change in the same commits as this one, with a coupling score. A **No import** tag means neither file imports the other, which points to hidden coupling.

## What to do next

- Click a tile or a **Top Files** row to inspect that file.
- Click the **Flow reach** column header to rank files by how many flows run through them, or the metric header to go back. Click **Chokepoints only** to list just the chokepoint files. Back and Forward keep the sort and the filter.
- Click **Open File** to read the code and its function metrics in Files.
- Click **Ask** to open Ask the Codebase with a question about this file.
- Click **Explain This Hotspot**, or press ⌘E / Ctrl+E, to get an AI explanation of why the file is risky. It sends the metrics and code snippets to the active AI provider. Click **Regenerate** to replace a stored explanation.
- Click **Open as diagram** under **Changes Together With** to see the file's co-change graph in Diagrams.
- Click a row under **Changes Together With** to open that file in Files.

## Common questions

### Why does the treemap use only Complexity?

The repository's git history is not available. It may be a shallow clone, or git could not read it. The screen then shows **History unavailable** with the reason. The history-based metric tabs are disabled and files are ranked by complexity only.

### Why are some periods greyed out?

Those periods start before the analysed history window, so the analysis has no commits there. You can widen the window in Settings → Analysis and re-analyse.

### Is the ranking reason written by AI?

No. The reason line under the file path is computed from the metrics. AI text only appears in the **Explain This Hotspot** block, which is labelled AI and shows the provider, model, commit and date.

### What does a high Churn × Complexity score mean?

The file is both complex and changed often. Bugs tend to concentrate in code like this, so it is a good place to start refactoring or adding tests.

### Is Flow reach exact?

No, it is a lower bound. Insight only sees calls it can resolve from the code. Dynamic dispatch, dependency injection, reflection and event buses can hide paths. Name-only calls are counted apart and never added to the headline number. A file reached through imports rather than calls is marked approximate. Shared utilities such as loggers are reached by almost everything, so use churn, the untested mark and **Chokepoints only** to tell "central" from "risky".

### Why does the screen say there are no analysed files?

The repository has not finished indexing. Open a repository and let indexing finish, then come back.
