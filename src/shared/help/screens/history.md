# Commit History

## What this screen shows

Commit History shows how the open repository has been worked on. It reads the commits reachable from HEAD in the analysed history. Branch and tag refs are not analysed, so the screen covers HEAD only.

From top to bottom you see a strip of team statistics, a 26-week activity heatmap, insight cards and a git graph of the commits. Select a commit to see its details in the inspector on the right.

Open **Commit History** from **Codebase**, the second sidebar group, or press ⌘5 (Ctrl+5 on Windows/Linux).

## How to read it

- *Stat strip.* The commit count for the recent window (for example **Commits · 90d**) with the change against the window before it, then **Active Authors**, **Merged PRs · est.**, **Reverts**, **Avg Size** and **Off-Hours**. Merged PRs is an estimate, because git does not record pull requests.
- **Activity · 26 Weeks.** One square per day, one column per week. Darker means fewer commits and brighter means more, from **less** to **more**. Hover a square for the date and commit count.
- *Insight cards.* The reverts card counts reverts in the window and names the file they touch most. **Reviews concentrate** shows how much of the estimated merging is done by a few people. **Long-lived branch** is greyed out, because branch refs are not analysed.
- **Git Graph.** One row per commit, newest first, with its subject, author, age, lines added and deleted, and short hash. The **HEAD** dot marks HEAD. A hollow **merge** dot marks a merge commit. A **REVERT** badge marks a revert. The header shows how many commits are loaded out of the total.
- *Inspector.* The selected commit's hash, message, author, date and line counts. Below that you see automatic notes such as large changes, reverts or hotspots touched without tests. Then comes **Files Changed**, with a bar showing each file's additions and deletions. A red dot marks a file that is a hotspot at HEAD.
- **What changed.** An AI explanation of the commit, labelled AI, with the provider, model, commit and date. If a stored explanation exists it loads without a new request. If not, the block offers **Generate**.

## What to do next

- Click a commit row to inspect it.
- Use **HEAD History** to see every commit reachable from HEAD, or **First-Parent** to follow only HEAD's first-parent chain.
- Use the period select to list commits from a later date, for example **Last 3 months**.
- Click **Load more commits**, or scroll to the bottom of the list, to load the next page.
- Click a file under **Files Changed** to open it in Files. Deleted files can't be opened, because they are not in HEAD.
- Click **Generate** in the **What changed** block to have the active AI provider explain the commit. Click **Regenerate** to replace an existing explanation.

## Common questions

### Why does the screen say "History unavailable"?

The app could not read the repository's git history. This happens with a shallow clone, when git fails, or when history has not been analysed for this commit yet. The panel shows the reason. The other screens that don't need history still work.

### Why are All Branches and the author filter disabled?

The analysis only stores the history reachable from HEAD and no branch refs. **All Branches** and the **All authors** filter are not available yet.

### How is Merged PRs worked out?

It counts merge commits plus commits whose subject names a pull request, such as "(#123)". Squash or rebase merges without a PR number in the subject are missed, so treat it as an estimate.

### Why are some periods greyed out?

They start before the analysed history window, so there are no commits to show. You can widen the window in Settings → Analysis and re-analyse.

### What counts as off-hours?

Commits authored after 22:00, before 06:00, or at weekends.
