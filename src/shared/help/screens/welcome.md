# Welcome

## What this screen shows

This is where you open a repository. Codebase Insight works on any local folder that contains a `.git` directory. It reads the repository and does not change it.

The left side has the ways to open a repository. The right side lists your **Recent Repositories**, so you can return to one you analysed before.

After you open a repository, the top of the sidebar, under the repository name, shows **Repository Settings**, then **Analysis Pipeline**. Below them, the sidebar groups appear in this order:

- **Core Insights**: Overview, Size & Inventory, Hotspots, Code Map
- **Codebase**: Commit History, Files
- **Analyse**: Architecture, Complexity, Code Quality, Dependencies
- **Understand**: Ask the Codebase, Diagrams
- **Security**: Security, External Service Calls

**Share Report** is not in the sidebar. Open it with **Share** on Overview, or from the command palette.

The first nine screens have number shortcuts. See **Settings** → **Keyboard** for the mapping.

## How to read it

- **Open Folder…** opens your system's folder picker. The shortcut is Ctrl+O (⌘O on macOS).
- **Drop a repository folder here** is a drop zone. Drag a repository folder onto it, or click it to open the folder picker.
- **Git is not available.** appears in red when the app cannot find git on this machine. Opening a repository is turned off until git is available.
- A red message under the drop zone explains why a folder could not be opened. For example, a repository with no commits yet cannot be analysed.
- **Analysis runs locally.** is a reminder that the analysis runs on this machine.
- Each row in **Recent Repositories** shows:
  - A round chip with the repository's latest health score, coloured by its rating. There is no chip until the repository has a finished analysis.
  - The repository name and its folder path.
  - When it was last analysed, for example "Analysed 3d ago", or "Not analysed yet".
  - What changed at the last analysis, for example "1 new critical". This is red when new critical risks appeared, yellow for new warnings and green otherwise. There is no change line after the first analysis.
  - When you last opened it, for example "Opened 2h ago".
- The close (X) button at the end of a row is **Forget repository**.

## What to do next

- Click **Open Folder…**, or drop a folder on the drop zone, to open a new repository.
- Click a row in **Recent Repositories** to reopen it.
- From a terminal, `npx ombuto-codebase-insight <path>` opens the repository at that path (or `npm start -- <path>` when you run the app from source). If the app is already open, the path opens in the running window.
- If the repository already has a finished analysis for its current commit, the app goes straight to **Overview**. Otherwise it starts an analysis and shows **Analysis Pipeline**.
- Use **Forget repository** to drop a repository you no longer need from the list.

## Common questions

### Does Codebase Insight change my repository?

No. It only reads the repository through git. Its results are stored in the app's own data folder, not in your repository.

### What happens when I remove a repository from recents?

The repository leaves the list and the app deletes the analysis data it stored for it. Your repository folder is not touched. If you open it again, it is analysed from scratch.

### Why is there no score chip next to a recent repository?

The chip shows the health score from the last finished analysis. A repository that has not finished an analysis yet has no score, so no chip is shown.

### Why can't I open a folder?

Check the red message on the screen. If it says **Git is not available.**, install git or make sure it is on your path, then restart the app. If the folder has no commits yet, make a commit first and open it again.

### Why does opening a repository I analysed before start a new analysis?

The app reuses an analysis only when it matches the repository's current commit. If you pulled, switched branch or changed the path exclusions since then, it analyses the new state.
