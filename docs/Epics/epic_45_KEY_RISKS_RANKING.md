# Epic 45: Key Risks Ranking

Status: DONE (closeout KRISK-005, 2026-11-29; see §11)
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-29
Depends On: epic_05_OVERVIEW_AND_HEALTH_SCORE, epic_04_OWNERSHIP_AND_HISTORY, epic_48_STRUCTURE_SIGNAL_ACCURACY

---

## 1. Purpose
The Overview's Key Risks list is the product's "short list of priorities".
A user-perspective audit on pdfme (commit `edb3663`, `playground/`
excluded; report in `docs/ScratchPad/insight-user-audit-pdfme.pdf`) found
that the list is mostly noise. This epic makes the ten rows a fair mix of
the most important findings of every kind.

**Working increment:** A user analyses pdfme. Key Risks shows at most
three risks of one category, no risk on a fixture, README or test file,
and it includes the high-severity dependency advisories, the committed
key and the untested top hotspot.

## 2. Audit Findings (pdfme)
- 10 risks, all `critical`. 7 are "Single owner for …", 3 are complexity.
- 4 of the 10 target non-source files: two font character-map fixtures
  (`…/embedders/data/*.cmap`, the first with 16,096 lines), a test file
  (`packages/jsx/src/__tests__/render.test.tsx`) and
  `packages/pdf-lib/README.md`.
- Detected but absent from the list: 2 high-severity advisories
  (`body-parser`, `joi`), 1 secret finding, the untested rank-2 hotspot
  (`packages/ui/src/components/Designer/Canvas/index.tsx`), and the
  ~200-line clones in `packages/pdf-lib/src/api/form/`.

### Root causes (code)
- `src/worker/stages/loadReporting.js`: `compareRisks` sorts by severity,
  then by the provider's raw `score`, and keeps `RISK_LIMIT = 10`. The
  scores are not comparable: ownership is `loc * topOwnerShare`
  (thousands), complexity is `complexityMax` (under 100), a dependency
  advisory is a count (about 1). Ownership wins every tie.
- `src/worker/report/providers.js` `ownershipRisks`: the only filter is
  bus factor 1, churn known and `loc > 0`. Fixtures, docs and tests
  qualify. Severity is `critical` at share >= 0.9 and loc >= 1000,
  whether or not the file ever changes.
- `untestedHotspotRisks` never returns more than `high`, so it cannot
  compete once ten `critical` rows exist.

## 3. Decisions
1. Ownership risks are raised only for source files: files that can
   have a test (`metric_file.has_test IS NOT NULL`, the `isSourceFile`
   rule of `src/worker/transform/testMapping.js`).
2. Ranking is by severity, then by the risk's position inside its own
   category, then by a fixed category priority. Raw scores are compared
   only inside one category.
3. At most `RISK_CATEGORY_CAP = 3` rows per category, relaxed only when
   the list would otherwise be shorter than `RISK_LIMIT`.
4. A single-owner file is `critical` only when it is also a top-50
   hotspot. An untested hotspot at rank 1 to 3 is `critical`.
5. No schema change. `report_risk` keeps its columns.

## 4. Functional Requirements
- **FR-220 Source-only ownership risks.** `ownershipRisks` skips files
  whose `has_test` is NULL (docs, config, data, generated, vendored) and
  test files.
- **FR-221 Fair ranking.** `rankRisks(risks, {limit, categoryCap})`
  replaces the sort and splice:
  1. Inside each category, order by severity, then score descending,
     then `targetRef`; the index is the risk's `position`.
  2. Order all risks by severity, then `position`, then
     `RISK_CATEGORY_PRIORITY` (`secret`, `security`, `dependency`,
     `quality`, `complexity`, `structure`, `ownership`), then
     `targetRef`.
  3. Walk that order, taking a risk unless its category already has
     `categoryCap` rows. If fewer than `limit` rows were taken, fill
     from the skipped risks in the same order.
- **FR-222 Severity calibration.**
  - Ownership: `critical` needs share >= 0.9, loc >= 1000 and a hotspot
    rank <= `OWNERSHIP_CRITICAL_HOTSPOT_RANK = 50`; otherwise the same
    file is `high`.
  - Untested hotspot: rank <= 3 `critical`, rank 4 to 10 `high`.

## 5. Non-Functional Requirements
- Ranking stays deterministic: the same inputs give the same ten rows in
  the same order.
- `WEIGHTS_VERSION` is not changed; no score formula changes here.

## 6. Data Model Impact
None.

## 7. Acceptance Criteria (epic)
- On pdfme at `edb3663` (exclusion `playground/`), Key Risks has no row
  whose target is a `.cmap` file, a `README.md` or a path `isTestPath`
  accepts.
- No category has more than three rows.
- The list contains at least one `dependency` risk, the `secret` risk
  and the untested-hotspot risk for `Designer/Canvas/index.tsx`.
- `npx vitest run` and `npm run build` pass.

## 8. Risks and Unknowns
- Epic 46 changes who counts as an owner. KRISK tickets must not depend
  on author names in fixtures beyond what the existing tests use.
- Report golden files (`tests/fixtures/report/golden/`) may list risks;
  update them in the ticket that changes the order.

## 9. Out of Scope
- Showing how many risks were not listed (needs a stored total).
- Any change to sub-scores (epic 50).

## 10. Tickets
| Ticket | Title | Depends on |
|---|---|---|
| KRISK-001 | Raise ownership risks only for source files | STRAC-006 |
| KRISK-002 | Rank key risks by position within category, with a category cap | KRISK-001 |
| KRISK-003 | Calibrate ownership and untested-hotspot severities | KRISK-002 |
| KRISK-004 | Describe the risk ranking in help and assumptions | KRISK-003 |
| KRISK-005 | Key risks closeout: pdfme check and code map | KRISK-004 |

## 11. Closeout (KRISK-005, 2026-11-29)

### 11.1 Method
- **Repository:** pdfme at `edb3663` (the audit commit), analysis exclusion
  `playground/` (the repo's own setting).
- **Before (audit):** the app's stored pdfme `insight.db`, analysed
  2026-11-28T03:44Z (pipeline run 1, online lookups on) with the code from
  before KRISK-001. Copied to `%TEMP%` and read with the new
  `scripts/risk-baseline.mjs` (read-only). It holds the same ten rows as
  the audit report (§2).
- **After:** the full registered pipeline of `ticket/KRISK-005` (master
  `145a7b4`: KRISK-001 to KRISK-004, plus AUTHID-004/005 and QFP-005),
  run headless into a throw-away userData folder at the **same commit**
  with the same exclusion and **online dependency lookups on**
  (`docs/ScratchPad/krisk-005-pdfme-check/analyse.mjs --online`; the
  deps_secrets stage gets the real OSV.dev and registry lookups through
  `withOnlineLookups`). Then the same script:
  `node scripts/risk-baseline.mjs <insight.db> --untested-hotspot packages/ui/src/components/Designer/Canvas/index.tsx`.
- **Checks** (`checkKeyRisks` in `scripts/risk-baseline.mjs`): no risk
  points at a `.cmap` file, a `README.md` or a path `isTestPath` accepts
  (for a secret the path in its title, for a security finding the path of
  its range); no category has more than `RISK_CATEGORY_CAP = 3` rows; the
  list has a `dependency` risk, a `secret` risk and the untested-hotspot
  risk for `Designer/Canvas/index.tsx`. Epic 51 has not removed the secret
  finding, so the secret risk is required.
- Raw output: `docs/ScratchPad/krisk-005-pdfme-check/before.json` and
  `after.json`.

### 11.2 Before: the audit list (pdfme `edb3663`)

| # | Severity | Category | Risk |
|---|---|---|---|
| 1 | critical | ownership | Single owner for `packages/pdf-lib/__tests__/core/embedders/data/SourceHanSerifJP-Regular.otf.cmap` |
| 2 | critical | ownership | Single owner for `packages/pdf-lib/src/core/crypto.ts` |
| 3 | critical | ownership | Single owner for `packages/jsx/src/__tests__/render.test.tsx` |
| 4 | critical | ownership | Single owner for `packages/schemas/src/text/lineBreak.ts` |
| 5 | critical | ownership | Single owner for `packages/jsx/src/render.ts` |
| 6 | critical | ownership | Single owner for `packages/pdf-lib/__tests__/core/embedders/data/Ubuntu-R.ttf.cmap` |
| 7 | critical | ownership | Single owner for `packages/pdf-lib/README.md` |
| 8 | critical | complexity | Complex code in `packages/ui/src/components/Designer/index.tsx` |
| 9 | critical | complexity | Complex code in `packages/ui/src/components/Designer/Canvas/index.tsx` |
| 10 | critical | complexity | Complex code in `packages/ui/src/components/Designer/RightSidebar/DetailView/index.tsx` |

### 11.3 After: the list of ten (pdfme `edb3663`)

| # | Severity | Category | Risk |
|---|---|---|---|
| 1 | critical | quality | Untested hotspot: `packages/ui/src/components/Designer/Canvas/index.tsx` |
| 2 | critical | complexity | Complex code in `packages/ui/src/components/Designer/index.tsx` |
| 3 | critical | ownership | Single owner for `packages/pdf-lib/src/core/crypto.ts` |
| 4 | critical | complexity | Complex code in `packages/ui/src/components/Designer/Canvas/index.tsx` |
| 5 | critical | ownership | Single owner for `packages/jsx/src/render.ts` |
| 6 | critical | complexity | Complex code in `packages/ui/src/components/Designer/RightSidebar/DetailView/index.tsx` |
| 7 | critical | ownership | Single owner for `packages/cli/src/diagnostics.ts` |
| 8 | high | secret | Possible secret (high entropy): `website/docusaurus.config.js:196` |
| 9 | high | dependency | Vulnerable dependency: `body-parser@1.20.8` |
| 10 | high | dependency | Vulnerable dependency: `joi@17.13.8` |

### 11.4 Before / after figures

| Check | Before | After |
|---|---|---|
| Rows | 10 | 10 |
| Severities | 10 critical | 7 critical, 3 high |
| Rows per category | ownership 7, complexity 3 | complexity 3, ownership 3, dependency 2, quality 1, secret 1 |
| Categories above 3 rows | ownership (7) | **none** |
| `.cmap` targets | 2 | **0** |
| `README.md` targets | 1 (`packages/pdf-lib/README.md`) | **0** |
| Targets `isTestPath` accepts | 3 (two `.cmap` fixtures under `__tests__/`, `render.test.tsx`) | **0** |
| Dependency risks | 0 (`body-parser`, `joi` detected, not listed) | **2** (`body-parser`, `joi`, both high) |
| Secret risk | 0 (detected, not listed) | **1** (`website/docusaurus.config.js:196`) |
| Untested hotspot `Designer/Canvas/index.tsx` | not listed | **rank 1**, critical |
| `checkKeyRisks` | FAIL | **pass** |

Every epic 45 acceptance criterion on pdfme holds (§7). Why the list
changed, by rule:
- FR-220: the `.cmap` fixtures, `README.md` and `render.test.tsx` raise no
  ownership risk (`has_test` NULL or a test file).
- FR-222: `Canvas/index.tsx` is hotspot rank 2 and untested, so its risk is
  critical. Single-owner files outside the top 50 hotspots drop to high
  (`lineBreak.ts`, hotspot rank 148, leaves the list); `crypto.ts` (rank
  27), `render.ts` (7) and `diagnostics.ts` (9) stay critical.
- FR-221: three complexity and three ownership rows fill the critical part
  of the list to the cap. Among the high risks, position 0 in a category
  comes first (the secret, then `body-parser`, by category priority), then
  position 1, where `joi` (dependency) wins over the other untested hotspots
  (quality) by category priority.

### 11.5 Deviation and follow-up
- The dependency rows depend on OSV.dev answering. Two earlier after
  runs into fresh folders came back with packages not checked (first all
  of them, then 717 of 1,643), and neither listed a dependency risk. Run
  again into the same folder, only the 645 stale packages were looked up,
  every package was checked, and the list above came out. The ranking is
  correct for the data it gets. When lookups fail, the Dependencies screen
  shows the packages as not checked. Making Key Risks say that advisories
  were not checked would be a separate ticket.
- Full suite (`npx vitest run`, 2026-11-29): 23 tests in 18 files fail.
  17 of those files fail the same way at clean `145a7b4` without this
  ticket's changes (e.g. `languageByExtension`, `importEdges.ruby`,
  `smells`, `extractBlame`, `preloadBridge`, `maskedColumns`, the `spikes`
  tests). The 18th, `qualityQueries.duplication.test.js`, passes when run on
  its own (it fails only under full-suite load). None of them involves Key
  Risks, the code map or `scripts/risk-baseline.mjs`. `npm run build`
  passes.
- The running app was not driven for this closeout. The check reads
  `report_risk`, the table the Overview's Key Risks list shows
  (`getReportRisks`).

### 11.6 Help, assumptions and code map
- Checked against the behaviour above, no change needed: KRISK-004
  already describes the ranking in `src/shared/help/metrics.json` (Key
  risk severity), the `key risks` area that `assumptionsGenerator.js`
  generates into `src/shared/help/assumptions.json` (the
  `node scripts/generate-assumptions.mjs --check` run reports it up to
  date), and `src/main/help/screenContext.js` (the Overview context
  starts its Key risks block with `keyRisksRuleText()`).
  `assumptions.manual.json` has no Key Risks entry. Its ownership
  entry (`health.ownership`) is about the sub-score, which epic 45 did
  not change.
- Code map regenerated (`docs/Code Map/`, all three files together):
  `rankRisks` and the severity calibration in the worker-pipeline node,
  ownership over human identities in the worker-transform node, the new
  shared-lib → worker-pipeline import (`assumptionsGenerator.js` reads
  the ranking constants), the load_reporting step in the analysis flow,
  and test mappings for the new tests.
- Tests: `tests/unit/scripts/riskBaseline.test.js`.
