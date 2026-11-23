# Files

## What this screen shows

Files lets you read any file in the open repository as it was at the analysed commit (HEAD). Next to the code, it shows the file's metrics, its change history, its imports and importers, the flows that reach it, and an AI summary of its module.

The screen has three parts: the **Explorer** tree on the left, the read-only code pane in the middle and a tabbed side panel on the right.

Open **Files** from **Codebase**, the second sidebar group, or press ⌘6 (Ctrl+6 on Windows/Linux).

## How to read it

- **Explorer.** The folder tree of the analysed files, with the file count at the bottom. Binary and generated files are shown in a muted colour.
- **Header.** The file's folder and name, then its lines, language and size. A **CYCLE** badge means the file's module is part of an import cycle.
- *Code pane gutters.* **Complexity per line** colours each line by the complexity of the function it is in, warmer for more complex. The warning and critical levels follow the thresholds chosen on the Complexity screen. **Blame age** colours each line by when it was last changed, from new to old. If a file has secret findings, a **Secret** marker appears on each finding line. If it has security findings, a shield-shaped **Security** marker appears in its own column next to the secret markers, on the first line of each finding. Its colour shows the worst severity on that line: red for critical, orange for high, yellow for medium and blue for low. Suppressed findings get no marker.
- *Markdown files.* A **Formatted** / **Raw** switch sits in the code pane's legend bar. Markdown files open in **Formatted**, which shows the document with headings, lists, tables, code blocks and links. **Raw** shows the source with line numbers. Complexity heat, blame age, secret and security markers and go to line (⌘G) work only in **Raw**, so **Formatted** hides their legends. Your last choice carries to the next Markdown file you open, and Back and Forward restore it. Opening a file at a line, for example from a TODO, a secret finding or a security finding, always shows **Raw** so the lines can be highlighted. Formatted Markdown loads nothing: images show as a placeholder with their alt text and source, and raw HTML shows as plain text.
- **Metrics tab.** The **LOC**, **Functions**, **Complexity** and **Max CC** tiles, then one row per function with **Function**, **Lines**, **Cyclomatic** and **Cog** (cognitive complexity). **MI**, **Halstead**, **Ret** and **Cov** are not measured yet and show "—".
- **History tab.** **Commits per Month** bars, then the commits that touched the file with hash, author, date and lines changed. A commit made under an older name shows that name.
- **Dependencies tab.** **Imports** lists the repository files this file imports. **Imported By** lists the files that import it. A **CYCLE** badge marks entries whose module is in an import cycle.
- **Flows tab.** "Reached by N of M entry points", then the entry points that reach the file, grouped by kind: **HTTP routes**, **CLI commands**, **Mains**, **Jobs and messages**, **IPC and events**, **Public API** and **User**. Each row shows the label and the handler's path and line. A branch icon marks an entry point this file is a chokepoint for. **Tests** that reach the file are listed last, collapsed. A muted "approximate" note means part of the reach comes from imports or name-only calls.
- *Rails apps on the Flows tab.* In a detected Rails app, each route in `config/routes.rb` (and the files it pulls in with `draw`) is listed under **HTTP routes**, for example `GET /users/:id` with the controller action `UsersController#show` as its handler. An action inherited from a superclass in the repo counts too. Jobs and Sidekiq workers (`perform`) and Action Cable channel methods are listed under **Jobs and messages**, mailer methods under **IPC and events**, and each `config/initializers` file under **Mains**. Callbacks are weak edges: a `before_action :authenticate` links each action it applies to, including those inherited from `ApplicationController`, to the callback method. Model callbacks and validations such as `before_save :normalise` are weak edges from the model's `<lifecycle>` node, so those methods are never reported as dead code. A file reached only through weak edges is marked "approximate".
- **Summary tab.** The AI summary of the file's module, labelled with the provider, model, commit and date.

## What to do next

- Type in **Filter files** to find a file by path, or click **Collapse all** to fold the tree.
- Click **Formatted** or **Raw** to switch how a Markdown file shows.
- In a formatted Markdown file, click a relative link such as `docs/setup.md` to open that file in Files. A line link such as `src/index.js#L10` or `#L10-L20` opens the file at those lines, in **Raw**. Click an anchor link such as `#installation` to scroll to that heading. A link muted with "Not in this commit" points to a file that isn't in the repository.
- Click a web or email link to see its full address, then click **Open link** to open it in your browser or mail app, or **Cancel**.
- Click a function row on the **Metrics** tab to jump to and highlight its lines.
- Click a line inside a function, then click **Call graph** to open that function's call graph in Diagrams.
- Click **Ask About File** to open Ask the Codebase with a question about this file, or press ⌘J.
- On the **Dependencies** tab, click an entry to open that file, or click **Open as diagram** to see its import neighbourhood in Diagrams.
- On the **Flows** tab, click an entry point to open its handler at its line. For an HTTP route, click the request flow icon to open its request flow diagram in Diagrams. Click **Tests** to expand the tests.
- To add entry points Insight does not detect, open **Repository Settings** and add a file or path#symbol under **Entry points**, then click **Re-analyse now**.
- On the **Summary** tab, click **Generate** to write a module summary with the active AI provider, or **Regenerate** to replace one.
- Hover or click a **Secret** marker to see the rule and a masked preview of the finding.
- Click a **Security** marker to open its finding panel: the title, severity, confidence, the evidence behind the confidence (for example "A request source is in the same function" or "Reached by 4 production entry points"), the CWE and OWASP ids and the suggested fix. Click **Open in Security** to see the finding on the Security screen. Click the marker again, or the close icon, to close the panel. When you open a file from a security finding, Files scrolls to and highlights the finding's lines and opens its panel.
- Hover a folder and click the **Exclude from analysis** icon, or right-click the folder, to leave it out of future analyses. Then click **Re-analyse now** in the message that appears.

## Common questions

### Why does a tab say "Not analysed yet"?

Function metrics, imports and importers come from code analysis. Until that stage has run for this commit, the **Metrics** and **Dependencies** tabs have nothing to show.

### Why is the Call graph button disabled?

It needs a function. Click a line inside a function in the code pane, or click a function row on the **Metrics** tab, and the button turns on.

### Why does the History tab say "History unavailable"?

The repository's git history could not be read, for example because it is a shallow clone. The panel gives the reason. The blame-age strip then shows "history unavailable" too.

### Why can't I see a file's code?

Binary files can't be viewed. A file that is not tracked at HEAD, or whose content was not stored, has no code to show either.

### Why is a file reached by fewer flows than I expect?

Flow reach is a lower bound. Insight follows the calls and imports it can resolve. Dynamic dispatch, dependency injection, reflection and event buses can hide paths. An entry point Insight does not detect can be added in **Repository Settings** under **Entry points**.

### Does the code pane hide secrets, and does a file without Security markers have no weaknesses?

No to both. The code pane shows the file as committed. Only the finding panel masks the secret value. The security scan is heuristic: it matches known risky patterns and can miss real problems. No markers means no known pattern matched, not that the file is secure. Findings you have suppressed are also not marked.
