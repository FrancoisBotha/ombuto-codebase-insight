# Indexing

## What this screen shows

This screen shows the analysis of the open repository while it runs. The header reads "Analysing" and the repository name. Under it you see the folder path, the branch and short commit, and how long the run has been going.

The analysis is a fixed set of stages. Each stage reads one kind of data, such as files, git history or dependencies. When the run finishes, the app opens **Overview** for you.

## How to read it

- **Overall** is the progress of the whole run as a percentage. Each stage counts the same. The bar turns red if the run fails.
- The stage list has one row per stage: **Extract files**, **Extract history**, **Extract blame**, **Transform structure & history**, **Dependencies & secrets**, **Load reporting**, **AI enrichment** and **Embed code**. Each row has a short description of what the stage reads.
- The icon on the left shows the stage's state: an empty circle while it waits, a spinner while it runs, a green tick when done, a skip icon when skipped and a red alert when it failed.
- The number on the right is the stage's progress, such as files or commits done out of the total. A finished stage shows how many rows it wrote. A failed stage shows **Failed** and its error in red under the description.
- **AI enrichment** and **Embed code** carry an optional badge. They only run when you turn them on in **Settings**. **AI enrichment** reads **Off in Settings** while the **Module summaries (LLM)** setting is off. When an optional stage is skipped, the reason is shown on its row.
- The dark box under the stages is the event log. It shows the newest events with a timestamp.
- Sometimes a note at the top explains why the run starts from an empty database, for example because the path exclusions changed.
- **Start exploring now** lists screens that unlock as stages finish. A lock icon means the screen is still waiting. The state on the right reads **Partial** while the run continues, then **Ready**. It reads **Skipped** or **Failed** if the stage that feeds it did not finish.

## What to do next

- Wait for the run to finish. The app opens **Overview** when it ends.
- Click **Explore Partial Results** to open **Size & Inventory** as soon as **Extract files** is done.
- Click an unlocked item in **Start exploring now** to open that screen early.
- If the history card appears, click **Continue Without History** to go to **Complexity**, which works without git history.

## Common questions

### Can I use the app before the analysis finishes?

Yes. Once **Extract files** is done, **Explore Partial Results** and the unlocked items in **Start exploring now** open their screens. Those screens fill in as later stages finish.

### Why does a yellow card say my repository is a shallow clone?

A shallow clone has only part of its git history, so the app cannot read commits, churn or ownership. Hotspots, churn and the history panels show **History unavailable**, and Hotspots ranks files by complexity only. Click **Continue Without History** to carry on with the rest of the results.

### Why is Fetch Full History greyed out?

Codebase Insight never modifies your repository, so it does not fetch history for you. Fetch the full history yourself with git, then re-analyse with Ctrl+R (⌘R on macOS).

### Why was AI enrichment or Embed code skipped?

Both stages are optional. **AI enrichment** writes module summaries only when **Module summaries (LLM)** is on in **Settings**. **Embed code** is skipped while semantic search is off in **Settings** → **Analysis**, or while its embedding model is not downloaded. The skip reason is shown on the stage's row.

### What should I do if a stage fails?

Read the red error on the failed stage's row and in the event log. Screens that depend on that stage show **Failed** in **Start exploring now**. Fix the cause if you can, then re-analyse with Ctrl+R (⌘R on macOS).
