# Analysis Pipeline

## What this screen shows

This screen shows how the analysis of the open repository ran. Open it at any time from **Analysis Pipeline** at the top of the sidebar, directly below **Repository Settings** under the repository name, or from the command palette. While a run is in flight, the sidebar item shows a small spinner.

Under the title you see the folder path, the branch and short commit, then either how long the current run has been going or when the last run finished and how long it took.

The analysis is a fixed set of stages. Each stage reads one kind of data, such as files, git history or dependencies. With no run in flight, the screen shows the open commit's last run. When a repository's first analysis finishes, the app opens **Overview** for you. A re-run leaves you where you are.

## How to read it

- **Overall** is the progress of the whole run as a percentage. Each stage counts the same. The bar turns red if the run fails.
- The stage list has one row per stage: **Extract files**, **Extract history**, **Extract blame**, **Transform structure & history**, **Dependencies & secrets**, **Load reporting**, **AI enrichment** and **Embed code**. Each row has a short description of what the stage reads.
- The icon on the left shows the stage's state: an empty circle while it waits, a spinner while it runs, a green tick when done, a skip icon when skipped and a red alert when it failed.
- The number on the right is the stage's progress, such as files or commits done out of the total. A finished stage shows how many rows it wrote and its duration. A failed stage shows **Failed** and its error in red under the description.
- Stages that can run on their own have an on/off switch for this repo: **Extract history**, **Extract blame**, **Dependencies**, **Secret scan** (two switches on **Dependencies & secrets**), **AI enrichment** and **Embed code**. Every switch starts on. A switched-off stage is skipped and its row reads **Off for this repo**.
- **Extract files**, **Transform structure & history** and **Load reporting** always run, so they show a lock icon instead of a switch. Hover over the lock to see why. While **Extract history** is off, **Extract blame** is off too and locked with **Needs Extract history**.
- A stage whose feature is off for this repository (module summaries, semantic search or secret scan) shows **Off in Repository Settings** next to a disabled switch. Clicking it opens **Repository Settings** at that option. The Repository Settings option wins over the switch.
- A changed switch applies from the next run. Until then the header reads **Applies from the next run**.
- The dark box under the stages is the event log. It shows the newest events with a timestamp, and **No run in progress** at rest.
- Sometimes a note at the top explains why the run starts from an empty database, for example because the path exclusions changed.
- In a Rails repository, a note at the top reads "Rails app detected at <root> · N routes (M skipped as dynamic) · K constants unresolved" for each Rails app found. Routes built in loops, from variables or behind ENV conditions are skipped as dynamic. Unresolved constants are references Insight could not map to a file, such as gems, the standard library or non-default Zeitwerk setups. Repositories without Rails show no note.
- In a C or C++ repository, a note reads "N C/C++ files parsed partially (macros)" when macros left parts of some files unparsed. Those files keep the definitions that parsed cleanly; Architecture help explains why. Repositories where every file parsed cleanly show no note.
- **Start exploring now** shows while a run is in flight. It lists screens that unlock as stages finish. A lock icon means the screen is still waiting. The state on the right reads **Partial** while the run continues, then **Ready**. It reads **Skipped** or **Failed** if the stage that feeds it did not finish.

## What to do next

- Click **Re-run** (Ctrl+R, ⌘R on macOS) to re-analyse the repository incrementally.
- Switch off slow stages you don't need on every run, such as **Embed code** or **AI enrichment**, then click **Re-run**.
- During a first analysis, click **Explore Partial Results** to open **Size & Inventory** as soon as **Extract files** is done, or click an unlocked item in **Start exploring now**.
- If the history card appears, click **Continue Without History** to go to **Complexity**, which works without git history.

## Common questions

### Does turning a switch off delete results?

No. Turning a switch off never removes data. It only decides whether the stage runs, and it applies from the next run. The stage's last results stay in use until you turn it back on and re-run. History, blame and code embeddings are kept per file, so unchanged files keep their results. Dependencies, secret findings and module summaries are carried forward: a run at a new commit copies them unchanged from the newest commit that ran the stage. If a stage has never run for this repo, there is nothing to keep.

### Why does a screen show a note such as "Dependencies from 3f2a91c"?

That muted origin note means the results are older than the open commit, because their stage was off for this repo. Examples are "Dependencies from 3f2a91c · 2 days ago", "History up to 3f2a91c" and "Index covers 94% of files". Hover over the note for details. The note never hides or dims the data. Turn the stage back on here and click **Re-run** to bring the results up to date.

### Why was a stage skipped?

A stage switched off here reads **Off for this repo**. **AI enrichment** also skips while **Module summaries (LLM)** is off in **Repository Settings**. **Embed code** skips while semantic search is off in **Repository Settings** → **Analysis**, or while the embedding model is not downloaded in **Settings**. The skip reason is shown on the stage's row.

### Why does a yellow card say my repository is a shallow clone?

A shallow clone has only part of its git history, so the app cannot read commits, churn or ownership. Hotspots, churn and the history panels show **History unavailable**, and Hotspots ranks files by complexity only. Codebase Insight never modifies your repository, so **Fetch Full History** is greyed out: fetch the full history yourself with git, then re-run. Click **Continue Without History** to carry on with the rest of the results.

### What should I do if a stage fails?

Read the red error on the failed stage's row and in the event log. Screens that depend on that stage show **Failed** in **Start exploring now**. Fix the cause if you can, then click **Re-run**.
