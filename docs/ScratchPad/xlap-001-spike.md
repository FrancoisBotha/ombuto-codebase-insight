# XLAP-001 spike: cross-language `swallowed-exception`

Phase 0 of `xlang-antipatterns-plan.md`. Measured 2026-11-26 on Node 24, Windows 11. Backlog ticket: XLAP-001 (epic 41, `docs/Epics/epic_41_CROSS_LANGUAGE_ANTI_PATTERNS.md`). It touches no `src/` code.

Re-checked 2026-11-27 on this repository (one run): 640 files, 134,335 lines, 833 handlers, 230 candidates, **0 shown**, adapter + rule **3.4 %** of `parseSource`. This matches the table below.

Code: `scripts/spikes/xlap-001/` (`adapters.mjs`, `rule.mjs`, `scan.mjs`). Test: `tests/unit/spikes/xlap001.test.js`, which passes with fixtures in `tests/fixtures/antipatterns/swallowed-exception/`.

## Summary

- **The engine works.** One rule runs on JS/TS/TSX, Python and Java through `Handler` concept adapters. The adapters absorb language quirks: Python comments that sit beside the except block, Java multi-catch, and JS `catch {}` with no binding. The fixtures give the same verdict for the same construct in all three languages.
- **The cost is small.** Adapter plus rule adds **3.4–5.3 %** of `parseSource` time, compared with the security matcher's 10–15 %.
- **The rule finds almost nothing worth fixing on this corpus.** The kill criterion was triggered, and this is the main lesson.
  - **v1** (an empty handler with no comment, no intent name, no cleanup, no optional import, not in finally) showed **31** findings. Hand-labelled, **0 / 31 were worth fixing**. Every one was a deliberate idiom: a cascade of parse attempts, a fallback to a value set before the `try`, a best-effort `postMessage`, or a duplicated prototype file under `docs/`.
  - **v2** added two excuses: `no-side-effect` (the protected code only parses or looks things up) and `optional-binding` (JS `catch {}`). It also treats `docs/` as non-production. **6** findings remained, all still deliberate.
  - **v3** added `value-error-only`: only "invalid input" errors such as `ValueError`, `JSONDecodeError` or `NumberFormatException` are caught. **1** finding remained in about 1.03 M lines. It was `except Exception: pass` around a database count that only adds text to a confirmation dialog. It's a valid risk, but it wouldn't be fixed (would fix: no).
- **The excuses are trustworthy.** All 296 commented empty handlers had comments that explain the intent. No empty handler was excused *only* by optional binding: each of those also had another excuse.

## Corpus (production code only)

| Repo | HEAD | Files | Lines | Handlers | Candidates | Shown v3 | Added time |
|---|---|---|---|---|---|---|---|
| ombuto-codebase-insight | ff91441 | 637 | 133,302 | 827 | 229 | 0 | 3.4 % |
| LibreChat | 000349681 | 2,887 | 581,244 | 2,460 | 285 | 0 | 4.1 % |
| jefffinance | 788b35a | 130 | 42,271 | 301 | 50 | 1 | 4.5 % |
| jeff-seo | 0634ea3 | 76 | 19,334 | 203 | 15 | 0 | 5.3 % |
| oshili-doc | d187d06 | 1,448 | 152,567 | 948 | 68 | 0 | 4.1 % |
| ombuto-opportunity-solution-tree | ce9da72 | 585 | 74,658 | 458 | 59 | 0 | 3.8 % |
| mymed2 | aaeec4b | 356 | 25,213 | 78 | 4 | 0 | 3.6 % |
| **All** | | **6,119** | **1,028,589** | **5,275** | **710** | **1** | |

A candidate is a handler that does nothing with the error. The existing `java/empty-catch` and `py/bare-except` smells fired 0 times on the same files.

## Limitations

- **Java is effectively untested.** The local Java code is JHipster-generated and had only 1 candidate handler. A hand-written Java repo is needed, and cloning one needs your OK.
- **This corpus is careful code**, much of it written by agents. Repos with known swallowed-error bugs would test recall. Right now recall is only shown by the fixtures.
- **Fallback handlers** (230 handlers that return a default or `continue`) were never shown or labelled.

## Decisions for the plan

1. **Keep the architecture.** Concept adapters plus rules written once plus an excuse model is a sound design at low cost.
2. **Excuses are the product.** Precision came entirely from encoding *why* developers write the pattern. The plan's library models should include an "intent signals" model for each concept: comment, optional binding, intent names, value-error types, cleanup calls, no side effect.
3. **Demote `swallowed-exception`.** It moves from "Keep" to "Prove", stays in `audit`, and is shown only when the handler is a catch-all *and* the protected code has a side effect. It should be re-checked on a repo with known bugs before it is shown to users.
4. **Next spike: a consequence-heavy rule.** `async/floating-promise` on LibreChat (581k lines of TS) is most likely to produce findings worth fixing, so it tests the charter better than an idiom-heavy rule.
