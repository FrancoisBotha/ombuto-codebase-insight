# Overview

## What this screen shows

Overview summarises the open repository at its current commit: a health score, the files that most need attention, the main risks and what changed since the last analysis.

The header shows the branch, short commit, analysis time and file count. **Computed** marks values worked out from the code and git history; **AI-interpreted** marks text written by an AI provider.

Open **Overview** from **Core Insights**, the first sidebar group, or press ⌘1 (Ctrl+1 on Windows/Linux).

## How to read it

- Top to bottom: the summary strip; **Health Score** beside the **Hotspot Map · Churn × Complexity**; **Top Hotspots** and **Key Risks**; **Since Last Snapshot**; **Recent Activity · Last 14 Days**.
- The summary strip has a bar of the languages' share of the lines, then **Lines**, **Contributors**, **Age**, **Commits**, **Coverage** and **Cycles**. **Contributors**, **Age** and **Commits** show **History unavailable** without git history. **Coverage** is test files to source files, not line coverage.
- **Health Score** runs from 0 to 100, higher is healthier; the badge gives the rating. **Provisional** means the weights are not final.
- Under the score, one bar per sub-score. A sub-score with no data reads **Not analysed** and is left out. Under the **Quality** bar, a line lists its parts: duplication, dead code, **Anti-patterns**, TODOs and tests; smells are listed on Code Quality but not scored.
- "▼" or "▲" next to the score and sub-scores compare with the previous analysis: green is better, red worse. When the scoring formula changed in between, **Scoring method changed** marks the trend and the scores read **Not comparable**: the jump is not a code change.
- **Hotspot Map · Churn × Complexity** is a treemap beside the health score: bigger tiles are bigger files, coloured from low to high hotspot score.
- **Top Hotspots** lists the files highest by churn and complexity, each with its reason.
- **Key Risks** lists this commit's risks with a **CRITICAL**, **WARNING** or **INFO** badge; the header counts each level.
- Security risks in **Key Risks** are the top high-confidence, unsuppressed security findings (rule, CWE, file and line), ranked after committed secrets of the same severity.
- **Since Last Snapshot** lists **New risks** and **Resolved** risks (struck through) since the previous analysis.
- **Recent Activity · Last 14 Days** holds an AI summary of recent commits, with the provider, model and commit it was written for.

## What to do next

- Click a file in **Top Hotspots**, a tile in the **Hotspot Map · Churn × Complexity**, or **Open Hotspots →** on either card, to open **Hotspots**. A tile opens it with that file selected.
- Click a risk in **Key Risks** or **New risks** to open the screen where it lives, such as **Files**, **Hotspots**, **Code Quality**, **Architecture** or **Dependencies**. A security risk opens **Files** with the finding's lines highlighted.
- Click the **Dependencies** sub-score bar to open the **Dependencies** screen, or the **Secrets** bar to open its Secrets tab. Bars with an arrow open a screen.
- Click **Generate** in **Recent Activity · Last 14 Days** to ask your AI provider for a summary. Use **Regenerate** to replace it. File chips in the summary open **Files**.
- Click **How scores are computed**, or the ⓘ on a sub-score bar, to open **Assumptions & scoring**: each sub-score's weight, limit and formula.
- Click **Share** to open **Share Report**.

## Common questions

### Why does the screen say "This branch hasn't been analysed"?

Your repository is on a commit that has no finished analysis yet, for example after a pull or a branch switch. Click **Analyse Branch** to analyse it. Only new files and commits are read. To do this automatically, turn on **Auto re-analyse on branch switch** in **Settings**.

### Why does a sub-score say Not analysed?

The analysis had no data for that signal. For example, the **Secrets** sub-score reads **Not analysed** when the secret scan was off. A sub-score that was not analysed is left out of the health score, so it never counts as perfect.

### How are Key Risks chosen and ordered?

Risks are ranked by severity, then by each risk's position inside its own category, then by category: secret, security, dependency, quality, complexity, structure, ownership. Scores are compared only inside one category. The list shows at most three risks of one category, and at most 10 in all. More of one category are listed only when there are too few others to fill the list.

Single-owner risks are raised only for source files. Docs, config, data files and tests never get one. A single-owner file is critical only when one author owns at least 90% of its lines, it has at least 1000 lines and it is in the top 50 hotspots; otherwise it is high. An untested hotspot at rank 1 to 3 is critical, and at rank 4 to 10 high.

**Assumptions & scoring** lists the same rules under **Key Risks**.

### Why is Since Last Snapshot empty?

Trends start from the first analysed snapshot. After new commits, re-analyse with Ctrl+R (⌘R on macOS) to see what moved. Earlier history is not back-filled.

### Why do I see "signals ready" while the screen loads?

The analysis is still running. The screen fills in as each stage finishes and shows how many are done out of the total.

### Does the Recent Activity summary send my code anywhere?

It sends a request only when you click **Generate** or **Regenerate**. It uses the AI provider you set in **Settings**. A summary written before loads from the cache without a new request.
