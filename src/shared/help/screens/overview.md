# Overview

## What this screen shows

Overview is the summary of the open repository at its current commit. It shows a health score, the files that most need attention, the main risks and what changed since the last analysis.

The header shows the branch and short commit, when the analysis ran and how many files it covered. Marks in the header tell numbers apart: **Computed** for values worked out from the code and git history, and **AI-interpreted** for text written by an AI provider.

Open **Overview** from **Core Insights**, the first sidebar group, or press ⌘1 (Ctrl+1 on Windows/Linux).

## How to read it

- From top to bottom: the summary strip; **Health Score** with the **Hotspot Map · Churn × Complexity** beside it; **Top Hotspots** and **Key Risks** side by side; **Since Last Snapshot**; and **Recent Activity · Last 14 Days** across the full width.
- The summary strip starts with a bar of the languages in the repository and their share of the lines. Then it shows **Lines**, **Contributors**, **Age**, **Commits**, **Coverage** and **Cycles**. **Contributors**, **Age** and **Commits** show **History unavailable** when git history could not be read. **Coverage** is a ratio of test files to source files, not line coverage.
- **Health Score** is a number from 0 to 100. Higher is healthier. The badge next to it gives the rating. **Provisional** means the scoring weights are not final yet.
- Under the score, one bar per sub-score shows what makes up the health score. A sub-score with no data reads **Not analysed** and is left out of the score. Under the **Quality** bar, a line lists its parts: duplication, dead code, **Anti-patterns**, TODOs and tests. Smells are not a part: they are listed on Code Quality's Type Safety tab but not scored.
- Small "▼" or "▲" labels next to the score and sub-scores compare with the previous analysis. Green means better and red means worse. When the scoring formula changed between the two analyses, **Scoring method changed** marks the trend and the scores read **Not comparable**: the jump is not a code change.
- **Hotspot Map · Churn × Complexity** is a treemap that fills the rest of the row next to the health score. Bigger tiles are bigger files. Colour runs from low to high hotspot score. The tiles are laid out again when you resize the window.
- **Top Hotspots** lists the files ranked highest by churn and complexity, with the reason each is listed.
- **Key Risks** lists the risks found at this commit, each with a **CRITICAL**, **WARNING** or **INFO** badge. The counts per level are in the panel header.
- Security risks in **Key Risks** are the top security findings in the code that have high confidence and are not suppressed. Each names the rule, its CWE and the file and line. They rank with the other risks by severity, after committed secrets of the same severity.
- **Since Last Snapshot** lists **New risks** and **Resolved** risks compared with the previous analysis. Resolved risks are struck through.
- **Recent Activity · Last 14 Days** holds an AI summary of the recent commits. It shows the provider, model and commit it was written for.

## What to do next

- Click a file in **Top Hotspots**, a tile in the **Hotspot Map · Churn × Complexity**, or **Open Hotspots →** on either card, to open **Hotspots**. A tile opens it with that file selected.
- Click a risk in **Key Risks** or **New risks** to open the screen where it lives, such as **Files**, **Hotspots**, **Code Quality**, **Architecture** or **Dependencies**. A security risk opens **Files** with the finding's lines highlighted.
- Click the **Dependencies** sub-score bar to open the **Dependencies** screen, or the **Secrets** bar to open its Secrets tab. Bars with an arrow open a screen.
- Click **Generate** in **Recent Activity · Last 14 Days** to ask your AI provider for a summary. Use **Regenerate** to replace it. File chips in the summary open **Files**.
- Click **Share** to open **Share Report**.

## Common questions

### Why does the screen say "This branch hasn't been analysed"?

Your repository is on a commit that has no finished analysis yet, for example after a pull or a branch switch. Click **Analyse Branch** to analyse it. Only new files and commits are read. To do this automatically, turn on **Auto re-analyse on branch switch** in **Settings**.

### Why does a sub-score say Not analysed?

The analysis had no data for that signal. For example, the **Secrets** sub-score reads **Not analysed** when the secret scan was off. A sub-score that was not analysed is left out of the health score, so it never counts as perfect.

### Why is Since Last Snapshot empty?

Trends start from the first analysed snapshot. After new commits, re-analyse with Ctrl+R (⌘R on macOS) to see what moved. Earlier history is not back-filled.

### Why do I see "signals ready" while the screen loads?

The analysis is still running. The screen fills in as each stage finishes and shows how many are done out of the total.

### Does the Recent Activity summary send my code anywhere?

It sends a request only when you click **Generate** or **Regenerate**. It uses the AI provider you set in **Settings**. A summary written before loads from the cache without a new request.
