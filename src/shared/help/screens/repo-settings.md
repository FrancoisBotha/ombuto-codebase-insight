# Repository Settings

## What this screen shows

Repository Settings holds the options that belong to the open repository. These settings apply to this repository only: another repository keeps its own values. Open it from **Repository Settings** in the sidebar, under the repository name, by clicking the repository name in the title bar, or from the command palette.

The header shows the repository's name and full path. The cards, in order:

- **Analysis**: what the next analysis of this repository reads and computes.
- **Ignored Paths**: files and folders the analysis skips.
- **Risks**: whether single-owner files count as risks.
- **Entry points**: extra entry points for reachability.
- **Suppressions**: security rules to hide for this repository.
- **Appearance**: the **Title bar colour** for this repository.

App-wide options, such as the theme, the AI provider, the outbound guard, prompts and the embedding model, stay in **Settings**.

## How to read it

- **Analysis**: **Languages Detected** lists the open commit's languages and is read-only. Below it are the **Git history range**, **Online dependency lookups**, **Scan for secrets**, **Module summaries (LLM)**, **Auto re-analyse on branch switch**, **Semantic search** and **Default retrieval mode**. Most of them apply from the next analysis. **Module summaries (LLM)** shows how many modules would be summarised, with a rough time and cost estimate for the open commit.
- **Ignored Paths**: each chip is one pattern. Folders end with /, and a pattern without / matches file names anywhere. .gitignore is always respected.
- **Risks**: **Count single-owner files as risks** is automatic by default. The note under it says what automatic mode decided and why. Once you change it, the note reads "Overridden for this repo".
- **Entry points**: each row is a file or a path#symbol. A flagged row could not be found in the last analysis or has not been analysed yet. Detected entry points are always used.
- **Suppressions**: each row is a security rule id and the files it covers: a path glob, or **All files**. Findings it matches are kept but hidden by default; the Security screen counts them under its **Suppressed** filter with the reason "repo". An `insight-ignore: <rule-id>` comment on a line, or the line above, suppresses one finding instead (reason "inline").
- **Appearance**: pick a swatch to tint the title bar while this repository is open, or "none" for the default title bar. The colour is saved for this repository and comes back when you switch to it or restart the app. It also shows as a small dot beside the repository in the sidebar's repository menu and on the Welcome recent list.
- **Changes apply after re-analysis** appears when a change to Ignored Paths, Risks, Entry points or Suppressions needs a new analysis.

## What to do next

- Change the Analysis options for this repository only, for example turn **Module summaries (LLM)** on where the cost is worth it, or turn **Online dependency lookups** off for a private client repository.
- Type a glob under **Ignored Paths** and press Enter to skip generated or vendored files. Click × on a chip to remove it.
- Click **Reset to automatic** to undo a Risks override.
- Add a path or path#symbol under **Entry points**, then click **Add**.
- Enter a rule id, and optionally a path glob such as `test/` or `*.spec.js`, under **Suppressions**, then click **Add**. Click × on a row to remove it. Changing suppressions does not re-scan any file.
- Pick a **Title bar colour** under **Appearance** to tell this repository apart from your others.
- Click **Re-analyse now** (or ⌘R / Ctrl+R) to apply the changes.

## Common questions

### Why didn't my change apply to my other repo?

Everything on this screen applies to this repository only. Each repository keeps its own Analysis options, ignored paths, risks, entry points, suppressions and title bar colour. Open the other repository and change it in its own Repository Settings. To change what a repository starts with the first time you open it, use **Defaults for new repositories** in **Settings**.

### Where did my Analysis options come from?

A repository copies **Defaults for new repositories** from **Settings** the first time it is opened. After that, changing a default never changes this repository. Change its options here.

### Why don't my Analysis changes show yet?

The git history range, online lookups, secret scan, module summaries and semantic search apply from the next analysis. Click **Re-run** on the Analysis Pipeline screen, or press ⌘R / Ctrl+R, to use the new settings.

### Why can't I turn on semantic search?

Semantic search needs the embedding model, which is shared by all repositories and downloaded in **Settings**. When it is not downloaded, the **Semantic search** row links to it.

### Where is the theme?

The theme is app-wide, so it stays in **Settings** under **Appearance**. Only the title bar colour is per repository.
