# SHARE-009 running-app check: Share Report end to end (epic 22 closeout)

The epic 22 closeout check, run on 2026-11-22 on the `ticket/SHARE-009` branch
(HEAD `3bd4c30`). It covers export with the network off, contributor names,
badges, the AI narrative and its reuse, and the NFR-046 timings, on jefffinance
and LibreChat.

## Set-up

- **Machine:** Windows 11, Node 24.22.3, Electron 45.3.2, Ollama on
  `127.0.0.1:11434` with `gpt-oss:20b`.
- **Repos:**
  - `C:/dev/build/jefffinance` at `788b35a`: 341 analysed files (361
    tracked), 81,881 lines, 222 commits, 1 author.
  - `C:/dev/repos/LibreChat` at `0003496`: 4,860 analysed files (4,915
    tracked), 1,204,911 lines, 5,417 commits, 439 contributors.
- **App:** the real Electron app (`src/main/main.js`), with the renderer built
  by `npm run build`. [`drive.mjs`](drive.mjs) works like the PROMPT-002 and
  HELP-009 drivers:
  - It starts the app with a userData folder in `%TEMP%`, so the user's own
    settings and recents aren't touched.
  - It answers the folder dialog with the repo, and later with a badge folder
    in `%TEMP%`. It answers the save dialog with the default file name in a
    `%TEMP%` exports folder and records the default path the app proposed.
  - It wraps `fetch` in main to record every Ollama `/api/chat` exchange:
    request size, `num_ctx`, `prompt_eval_count` and the reply.
  - Started as `electron drive.mjs`, `app.getVersion()` would be Electron's
    version (45.3.2), so the driver returns `package.json`'s version (0.1.0),
    as `electron .` does.
- **Run:** `npx electron docs/ScratchPad/share-009-app-check/drive.mjs <worktree> <repo> <outDir> <scratchDir> <ollamaModel|->`.
  `SHARE009_NARRATIVE_SECTIONS=summary,health,hotspots` narrows the sections
  before the narrative step.
- **PDF:** [`pdfcheck.py`](pdfcheck.py) (pymupdf, offline) counts pages, lists
  link annotations and the section headings on each page, and renders each
  page to PNG (`*/pdf/`).

## Steps (each repo)

1. Open the repo and wait for the analysis. Open Share Report and read the
   checklist, the narrative row and the names box.
2. **NFR-046:** call `report:model` 5 times. Toggle a section 4 times and time
   each change from the click to the preview iframe's new `srcdoc`.
3. **Names:** read the preview with the box unticked, tick it, read it again,
   export HTML with names on, then untick.
4. **Export:** click HTML, PDF and Markdown in the header. Time each click
   until the "Saved …" toast. Then call `report:export` 3 more times per
   format. Compare the exported HTML with the preview `srcdoc` (all but the
   footer, whose time differs) and the Markdown `##` headings with the preview
   sections.
5. **Offline:** load the exported HTML, and the Markdown's architecture SVG,
   with `file://` in a hidden window. The window uses
   `session.enableNetworkEmulation({ offline: true })`, and `onBeforeRequest`
   cancels and records every request except the file itself.
6. **Badges:** read the 4 badges and switch through Square, Large and Flat.
   Copy SVG and Copy Markdown, then read the clipboard. Save badges to a
   folder outside the repo.
7. **Narrative:** set the provider to Ollama `gpt-oss:20b`, tick AI narrative
   and press Generate, up to 3 times if a run fails. Then check reuse:
   - `report:narrative:generate` again without `regenerate`;
   - export HTML, Markdown and PDF;
   - reopen the screen.
   Count the Ollama requests during reuse.
8. Compare `git status --porcelain --untracked-files=all` from before and
   after the run, and record every PID the app owned.

## Results

Full output is in `jefffinance/results.json`, `librechat/results.json` and
`jefffinance-small-narrative/results.json`, with screenshots next to each.

| Check | jefffinance | LibreChat |
|---|---|---|
| No prototype banner; HTML / PDF / Markdown buttons | yes | yes |
| Disabled sections with reason | Trend ("No previous analysis to compare with."), AI narrative (no provider) | same |
| `report:model` (5 runs) | 5–8 ms | 63–86 ms |
| Preview after a toggle (4 runs) | 20–32 ms | 144–156 ms |
| Export by button, click → toast (HTML / PDF / MD) | 124 / 250 / 110 ms | 201 / 455 / 204 ms |
| Export by IPC, 3 runs each (HTML / PDF / MD) | 7–11 / 201–216 / 8 ms | 67–92 / 278–302 / 73–78 ms |
| Default name | `C:\Users\…\Downloads\jefffinance-health-2026-11-21.<ext>` | `…\Downloads\LibreChat-health-2026-11-21.<ext>` |
| HTML = preview (except footer); same sections | yes, 8 sections | yes, 8 sections |
| Markdown `##` headings = preview sections | yes; architecture links to a local `.svg` | yes |
| HTML: `<script>` / `on*=` / external URL / `@font-face` | none / none / none / none; `system-ui` and `ui-monospace` stacks | same |
| HTML and SVG opened offline: requests blocked | 0 and 0 | 0 and 0 |
| PDF | 6 A4 pages, 0 links | 9 A4 pages, 0 links |
| Names unticked by default; real names in preview | unticked; none (11 "Contributor …") | unticked; none (21 "Contributor …") |
| Names ticked | "Jeff 4k" shown; footer no longer says hidden | "Danny Avila" shown |
| Badges | health 79 / 100, hotspots 4 critical, cycles 0, tested files 51% | 52 / 100, 10 critical, 4, 51% |
| Copy SVG / Copy Markdown | `<svg…>` with no external URL; `![health: 79 / 100](health.svg)` | same |
| Save badges | 4 SVGs in `%TEMP%\share009-jf\badges` | 4 SVGs in `%TEMP%\share009-lc\badges` |
| Repo `git status` before = after | yes (5 files with modifications from before the run, unchanged) | yes (clean) |

**PDF pagination (LibreChat, `librechat/pdf/`):**
- Every section starts at the top of a page.
- The long licence and secret-path tables continue onto pages 6 and 8 with
  their header row repeated. No row is split.
- Architecture shows "20 modules shown of 58", with a note, and the footer is
  on page 9.
- One small layout issue: in Key risks, the narrow Category column wraps
  "complexity" mid-word ("complexi / ty").

**AI narrative (Ollama `gpt-oss:20b`):**
- **Full section set (jefffinance and LibreChat):** each request is
  about 21 KB of JSON (≈5–6k tokens), but the provider sends
  `num_ctx: 4096`. Ollama's `prompt_eval_count` was 2,050, so the start of
  the prompt was dropped, including the instructions.
  - The model wrote tables and invented facts (LibreChat "built with Astro",
    "test coverage 81%").
  - Validation rejected these, but it also wrongly rejected correct numbers
    written with a space as the thousands separator ("27 923" read as "27"
    and "923").
  - On the third Generate, both repos ended **ready** with a refusal ("I'm
    sorry, but I don't have the report data…"). It has no number or path, so
    it passed validation and was stored, shown and exported as "✦ AI-written".
- **Summary + Health + Top hotspots (jefffinance-small-narrative):** the
  prompt was 7.3 KB, with `prompt_eval_count` 1,956.
  - The first reply was correct but was rejected for "81 881", "32 215" and
    similar numbers (the same separator problem).
  - The retry was accepted: 4 sentences, every figure taken from the report
    ("341 files and 81881 LOC … health score is 79.1 (FAIR) … 76 of 149
    source files are tested … scheduler.js … complexity of 921, all owned
    by Contributor A"). That took 156.8 s.
  - The row showed "Ready · ollama · gpt-oss:20b" and the preview section is
    marked "✦ AI-written".
- **Reuse (all three runs):**
  - `generate` without `regenerate` returned `reused: true`.
  - The HTML, Markdown and PDF exports all include the stored narrative.
  - After reopening, the row still says ready.
  - **0** Ollama requests were made during reuse.

**Processes:** each run started one Electron app and ended it with
`app.exit(0)`. Every PID it owned (in `appPids` in each `results.json`, for
example jefffinance 9964/31500/13228/1252/37096/32284) was gone afterwards,
which `tasklist` confirmed by PID. No process was killed. The 8 other
`electron.exe` processes started during the check belong to the `ombutocode`
app and the MDPRV-004 worktree, and were left alone.
