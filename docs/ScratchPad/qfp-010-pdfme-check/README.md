# QFP-010 pdfme check: quality signal false positives (epic 51 closeout)

The epic 51 closeout check, run on 2026-11-29 on the `ticket/QFP-010`
branch (master `8544ee3`, QFP-001 to QFP-009, plus this ticket's
uncommitted help changes).

## Set-up

- **Machine:** Windows 11, Node 24.22.3.
- **Repo:** `C:/dev/build/pdfme` at `edb3663` (the epic 51 audit commit),
  analysis exclusion `playground/` (the repo's own setting in the app).
- **Before:** the app's stored `insight.db` for pdfme (last analysed
  2026-11-28, before QFP-001; weights `provisional-8`). Copied with its WAL
  to `%TEMP%` and read with [`figures.mjs`](figures.mjs) `--no-markdown`
  (read-only; this checkout's report model needs tables the older database
  lacks).
- **After:** [`analyse.mjs`](analyse.mjs) runs the registered pipeline
  headless into a new, empty throw-away userData folder in `%TEMP%`, with
  the same commit and exclusion, full history, secret scan on, online
  lookups on and AI stages off.
- **This repository:** `analyse.mjs` on `C:/dev/build/ombuto-codebase-insight`
  at `8544ee3` (exclusions `.ombutocode/`, `docs/`). The before is the
  app's stored database of this repository (`512d053`).
- [`figures.mjs`](figures.mjs) prints, per database:
  - dead code by reason (`deadCodeBaseline` from
    `scripts/deadcode-baseline.mjs`), the findings under
    `packages/ui/__mocks__/`, and the (file, reason) pairs with 5 or more
    findings;
  - the stored inferred state machines, and a replay of this checkout's
    `loadStateMachines` (its `stats.imprecise` is what FR-253 drops);
  - secret findings, dismissals and the Secrets sub-score;
  - with this checkout's renderer, whether the Markdown report contains
    "Tested files" or "Nothing worth flagging", and its lines on mapped
    tests, anti-patterns and secrets. `--report <file>` writes the whole
    report.
- [`drive.mjs`](drive.mjs) is the running-app check. It starts the built
  app (`npm run build`) with the after userData folder (plus an
  `exclusions.json` with `playground/`), opens pdfme, goes to Code Quality →
  Dead Code, reads the group and plain rows, opens the `lineBreak.ts` group
  and takes two screenshots.

```
node docs/ScratchPad/qfp-010-pdfme-check/figures.mjs %TEMP%\qfp010\pdfme-before\insight.db --no-markdown
node docs/ScratchPad/qfp-010-pdfme-check/analyse.mjs C:/dev/build/pdfme %TEMP%\qfp010\pdfme-after --online playground/
node docs/ScratchPad/qfp-010-pdfme-check/figures.mjs <after insight.db> --report docs/ScratchPad/qfp-010-pdfme-check/after-report.md
node docs/ScratchPad/qfp-010-pdfme-check/analyse.mjs C:/dev/build/ombuto-codebase-insight %TEMP%\qfp010\self-after .ombutocode/ docs/
node docs/ScratchPad/qfp-010-pdfme-check/figures.mjs <self after insight.db> --repo-name ombuto-codebase-insight
npx electron docs/ScratchPad/qfp-010-pdfme-check/drive.mjs C:/dev/build/pdfme <worktree> %TEMP%\qfp010\pdfme-after <outDir>
```

`drive.mjs` takes the repo first: the app opens the first plain argument
(`src/main/shell/launchOpen.js`).

## Output

- [`before.json`](before.json): 79 dead code findings (69 unreferenced
  exports, 8 used only by tests, 2 unimported files), 21 of them under
  `packages/ui/__mocks__/`. One inferred machine (`cmd`, `M`/`L`, in
  `packages/pdf-lib/src/api/svgPath.ts`). One secret
  (`website/docusaurus.config.js:196`, `generic-high-entropy`), Secrets 85.
- [`after.json`](after.json), [`after-report.md`](after-report.md): 44
  findings (35, 7, 2), none under `__mocks__`, one group row
  (`lineBreak.ts`, 23). No inferred machine (replay: 1 dropped as
  imprecise). No secret, Secrets 100. The report has "Files with a mapped
  test" and "No anti-pattern rule applies to this repository's languages
  yet, so nothing was checked.", and neither "Tested files" nor "Nothing
  worth flagging".
- [`self-before.json`](self-before.json), [`self-after.json`](self-after.json):
  this repository has 0 inferred machines before and after (same-commit
  replay: 7 declared, 5 status assignments all below the threshold, 0
  dropped).
- [`app-check.json`](app-check.json),
  [`1-dead-code-grouped.png`](1-dead-code-grouped.png) and
  [`2-dead-code-group-open.png`](2-dead-code-group-open.png): in the running
  app the Dead Code tab (pill 33) shows one group row, "23 unreferenced
  exports in lineBreak.ts" (closed at first). Opening it lists 23 findings.
  There is no plain `lineBreak.ts` row, no `__mocks__` row and no renderer
  error.

## Written check: lineBreak.ts in the running app

Done on 2026-11-29 with `drive.mjs` against the built app (`npm run build`
of this branch). On Code Quality → Dead Code, the `lineBreak.ts` constants
appear as one row, "23 unreferenced exports in lineBreak.ts
packages/schemas/src/text/lineBreak.ts · Unreferenced export", between
`getBoxHorizontalInset` (`box.ts`) and `countRichTextLineGraphemes`
(`richText.ts`). Clicking it sets `aria-expanded="true"` and lists the 23
constants (`OP` at line 19, `CL` at 20, `CP` at 21, …), each opening its
line in Files.

## Test suite

`npm run build` passes. `npx vitest run` (full suite, 793 files): 10,572
tests pass, 1 skipped, 1 fails. The failure predates this ticket:
`tests/unit/main/antipatternDismissals.test.js` "is the only read path: no
other source file names user_finding_dismissal" finds the table name in a
doc comment of `src/renderer/lib/secretsModel.js` (line 14, added by
QFP-008). This ticket does not touch either file. Rewording that comment (or
allowing it in the test) is a follow-up. The ticket's own tests
(`tests/unit/shared/help/`, `tests/unit/main/help/`, `tests/unit/main/ai/`)
pass.

The before and after figures are in the epic file,
`docs/Epics/epic_51_QUALITY_SIGNAL_FALSE_POSITIVES.md` §11 (Closeout).
