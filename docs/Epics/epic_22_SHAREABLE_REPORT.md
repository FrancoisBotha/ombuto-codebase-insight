# Epic 22: Shareable Health Report & README Badges

Status: TICKETS
Owner: human
Created: 2026-11-21
Last Updated: 2026-11-21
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
- [ ] The application builds and runs. Share Report shows jefffinance's
      real data with no prototype banner.
- [ ] HTML, PDF and Markdown exports open correctly with the network off,
      and their sections match the preview.
- [ ] Contributor names are hidden unless the checkbox is ticked. The
      canary test (NFR-044) passes.
- [ ] Badges show real values, copy as SVG and Markdown, and save to a
      chosen folder. Nothing is written into the repo.
- [ ] With an embedded or Ollama provider the AI narrative generates, is
      marked AI-written, and is reused on the next export.
- [ ] `npx vitest run` passes, including `tests/unit/schema.test.js`.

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
