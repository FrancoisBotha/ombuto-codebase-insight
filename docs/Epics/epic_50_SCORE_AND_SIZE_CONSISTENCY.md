# Epic 50: Score and Size Consistency

Status: DONE (closeout SCORE-008, 2026-11-29; see §11)
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-29
Depends On: epic_02_FUNCTION_COMPLEXITY, epic_03_HOTSPOTS, epic_05_OVERVIEW_AND_HEALTH_SCORE, epic_22_SHAREABLE_REPORT, epic_48_STRUCTURE_SIGNAL_ACCURACY

---

## 1. Purpose
The health score and the headline numbers send mixed messages on
pdfme: complexity scores 97 beside three critical complexity risks,
nested functions are counted twice, a normal churn distribution is
scored as unhealthy, "lines of code" is half lockfiles and fixtures,
and the hotspot ranking includes tests and files that score zero. This
epic makes those numbers mean what a reader assumes they mean.

**Working increment:** A user analyses pdfme. The complexity sub-score
drops to reflect the share of code inside very complex functions. A
React component's file complexity no longer counts its inner functions
twice. Churn concentration is shown as information, not scored. "Lines
of code" is about 100,000, split into source and tests. The hotspot
ranking holds source files with a non-zero score.

## 2. Audit Findings (pdfme, commit `edb3663`)
- **Complexity 97 / 100**, with functions at cyclomatic 80, 74 and 65
  raised as critical risks. 40 very-high functions among 3,229 barely
  move a per-function average.
- **Double counting.** `Designer/index.tsx` has complexity 122:
  `TemplateEditor` (lines 132-834) is 80, and that 80 already includes
  its 15 inner functions, which add another 33.
- **Churn concentration 42.3.** The top 10% of files hold 62% of
  changes. That is the usual shape of a repository and the premise of
  hotspot analysis.
- **Weights.** The Markdown report prints each weight as "0.1"; the
  real value is 1/7.
- **"148,230 lines of code".** 28,544 are two `package-lock.json`
  files, 16,096 a font fixture; "json 27%" is listed as a language.
  Source is 51,641 lines.
- **"734 ranked files".** 359 have score 0; test files appear from
  rank 20.

### Root causes (code)
- `src/worker/parse/extractSymbols.js` `computeFunctionMetrics` covers
  nested functions; `src/worker/stages/transform.js` (around L471-478)
  sums every `raw_function` row into `complexity_sum`.
- `src/shared/report/healthScore.js` `complexityScore`: credit per
  function, `BAND_CREDIT` {low 1, moderate 1, high 0.5, very_high 0}.
- `healthScore.js` `churnConcentrationScore` and `WEIGHTS` (all 1).
- `src/shared/report/reportMarkdown.js` L141 uses `num()` (one
  decimal) for the weight; the HTML report already uses `pct()`.
- `src/worker/stages/loadReporting.js`: `loc` sums every file;
  `languagesOf` skips only NULL languages.
- `src/worker/report/providers.js` `HOTSPOT_PROVIDER` ranks every file
  with churn and a bus factor.

## 3. Decisions
1. A function's own metrics stay inclusive of nested functions (that
   is what a reader of the function sees). File totals count each
   decision once: only functions that are not nested inside another
   function symbol are summed.
2. The complexity sub-score is weighted by function length, so it
   answers "how much of the code lives in complex functions".
3. Churn concentration stays visible with weight 0 and the label
   "Information only".
4. "Lines of code" means lines in `source` and `test` files
   (`fileRole`, epic 48). File count stays the count of all analysed
   files.
5. The stored hotspot ranking holds `source` files with a score above
   zero. The Hotspots screen can include test files on request.

## 4. Functional Requirements
- **FR-243 File complexity without double counting.**
  `metric_file.complexity_sum` and `function_count` cover functions
  with no function or method ancestor (walk `raw_symbol.parent_id`).
  `complexity_max` is unchanged. `metric_function` is unchanged.
- **FR-244 Size-weighted complexity score.** `complexityScore` =
  100 × Σ(`BAND_CREDIT[band]` × lines) / Σ lines over the same
  non-nested functions, with lines = `end_line − start_line + 1`. The
  detail keeps the per-band function counts and adds per-band lines.
- **FR-245 Churn concentration is information.** `WEIGHTS
  .churn_concentration = 0`. A sub-score with weight 0 is stored, is
  left out of the health score, and renders as "Information only" on
  the Overview and in both reports.
- **FR-246 Weight display.** The Markdown report prints weights as
  whole percentages, like the HTML report.
- **FR-247 Code size.** `report_snapshot.loc` is the sum of `loc` over
  `source` and `test` files; `languages` covers those files only. The
  report and Overview show "Lines of code" with source and test
  figures.
- **FR-248 Hotspot scope.** `HOTSPOT_PROVIDER` ranks files with role
  `source` and score > 0. `getHotspots` takes `includeTests` (default
  false); the Hotspots screen has an "Include test files" toggle.

FR-244 and FR-245 change the formula: each bumps `WEIGHTS_VERSION` by
one (the suffix after `provisional-`), following the TSAFE-005
precedent, so trends show a "Scoring method changed" boundary.

## 5. Non-Functional Requirements
- No extraction change: `EXTRACT_VERSION` is not bumped. Everything
  here is Transform, Load reporting or a reader.

## 6. Data Model Impact (`docs/Data Model/Schema.ddl`)
No new column. Comments change for `metric_file.complexity_sum`,
`metric_file.function_count`, `report_snapshot.loc`,
`report_snapshot.languages`, `report_subscore.weight` (0 = information
only) and `report_hotspot` (source files with score > 0).

## 7. Acceptance Criteria (epic)
- On pdfme, `Designer/index.tsx` has `complexity_sum` 89 (80 + 2 + 3 +
  1 + 3) and `complexity_max` 80.
- The complexity sub-score for pdfme is below 90.
- The health breakdown shows six scored signals and churn
  concentration as "Information only"; the Markdown weights read as
  percentages that sum to 100% (allowing for rounding).
- "Lines of code" for pdfme is below 110,000 and "json" is not in the
  language list.
- No `report_hotspot` row has score 0 or a test path.
- `npx vitest run tests/unit/schema.test.js`, the full suite and
  `npm run build` pass.

## 8. Risks and Unknowns
- Hotspot scores fall for files with nested functions, so the order of
  the top ten can change. Record the before and after top ten in the
  closeout.
- Tests and golden report files assert `provisional-8` and weights of
  1/7; each formula ticket updates the ones it breaks.
- Languages where methods nest in classes: a method's parent is a
  class, not a function, so it is still summed. Tests must cover a
  class method, a nested named function and a named callback.

## 9. Out of Scope
- New complexity metrics or band cut-offs.
- Changing the equal weights of the six scored signals.

## 10. Tickets
| Ticket | Title | Depends on |
|---|---|---|
| SCORE-001 | Sum file complexity over non-nested functions only | STRAC-003, AUTHID-006 |
| SCORE-002 | Weight the complexity sub-score by function length | SCORE-001, DUPHL-004 |
| SCORE-003 | Make churn concentration an information-only signal | SCORE-002 |
| SCORE-004 | Print report weights as percentages | SCORE-003 |
| SCORE-005 | Count lines of code over source and test files | SCORE-004 |
| SCORE-006 | Rank only source files with a non-zero hotspot score | SCORE-005 |
| SCORE-007 | Include-test-files toggle and code-size display (frontend) | SCORE-006 |
| SCORE-008 | Score consistency closeout: pdfme check, help and code map | SCORE-007 |

## 11. Closeout (SCORE-008, 2026-11-29)

### 11.1 Method
- **Repository:** pdfme at `edb3663` (the audit commit), analysis exclusion
  `playground/` (the repo's own setting).
- **Before:** the app's stored pdfme `insight.db`, last analysed on
  2026-11-28 with the code from before SCORE-001 (weights `provisional-8`).
  Copied with its WAL to `%TEMP%` and read read-only with
  `docs/ScratchPad/score-008-pdfme-check/figures.mjs`.
- **After:** the full registered pipeline of `ticket/SCORE-008` (master
  `c6c4bf4`, SCORE-001 to SCORE-007, plus this ticket's changes), run
  headless into a new, empty throw-away userData folder, same commit and
  exclusion, full history, secret scan and online lookups on, AI stages off
  (`docs/ScratchPad/score-008-pdfme-check/analyse.mjs --online`). Read with
  the same `figures.mjs`; `--markdown` renders the Markdown report's Summary
  and Health breakdown with this checkout's renderer. Outputs and commands:
  `docs/ScratchPad/score-008-pdfme-check/README.md`.
- Lines of code and languages are the stored `report_snapshot.loc` and
  `languages` of each database; the after source / test split is
  `codeSizeOf` over the stored `metric_file` rows (the same 745 files in
  both). The hotspot test-path count uses `fileRole` on each ranked path.
- `npx vitest run` (785 files, 10,507 tests passed, 1 skipped) and
  `npm run build` pass on the final tree.

### 11.2 Health score and sub-scores (pdfme `edb3663`)

| Signal | Before (`provisional-8`) | Weight before | After (`provisional-11`) | Weight after | Cause |
|---|---|---|---|---|---|
| **Health score** | **73.8** | | **79.6** | | see below |
| Complexity | 97.0 | 1/7 | **78.0** | 1/6 (17%) | FR-243, FR-244 (epic 50) |
| Churn concentration | 42.3 | 1/7 | 42.3 | **0, "Information only"** | FR-245 (epic 50) |
| Ownership / bus factor | 37.5 | 1/7 | 34.2 | 1/6 | outside epic 50 (code changes between the stored analysis and this branch) |
| Structure | 92.8 | 1/7 | 100.0 | 1/6 | outside epic 50 (epic 48 module and cycle rules: 21 → 13 modules, the one 2-module cycle is gone) |
| Quality | 65.0 | 1/7 | 67.7 | 1/6 | outside epic 50 (code changes between the stored analysis and this branch) |
| Dependencies | 97.2 | 1/7 | 97.9 | 1/6 | outside epic 50 (epic 47; live registry answers, 914 package versions not checked against the registry in this run, 0 direct) |
| Secrets | 85.0 | 1/7 | 100.0 | 1/6 | outside epic 50 (the one high-entropy hit in `website/docusaurus.config.js` is no longer reported) |

- **Epic 50's own effect on the health score:** the before sub-scores with
  churn concentration at weight 0 give 79.1 (FR-245, +5.3); with complexity
  at 78 instead of 97 they give 75.9 (FR-244, −3.2). The remaining +3.7 to
  79.6 comes from the other sub-scores, which epic 50 does not change.
- **Complexity detail (after):** 2,956 non-nested functions (low 2,530,
  moderate 279, high 110, very high 37) over 45,377 lines: low 22,727,
  moderate 9,511, high 6,295, very high 6,844. Before it was 3,229 functions
  (nested ones included), scored per function. **Criterion "complexity
  below 90": met (78.0).**
- **Health breakdown:** the rendered Markdown report lists six signals with
  weight 17% each (102% with rounding; 1/6 each) and Churn concentration
  with weight "Information only"
  (`docs/ScratchPad/score-008-pdfme-check/after-report.md`). The audit's
  "0.1" weights are gone (FR-246). **Criterion met.**

### 11.3 File complexity, code size and hotspots

| Figure | Before | After |
|---|---|---|
| `Designer/index.tsx` `complexity_sum` | 122 | **89** (80 + 2 + 3 + 1 + 3) |
| `Designer/index.tsx` `complexity_max` | 80 | **80** |
| `Designer/index.tsx` `function_count` | 20 | 5 (non-nested only) |
| Files | 745 | 745 (every analysed file, unchanged) |
| Lines of code | 148,230 (every file) | **86,464** (source 51,566, tests 34,898) |
| Languages | typescript 58.6%, **json 26.6%**, tsx 8.1%, markdown 4.8%, javascript, yaml, shell, xml, gitignore, text, css, ini | typescript 86.8%, tsx 12.2%, javascript 1.0% (**no json**) |
| `report_hotspot` rows | 734 | **277** |
| Rows with score 0 | 359 | **0** |
| Rows with a test path | 232 (first at rank 20) | **0** (no non-source path at all) |

- **Criteria "complexity_sum 89 / complexity_max 80", "lines of code below
  110,000, no json", "no score-0 or test row": met.**
- **Test data in code size (fixed in this ticket).** The first after run,
  with SCORE-005's rule as committed, counted 108,441 lines (tests 56,875)
  and still listed **json 4.7%**: 4,258 lines of JSON templates under
  `packages/generator/__tests__/assets/templates/` have file role `test`
  (a `__tests__` path), as do the two font `.cmap` fixtures under
  `packages/pdf-lib/__tests__/core/embedders/data/` (17,719 lines, the
  audit's 16,096-line fixture among them). `codeSizeOf` now counts a test
  file only when it is in a programming language (`SOURCE_LANGUAGES`), so
  test data adds nothing (`src/shared/files/codeSize.js`,
  `tests/unit/shared/files/codeSize.test.js`; the `report_snapshot.loc`
  comment in `Schema.ddl` says so). The Overview language bar already
  showed code languages only (SCORE-007).

Top ten hotspots (churn commits × complexity_sum):

| Rank | Before | After |
|---|---|---|
| 1 | `ui/…/Designer/index.tsx` 141 × 122 = 17,202 | `ui/…/Designer/index.tsx` 141 × 89 = 12,549 |
| 2 | `ui/…/Designer/Canvas/index.tsx` 132 × 115 = 15,180 | `ui/src/helper.ts` 73 × 163 = 11,899 |
| 3 | `ui/src/helper.ts` 73 × 175 = 12,775 | `ui/…/Designer/Canvas/index.tsx` 132 × 82 = 10,824 |
| 4 | `common/src/helper.ts` 72 × 143 = 10,296 | `common/src/helper.ts` 72 × 141 = 10,152 |
| 5 | `ui/…/RightSidebar/DetailView/index.tsx` 73 × 105 = 7,665 | `jsx/src/render.ts` 14 × 417 = 5,838 |
| 6 | `ui/src/components/Preview.tsx` 96 × 66 = 6,336 | `schemas/src/text/uiRender.ts` 40 × 139 = 5,560 |
| 7 | `jsx/src/render.ts` 14 × 419 = 5,866 | `ui/…/RightSidebar/DetailView/index.tsx` 73 × 68 = 4,964 |
| 8 | `schemas/src/text/uiRender.ts` 40 × 144 = 5,760 | `cli/src/diagnostics.ts` 14 × 348 = 4,872 |
| 9 | `cli/src/diagnostics.ts` 14 × 365 = 5,110 | `ui/src/components/Preview.tsx` 96 × 47 = 4,512 |
| 10 | `ui/src/hooks.ts` 54 × 90 = 4,860 | `schemas/src/multiVariableText/uiRender.ts` 26 × 150 = 3,900 |

Paths are under `packages/`. The React components with many inner
callbacks fall most (Canvas 115 → 82, DetailView 105 → 68, Preview 66 →
47); `ui/src/hooks.ts` (54 × 90 = 4,860 → 54 × 59 = 3,186) drops from rank 10
to 11 and `schemas/src/multiVariableText/uiRender.ts` (rank 11, 26 × 153 =
3,978) takes rank 10.

### 11.4 Scoring-method versions introduced by this epic
- **`provisional-10`** (SCORE-002, FR-244): the complexity sub-score is
  weighted by function length, 100 × Σ(band credit × lines) / Σ lines over
  functions not nested in a function or method, instead of the average band
  credit per function. The detail adds `lines` and `lines_by_band`.
- **`provisional-11`** (SCORE-003, FR-245): churn concentration has weight
  0; it is computed, stored and shown as "Information only" and left out of
  the health score, so the six scored signals weigh 1/6 each.
- `provisional-9` (DEPCK-002) belongs to epic 47. Trends across any of these
  boundaries show "Scoring method changed" / "Not comparable". SCORE-001
  (file complexity), SCORE-004 (weight display), SCORE-005 (code size) and
  SCORE-006 (hotspot scope) change no formula and bump nothing.

### 11.5 Help, assumptions and code map
- `src/shared/help/metrics.json`: Lines of code (source and test files, the
  split, test data and lockfiles left out, the language list), Complexity
  (non-nested functions, each decision once), Max CC (nested functions
  included), Churn × Complexity (source files, score 0 not ranked, Include
  test files). The health score and complexity and churn concentration
  entries were already updated by SCORE-002 and SCORE-003.
- `src/shared/help/screens/hotspots.md`: the treemap and ranking hold
  source files, and the Include test files toggle. `overview.md` is
  unchanged: the Overview help prompt has about 3 tokens of room under the
  2,048-token budget (`tests/unit/main/ai/helpBudget.test.js`), so the
  Overview's Lines, Churn concentration and Churn × Complexity glossary
  entries carry the new wording.
- `assumptions.manual.json`: `health.complexity.file-total`,
  `health.lines-of-code` and `risks.hotspots.scope` added; the generated
  `assumptions.json` regenerated.
- `src/main/help/screenContext.js`: the Ask context lists an
  information-only sub-score on its own line, not among the scored ones;
  lines of code with the source / test split; "ranked source files (score
  above 0)"; the Hotspots context follows the Include test files toggle,
  which `src/renderer/lib/helpChatModel.js` now sends.
- Code map regenerated (`docs/Code Map/`, all three files together).
- Tests: `tests/unit/shared/help/scoreConsistencyHelp.test.js`,
  `tests/unit/shared/files/codeSize.test.js`; `screenContext.test.js`
  updated for the information-only line.

### 11.6 Observations (no change in this ticket)
- `metric_module.loc` (the structure sub-score and Architecture) still
  counts every source and test file of a module, test data included
  (pdfme's structure detail sums 108,441 lines). The structure score is a
  share, so it is hardly affected; aligning it with `codeSizeOf` is a
  separate ticket if wanted.
- With online lookups the registry budget left 914 package versions
  unanswered in this run (all transitive); the dependencies sub-score states
  the count (epic 47).
