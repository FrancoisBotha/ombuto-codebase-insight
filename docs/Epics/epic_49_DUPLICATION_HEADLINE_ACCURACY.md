# Epic 49: Duplication Headline Accuracy

Status: TICKETS
Owner: human
Created: 2026-11-28
Last Updated: 2026-11-28
Depends On: epic_38_DUPLICATION_ACCURACY_AND_REVIEW, epic_07_CODE_QUALITY

---

## 1. Purpose
Epic 38 made each duplication group verifiable and honestly labelled.
The total is still not a number a user can quote. On pdfme most
"duplicated" lines are data tables matched against themselves, the run
was incomplete, and the user is shown an internal reason code. This
epic fixes the total and the way an incomplete run is presented.

**Working increment:** A user analyses pdfme. The page-size table, the
operator-name enum and the per-language string tables are not listed as
duplication. The form-field clones in `packages/pdf-lib/src/api/form/`
are still the first group. If the analysis is incomplete, the headline
says "at least N%" and explains why in plain words.

## 2. Audit Findings (pdfme, commit `edb3663`)
- "1,829 clusters, 3,730 instances, 9,881 of 64,967 lines (15%)…
  incomplete analysis (candidate_budget)".
- `metric_duplication_analysis`: 37,767 candidates, 24,690 verified,
  2,012,967 skipped.
- 1,293 of 1,829 clusters have all instances in one file.
- Repeating tables produce many clusters over one region. In
  `packages/pdf-lib/src/api/sizes.ts`, lines 3-26 are paired with
  27-50, 28-51, 26-48 and 29-51 as four clusters. The same happens in
  `core/crypto.ts` (lines 456-495).
- Files with the most duplicated lines: `common/src/schema.ts`,
  `pdf-lib/src/types/fontkit.ts` (type declarations),
  `core/operators/PDFOperatorNames.ts` (an enum), `api/sizes.ts`,
  `utils/pdfDocEncoding.ts`, `ui/src/i18n.ts` (string tables, 12 and 13
  instance clusters labelled "changed literals") and
  `pdf-lib/src/core/index.ts` (an export barrel).
- The real finding is ranked first: about 200 lines shared by
  `PDFDropdown.ts`, `PDFOptionList.ts` and `PDFTextField.ts`.

### Root causes (code)
- `src/worker/transform/groupDuplication.js`: `sameFileOverlap` rejects
  a pair whose two sides overlap, but a row-shaped table matches itself
  at every multiple of its row length, and each displacement becomes
  its own cluster.
- `src/shared/duplication/contract.js` `eligibleFile` has no notion of
  declarative content.
- `src/worker/transform/duplication.js` `discoverCandidates`: a hash
  bucket over `maxCandidatesPerHash` keeps its first members, so
  table rows crowd out cross-file matches and exhaust `maxCandidates`.
- `src/shared/report/duplicationText.js` prints the raw reason; only
  the renderer (`src/renderer/lib/duplicationReview.js`) has friendly
  text.

## 3. Decisions
1. **Periodic self-matches are not duplication.** When one file
   matches itself at three or more distinct displacements over the same
   region, the region is a repeating structure. Its same-file pairs
   are dropped.
2. **Same-file declarative matches are not duplication.** A same-file
   pair whose matched tokens are at least 90% declarative (object,
   array, enum, type and interface bodies; import and export lists) is
   dropped. Cross-file declarative matches stay and keep their label.
3. **Import and export lists never count**, in one file or across
   files.
4. The candidate budget prefers cross-file members.
5. An incomplete run is still scored, and is presented as a lower
   bound with a plain-language reason from one shared table.
6. The algorithm version becomes `duplication-v2`. No schema change.

## 4. Functional Requirements
- **FR-239 Periodic regions.** Before clusters are formed, same-file
  verified pairs are grouped by path. A maximal region covered by
  pairs at >= `PERIODIC_MIN_DISPLACEMENTS = 3` distinct token
  displacements is periodic; every same-file pair lying inside it is
  discarded. Cross-file pairs that touch the region are unaffected.
- **FR-240 Declarative matches.** Using the per-token syntax rows the
  verifier already writes (`raw_duplication_syntax`), each verified
  pair gets a declarative share. Same-file pairs at or above
  `DECLARATIVE_SHARE = 0.9` are discarded. Any pair that is entirely
  import or export specifiers is discarded.
- **FR-241 Budget order.** In a hash bucket larger than
  `maxCandidatesPerHash`, members from distinct files are kept before
  further members of a file already represented.
- **FR-242 Incomplete presentation.** `REASON_TEXT` in
  `duplicationText.js` covers `candidate_budget` and
  `grouping_budget`. Reports, the risk detail, the Code Quality tile
  and the AI and help contexts say "at least N%" and give the sentence,
  with "X of Y candidate matches checked". The quality sub-score detail
  carries `duplication.lower_bound = true`.

## 5. Non-Functional Requirements
- The duplication stage must not be slower than before on this
  repository; `tests/unit/worker/transform/duplication.perf.test.js`
  keeps passing.
- Epic 38's guarantees hold: every reported pair is verified on
  ordered source tokens and carries its match kind.

## 6. Data Model Impact
None. `DUPLICATION_VERSION` changes to `duplication-v2`, so stored
`duplication-v1` results read as "re-analysis required" through the
existing mechanism.

## 7. Acceptance Criteria (epic)
- On pdfme, no cluster has all its instances inside
  `packages/pdf-lib/src/api/sizes.ts`,
  `packages/pdf-lib/src/core/operators/PDFOperatorNames.ts` or
  `packages/ui/src/i18n.ts`.
- No two clusters consist of same-file instances covering the same
  lines.
- The first-ranked group still contains `PDFDropdown.ts` and
  `PDFOptionList.ts`.
- `scripts/duplication-baseline.mjs` before and after counts are
  recorded in this file; cluster count and duplicated share both fall.
- No user-facing string contains `candidate_budget` or
  `grouping_budget`.
- The full suite and `npm run build` pass.

## 8. Risks and Unknowns
- Hand-written repeated logic in one file (the same ten lines three
  times) must stay reported. The periodic rule needs three
  displacements over one contiguous region, and the declarative rule
  needs 90% declarative tokens; tests must cover a non-declarative
  thrice-repeated block that is kept.
- The meaning of `raw_duplication_syntax` rows must be read from
  `verifyDuplication.js` and Schema.ddl before DUPHL-002 is designed in
  detail; if a token's enclosing node kind is not stored, the ticket
  extends the verifier to record it and updates Schema.ddl in the same
  ticket.

## 9. Out of Scope
- Per-repository duplication suppressions.
- Raising the budgets.

## 10. Tickets
| Ticket | Title | Depends on |
|---|---|---|
| DUPHL-001 | Drop periodic same-file self-matches | – |
| DUPHL-002 | Drop same-file declarative matches and import/export lists | DUPHL-001 |
| DUPHL-003 | Spend the candidate budget on distinct files first | DUPHL-002 |
| DUPHL-004 | Present incomplete duplication as a lower bound (backend) | DUPHL-003, DEPCK-004 |
| DUPHL-005 | Lower-bound wording on the Code Quality screen (frontend) | DUPHL-004 |
| DUPHL-006 | Duplication closeout: baselines on pdfme and this repo, code map | DUPHL-005 |
