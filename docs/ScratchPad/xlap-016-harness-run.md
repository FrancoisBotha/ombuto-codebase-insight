# XLAP-016 harness run: logic/self-assign-or-compare

Labelling harness run for the new rule (epic 41 §3.5). This file holds counts only, no source text (NFR-076).

- **Date:** 2026-11-27
- **Harness:** `scripts/antipatterns/label.mjs` from XLAP-010 (master `66fd4697`), run on the XLAP-016 working tree's catalogue
- **Rule version:** `rules/logic.json` v2

| Corpus repo | HEAD | Findings (all rules) | `logic/self-assign-or-compare` |
|---|---|---|---|
| ombuto-codebase-insight | `1047a0ee7c73` | 0 | 0 |
| jeff-seo | `0634ea362eb6` | 0 | 0 |
| jefffinance | `788b35a80f3c` | 0 | 0 |
| ombuto-opportunity-solution-tree | `ce9da72d6a6d` | 0 | 0 |
| oshili-doc | `d187d0633ca8` | 0 | 0 |

- **Sampled for labelling:** 0 of 0. No label file was committed, because there was nothing to label.
- **Control:** a throw-away repo with one `a = a` in `src/app.js` gave 1 finding. The empty result above is real, not a broken pipeline.
- **Raw matches in this repository:** a direct `matchBlob` scan of `src/`, `scripts/` and `tests/` (1,586 files) matched only test fixtures. These were the rule's own positives plus the `total = total` lines in `tests/fixtures/antipatterns/concepts/`. The production-only filter excludes all of them.
- **Not run:** LibreChat and the Rails and Django/FastAPI apps. None of them is checked out locally, and outside repos need written approval (XLAP-018).

**Maturity:** `maturity.json` has no entry for this rule, so it stays `audit` for every language. With 0 findings, the rule is far short of the §3.5 floor of 50 labelled findings across 3 repos. Graduation is left to XLAP-018 and XLAP-019.
