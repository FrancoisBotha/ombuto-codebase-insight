# Epic 50: Score and Size Consistency

Status: TICKETS
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-28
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
