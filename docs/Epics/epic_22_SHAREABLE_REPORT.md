# Epic 22: Shareable Health Report & README Badges

Status: DONE (verified in the running app on jefffinance and LibreChat, SHARE-009, 2026-11-22; open AI narrative defects in §14)
Owner: human
Created: 2026-11-21
Last Updated: 2026-11-22
Depends On: epic_05_OVERVIEW_AND_HEALTH_SCORE, epic_14_FAST_REANALYSIS_AND_TRENDS, epic_17_COMPUTED_DIAGRAMS

---

## 1. Purpose
Let a developer hand the analysis to someone who doesn't have the app:
a lead, a client, a new teammate. The Share Report screen is still the
prototype. Everything on it is sample data (a made-up "harbor-api" repo),
and its PDF/HTML/Markdown buttons only show a fake "Saved" toast. This
epic builds it on real data.

The output is a one-page health report for the analysed commit, exported
as HTML, PDF or Markdown, plus README badges as SVG files. It contains
metrics and file paths only: never source code, never secret values,
and contributor names only when the user asks for them.

**Working increment:** With jefffinance open, the user picks sections on
Share Report and sees a live preview of the real report. They export it
as HTML, PDF and Markdown and open each file with no network. They save
the health badge SVG to a folder and paste the copied Markdown snippet
into a README.

## 2. User Story
As a developer who has analysed a codebase,
I want to export a clear, shareable report and README badges,
So that people without the app can see the codebase's health and its
main risks.

## 3. Scope
- **In Scope:**
  - **Report model** built in main from the existing query modules for
    the open snapshot (`reportQueries`, `trendQueries`, quality,
    dependency, secret and module queries). It never reads
    `raw_blob_content`. The sections are:
    - **Summary:** repo name, branch, commit, analysis date, files,
      lines, languages, contributor count, tested-files share, cycles.
    - **Health breakdown:** score and subscores, with the formula's
      `weights_version` and "provisional" where it applies. Subscores
      that are switched off are shown as off: the secret scan, and
      single-owner risks (FR-150).
    - **Trend:** change since the previous snapshot (Epic 14): score
      delta, new and resolved risks.
    - **Top hotspots:** path, churn, complexity and reason.
    - **Key risks:** by severity, with the category and target.
    - **Code quality:** counts for smells, duplication, dead code and TODO
      age.
    - **Dependency health:** direct and transitive packages, known
      vulnerabilities by severity, outdated packages, licence flags.
    - **Secrets:** counts by rule and severity, plus file paths. It never
      includes the value, a masked preview or line content.
    - **Architecture:** the module graph as an inline SVG, from the
      Epic 17 diagram model and renderer.
    - **AI narrative (optional):** see below.
  - **Contributor names hidden by default** (decided 2026-11-21).
    Authors are shown as "Contributor A", "Contributor B", … with the same
    mapping across the whole report. An "Include contributor names"
    checkbox puts real names back for that export only.
  - **Renderers.** Pure shared functions turn the model into:
    - **HTML:** one self-contained file with inline CSS and inline SVG,
      no scripts, no external requests. Light theme, printable.
    - **Markdown:** headings and tables; the architecture section links
      to an optional SVG saved next to the file.

    The same HTML is used for the on-screen preview, in a sandboxed
    iframe.
  - **Export:**
    - "Export → HTML / PDF / Markdown" opens the save dialog. The default
      name is `<repo>-health-<YYYY-MM-DD>.<ext>` and the default folder
      is Downloads.
    - PDF comes from Electron `printToPDF` on the same HTML, in a hidden
      window with JavaScript off, sandboxed, and with every network
      request blocked.
    - No new dependency.
  - **AI narrative:** an optional section of 3–5 sentences, written from
    the report model only (never code). It is a fixed LangGraph.js
    graph following the Architecture §3 rules, with request kind
    `summary`. Remote providers go through the guard.
    - It is marked "✦ AI-written" in the report.
    - It is stored per commit and per section set, so exporting again
      doesn't call the model again.
    - "Regenerate" refreshes it.
    - When no provider is configured, the section is unavailable and
      the reason is shown.
  - **README badges** (decided 2026-11-21: export to a chosen folder; the
    app never writes into the analysed repo, NFR-001):
    - Health score.
    - Hotspots: critical count.
    - Cycles.
    - Tested files: the share of source files with a mapped test. It is
      labelled "tested files", never "coverage", because it isn't line
      coverage.
    - Styles: Flat, Square and Large, rendered locally as SVG with no
      external badge service.
    - Per badge: Copy SVG and Copy Markdown. The snippet's path is
      relative to the repo root when the folder chosen in "Save
      badges…" is inside the repo, and just the file name otherwise.
    - "Save badges…" writes the selected badges to a folder the user
      picks.
    - A note explains that badges reflect the analysed commit and must
      be saved again after a new analysis.
  - **Share Report screen on real data:**
    - Section checklist and the names checkbox, remembered per repo.
    - Live preview of the real report.
    - Export buttons and the badges panel.
    - The prototype banner is removed.
    - Empty state: "Analyse a repository first."
    - The footer shows the real app version and what is and isn't
      included.
- **Out of Scope:**
  - Uploading or hosting reports, share links or emailing them.
  - Writing badges or reports into the analysed repo automatically.
  - Scheduled or CI-generated reports (a later CLI epic).
  - Comparing two arbitrary snapshots (only the previous snapshot, as
    Epic 14 does).
  - Custom branding or logos.

## 4. Functional Requirements
1. FR-151: Share Report builds the report from the open snapshot's
   analysis. The sections are Summary, Health breakdown, Trend, Top
   hotspots, Key risks, Code quality, Dependency health, Secrets,
   Architecture and AI narrative. The user picks the sections, and the
   choice is remembered per repo. A live preview shows exactly what will
   be exported.
2. FR-152: Reports contain metrics, file paths and names of packages and
   rules only: no source code, no secret values or previews.
   Contributor names are replaced with "Contributor A", "Contributor B", …
   unless "Include contributor names" is ticked for that export.
3. FR-153: The report exports as a self-contained HTML file (no scripts, no
   external requests), a PDF and Markdown, through a save dialog with the
   default name `<repo>-health-<date>.<ext>`.
4. FR-154: The optional AI narrative is written from the report data only,
   goes through the outbound guard with a remote provider, is marked
   AI-written, is stored per commit and section set, and can be
   regenerated. Without a provider it is unavailable and says why.
5. FR-155: Share Report offers README badges (health, critical hotspots,
   cycles, tested files) in Flat, Square and Large styles, rendered locally
   as SVG. Each can be copied as SVG or Markdown, and "Save badges…" writes
   them to a folder the user chooses. The app never writes them into the
   repo by itself.

## 5. Non-Functional Requirements
1. NFR-044: Report generation reads only `metric_*`, `report_*`, `ai_*`
   (narrative) and the non-content `raw_*` tables. A test with a canary
   string in a fixture repo's source and in a detected secret asserts that
   the string appears in none of the HTML, Markdown or PDF-source output.
2. NFR-045: Exported HTML and PDF open offline. The HTML contains no
   `<script>`, no external URL in `src`/`href`/CSS, and fonts fall back to
   system fonts. PDF export makes no network request, enforced by
   blocking requests in its window.
3. NFR-046: Building the preview takes under 1 second and export under
   5 seconds on a repo the size of jefffinance. A tested-on size is
   recorded in the closeout.

## 6. UI/UX Notes
- The layout stays as in the prototype. A left column holds Include
  Sections, Contributor names and README Badges. The right side holds
  the A4-width light preview. The header has the Export buttons.
- Sections that have no data for this repo (no dependencies, secret scan
  off, no analysed history) are disabled with the reason, and are never
  rendered empty.
- The AI narrative row shows its state:
  - not generated, with a "Generate" button;
  - generating, with cancel;
  - ready, with "Regenerate" and the provider and model;
  - unavailable, with the reason.
- The footer line: "Generated locally by Ombuto Codebase Insight <version>
  on <date>. Metrics and file paths only, no source code. Contributor
  names hidden." It adjusts to the chosen options.

## 7. Data Model Impact
- New table `ai_report_narrative`:
  - `commit_sha`
  - `sections_key`: a hash of the selected sections and the names
    option
  - `provider`, `model`
  - `text`
  - `guard_log_id` (nullable)
  - `created_at`

  Its primary key is (`commit_sha`, `sections_key`). Update
  `Schema.ddl` and `SCHEMA_VERSION` in the same ticket. It follows the
  layer rules (only `ai_*` may reference it).
- No other schema changes. The report sections and the names option are
  per-repo settings (electron-store keyed by repoId), not database rows.

## 8. Integration Impact
- New IPC: `report:model`, `report:export`, `report:badges`,
  `report:saveBadges`, `report:copy`, `report:narrative` (get, generate,
  cancel, event stream), through the preload bridge and the data seam.
  The data seam sends plain objects only (`ipcPlain`, see the Epic 17
  fix).
- Reuses the Epic 17 diagram model and SVG renderer for the architecture
  section, and the diagram export pattern (`diagramExportIpc.js`) for save
  dialogs and the clipboard.
- The AI narrative reuses providers, `guardedSend` and the streaming and
  cancel plumbing.

## 9. Acceptance Criteria
- [x] The application builds and runs. Share Report shows jefffinance's
      real data with no prototype banner.
      *Evidence (SHARE-009, §14):* `npm run build` succeeds. In the app,
      jefffinance (`788b35a`) showed 341 files, 81,881 lines, score 79.1 and
      8 selectable sections. Trend was disabled ("No previous analysis to
      compare with."), and so was the AI narrative until a provider was
      set. There was no prototype banner. LibreChat (`0003496`) showed
      4,860 files and score 51.6.
- [x] HTML, PDF and Markdown exports open correctly with the network off,
      and their sections match the preview.
      *Evidence (§14):* on both repos, each header button saved
      `<repo>-health-<date>.<ext>` (default folder Downloads).
      - The exported HTML equals the preview `srcdoc` apart from the
        footer's timestamp, with the same 8 sections. The Markdown has the
        same 8 `##` headings and links to a local `.svg`.
      - With network emulation offline and every other request cancelled,
        the HTML and the SVG loaded with **0** requests. The HTML has no
        `<script>`, no `on*=`, no external URL and no `@font-face`.
      - The PDFs are A4 with no links: 6 pages for jefffinance, 9 for
        LibreChat. Their pagination was checked page by page.
- [x] Contributor names are hidden unless the checkbox is ticked. The
      canary test (NFR-044) passes.
      *Evidence (§14):* the box is unticked by default.
      - The preview had no real author name: 11 "Contributor …" on
        jefffinance and 21 on LibreChat.
      - Ticked, "Jeff 4k" / "Danny Avila" appeared and the footer no longer
        said names were hidden. Unticked, they were gone again.
      - `tests/unit/main/report/reportCanary.test.js`: 4 passed.
- [x] Badges show real values, copy as SVG and Markdown, and save to a
      chosen folder. Nothing is written into the repo.
      *Evidence (§14):*
      - jefffinance: health 79 / 100, hotspots 4 critical, cycles 0,
        tested files 51%. LibreChat: 52 / 100, 10 critical, 4, 51%.
      - In all three styles, Copy SVG put an `<svg>` with no external URL
        on the clipboard, and Copy Markdown put
        `![health: 79 / 100](health.svg)`.
      - Save badges… wrote 4 SVGs to a folder outside the repo.
      - `git status --porcelain --untracked-files=all` was the same before
        and after each run, on both repos.
- [x] With an embedded or Ollama provider the AI narrative generates, is
      marked AI-written, and is reused on the next export.
      *Evidence (§14):* Ollama `gpt-oss:20b` on jefffinance (Summary,
      Health breakdown and Top hotspots) wrote a correct 4-sentence
      narrative.
      - It is marked "✦ AI-written", and the row read "Ready · ollama ·
        gpt-oss:20b".
      - Generating again without Regenerate returned `reused: true`. The
        HTML, Markdown and PDF exports and the reopened screen used the
        stored text, with **0** model requests.
      - **Caveat:** with the full default section set the prompt overflows
        Ollama's 4,096-token context. The stored "narrative" was then a
        refusal; see defects N1–N3 in §14.
- [x] `npx vitest run` passes, including `tests/unit/schema.test.js`.
      *Evidence (§14):* every epic 22 test passes, including
      `schema.test.js` and the canary test. SHARE-009 fixed the 2 full-suite
      failures caused by this epic (stale Share Report help and a stale
      Overview test). The full suite still has 43 failures in 10 files
      outside this epic, listed in §14.

## 10. Risks & Unknowns
- `printToPDF` pagination: long risk lists may split badly. Use CSS
  `break-inside: avoid` on rows and sections, and check on a large repo
  (LibreChat).
- Architecture SVGs of large module graphs may be unreadable at A4 width.
  Cap the nodes (top modules by size) and say so in the section.
- Anonymised names can still identify people in small teams (for example
  "Contributor A" owning everything). The footer says names are hidden,
  not that the report is anonymous.

## 11. Dependencies
- epic_05_OVERVIEW_AND_HEALTH_SCORE: score, subscores, hotspots, risks,
  and the single-owner toggle (FR-150).
- epic_14_FAST_REANALYSIS_AND_TRENDS: previous snapshot and deltas.
- epic_07_CODE_QUALITY, epic_08_DEPENDENCY_HEALTH, epic_09_SECRETS_SCAN:
  section data.
- epic_17_COMPUTED_DIAGRAMS: module graph model and SVG renderer.
- epic_11_REMOTE_AI_WITH_GUARD: guard for the AI narrative.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md (§3, §5)
- data_model: docs/Data Model/Schema.ddl
- prototype: src/renderer/views/ReportView.vue, src/renderer/mock/screens/report.js
- epic: epic_22_SHAREABLE_REPORT.md

## 13. Implementation Notes
Tickets: SHARE-001 to SHARE-009 (backlog). The report model comes first,
then the renderers and badges, then export, the AI narrative, the
screen and the closeout.

## 14. Closeout (SHARE-009)
SHARE-009 ran on 2026-11-22 on Windows 11, with Node 24.22.3, Electron 45.3.2
and Ollama on `127.0.0.1:11434`. HEAD was `3bd4c30`. The driver, the PDF
checker, screenshots, PDF page renders and full results are in
`docs/ScratchPad/share-009-app-check/` (`README.md`, `*/results.json`).

### The run in the app
- **Launch:** `drive.mjs` loads `src/main/main.js` in Electron, with the
  renderer built by `npm run build`.
  - It uses a userData folder in `%TEMP%`, so the user's own settings
    weren't touched.
  - It answers the folder and save dialogs with folders in `%TEMP%`, and
    records the default path the app proposed.
  - It records every Ollama request. The UI is driven through the real
    buttons.
- **Repos:**
  - **jefffinance** `788b35a`: 341 analysed files, 81,881 lines, 222
    commits, 1 author. Analysed in 149 s.
  - **LibreChat** `0003496`: 4,860 analysed files, 1,204,911 lines, 5,417
    commits, 439 contributors. Analysed in 416 s.
- **Export:** HTML, PDF and Markdown from the header buttons. Each repeated 3
  more times through `report:export`.
  - The default name was `<repo>-health-2026-11-21.<ext>` in Downloads.
  - Exported HTML = preview `srcdoc` except the footer timestamp. Markdown
    `##` headings = the preview's sections.
- **Offline (NFR-045):** the exported HTML and the Markdown's architecture SVG
  were loaded from `file://` in a window with
  `session.enableNetworkEmulation({ offline: true })`, and every request
  other than the file itself was cancelled and recorded. **0 requests** on
  both repos.
  - The HTML has no `<script>`, `on*=` handler, external `src`/`href`/CSS
    URL or `@font-face`. Fonts are the `system-ui` and `ui-monospace`
    stacks.
  - The PDFs have no link annotations. pymupdf read and rendered them with
    no network.
- **PDF pagination (LibreChat, 9 A4 pages):**
  - Each section starts at the top of a page. Summary, AI narrative and
    Health breakdown share page 1.
  - The long licence and secret-path tables continue on pages 6 and 8 with
    the header row repeated, and no row is split.
  - Architecture shows "20 modules shown of 58" with its note. The footer
    is on page 9.
  - jefffinance: 6 pages, the same layout.
  - **Cosmetic:** in Key risks, the narrow Category column breaks
    "complexity" mid-word.
- **Names (FR-152):** "Include contributor names" is unticked by default.
  - Unticked, the preview had no real author name (11 / 21 "Contributor …"
    labels), and the footer said "Contributor names hidden."
  - Ticked, "Jeff 4k" / "Danny Avila" appeared, in the preview and in an
    HTML export, and the footer no longer said names were hidden.
  - Canary test `tests/unit/main/report/reportCanary.test.js`: 4 passed.
- **Badges (FR-155):**
  - jefffinance: health 79 / 100, hotspots 4 critical, cycles 0, tested
    files 51%. LibreChat: 52 / 100, 10 critical, 4, 51%.
  - Flat, Square and Large each drew 4 badges.
  - Copy SVG gave an `<svg>` with no external URL, and Copy Markdown
    gave `![health: 79 / 100](health.svg)`.
  - Save badges… wrote `health.svg`, `hotspots.svg`, `cycles.svg` and
    `tested-files.svg` to a `%TEMP%` folder. The toast named the folder.
- **Nothing written into the repos (NFR-001):**
  `git status --porcelain --untracked-files=all` was the same before and
  after every run. LibreChat was clean. jefffinance had 5 modified files
  from before the check, still the same afterwards.
- **AI narrative (FR-154), Ollama `gpt-oss:20b`:**
  - **Summary, Health breakdown and Top hotspots, on jefffinance:**
    - **Generation:** the prompt was 7.3 KB, `prompt_eval_count` 1,956. The
      first reply was correct but rejected (defect N2). The retry was
      stored after 156.8 s.
    - **Stored text:** "The jefffinance repository on main has 341 files
      and 81881 LOC … overall health score is 79.1 (FAIR) … 76 of 149
      source files are tested. The highest hotspot is
      .jeffcode/src/src/main/scheduler.js … complexity of 921, all owned
      by Contributor A." Every figure is in the report. It is marked
      "✦ AI-written", and the row read "Ready · ollama · gpt-oss:20b".
    - **Reuse:** `generate` without `regenerate` returned `reused: true`.
      Exports in all three formats contained the stored text, and
      reopening the screen showed it ready. 0 Ollama requests.
  - **The default section set, on both repos:** the prompt is ≈21 KB of
    JSON, more than the 4,096-token `num_ctx`. Ollama truncated it
    (`prompt_eval_count` 2,050), dropping the instructions.
    - The model answered with tables and invented facts (LibreChat "built
      with Astro", "test coverage 81%").
    - Validation rejected the first two runs. The third run stored a
      refusal, "I'm sorry, but I don't have the report data…", shown and
      exported as "✦ AI-written". Reuse then worked as above.
- **Processes:** each run started one Electron app, and `app.exit(0)` ended
  it. Every PID it owned was confirmed gone by PID with `tasklist`. For
  example, jefffinance had 9964, 31500, 13228, 1252, 37096 and 32284, and
  LibreChat had 36112, 14280, 30892, 14420, 8772, 1620 and 36592; the rest
  are in `results.json`. No process had to be killed. The 8 other
  `electron.exe` processes that appeared during the check belong to the
  `ombutocode` app and the MDPRV-004 worktree. They were left alone.

### NFR-046 timings
Tested-on sizes: jefffinance, 341 files and 81,881 lines (the NFR's
reference size), and LibreChat, 4,860 files and 1,204,911 lines.

| Measure | jefffinance | LibreChat | Target |
|---|---|---|---|
| `report:model` (5 runs) | 5–8 ms | 63–86 ms | — |
| Preview: section toggle → new preview (4 runs) | 20–32 ms | 144–156 ms | < 1 s |
| HTML export, click → "Saved" toast | 124 ms | 201 ms | < 5 s |
| PDF export, click → toast | 250 ms | 455 ms | < 5 s |
| Markdown export, click → toast | 110 ms | 204 ms | < 5 s |
| `report:export` HTML / PDF / MD (3 runs each) | 7–11 / 201–216 / 8 ms | 67–92 / 278–302 / 73–78 ms | < 5 s |

Both targets are met with a wide margin, even on LibreChat.

### Docs
- `src/shared/help/screens/report.md` still described the prototype: sample
  data, buttons that only show a message, and badges in `.insight/badges/`.
  It is rewritten for the real screen: sections and their reasons, export
  and offline use, names, the narrative states and reuse, and badges saved
  only to a chosen folder.
- `tests/unit/renderer/OverviewView.test.js` expected Share Report to still
  show the prototype banner. It now expects none, as §9 requires.

### Full suite
After those two fixes, `npx vitest run` gives 5,580 passed, 1 skipped and
**43 failed in 10 files, all outside this epic**. They fail the same way
when run alone, except the duplication timing test, which passes alone:
- `QualityView.test.js` (28) and `QualityView.kept.test.js` (6): epic 24.
- `prototypeBannerPlacement.test.js` ("Quality view") and
  `stateTestApiEntryPoints.test.js` (Code Quality → Test map): both in the
  Quality view.
- `qualityQueries.duplication.test.js`: the NFR-047 timing, under load
  only.
- `aiBoundary.test.js`: `ai_code_map` named in `src/shared/db/insightDb.js`
  (epic 26).
- `askAgain.test.js`: `SCHEMA_VERSION` is 29, but the test expects 13.
- `languageByExtension.test.js`: a vendored grammar has no extension
  mapping.
- `extractBlame.test.js`: a stage is `skipped` where the test expects
  `done`.
- `tests/integration/incrementalEquivalence.test.js` (2).

### Defects found (not fixed here; to be filed)
- **N1. The narrative prompt isn't sized to the provider's context.** The
  prompt is the whole report model as JSON, ≈21 KB with the default
  sections, which overflows Ollama's 4,096-token `num_ctx`. Ollama keeps
  only the end, so the instructions are lost. The prompt should be fitted
  to the context, as ASK-011 did for Ask (FR-154).
- **N2. The validator rejects correct numbers with space separators.**
  `NUMBER_RE` reads "27 923" or "81 881" (space or narrow no-break space as
  the thousands separator) as two numbers, "27" and "923". It rejected
  correct narratives on both repos.
- **N3. The validator accepts a refusal.** A reply with no number and no
  path passes, so "I'm sorry, but I don't have the report data…" was stored
  and exported as an "✦ AI-written" narrative. It should also check the
  3–5 sentence shape and reject refusals.
- **N4 (cosmetic).** The Key risks Category column breaks "complexity"
  mid-word at A4 width.
- **Note:** dates in the file name and footer are UTC by design
  (`formatReportDate`). Before 11:00 in AEDT, a report is therefore dated
  the previous day.

### Requirement statuses
- **DONE:** FR-151, FR-152, FR-153, FR-155, NFR-044, NFR-045 and NFR-046.
- **IMPLEMENTED:** FR-154. Everything it asks for works in the app:
  written from report data only, marked AI-written, stored per commit and
  section set, reusable, regenerable, and unavailable with a reason.
  Defects N1–N3 mean that with the default sections and Ollama's 4,096-token
  context it can store text that isn't a narrative. It moves to DONE when
  those are fixed.

### Code map
There is no code map in this project (`docs/Code Map/` doesn't exist), so
nothing was regenerated.
