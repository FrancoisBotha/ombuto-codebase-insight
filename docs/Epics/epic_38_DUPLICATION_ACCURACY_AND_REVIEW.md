# Epic 38: Code Quality Signal Accuracy and Review

Status: TICKETS
Owner: human
Created: 2026-11-23
Last Updated: 2026-11-26
Depends On: epic_07_CODE_QUALITY, epic_24_CODE_QUALITY_LOAD_PERFORMANCE

---

## 1. Purpose
Make Code Quality's Duplication findings trustworthy and reviewable. The
current detector finds structural candidates, but the screen presents them
as exact or renamed copies with a percentage that cannot establish either.
Overlapping candidate ranges can also inflate clone groups, while the
high-frequency shortcut can miss valid repetitions.

Also drop the undocumented-exports metric. An exported symbol without a doc
comment is not inherently a maintenance problem: names, types, usage and
repository conventions may already explain it. Code Quality metrics must be
useful, not frivolous, so the metric is removed rather than kept as an
optional inventory (decision 2026-11-26, ticket DUPACC-008).

This epic records a source audit and executable probes performed on
2026-11-23. The user's referenced "Pasted text #12 +32 lines" was not
available in the conversation; these findings are independent of that
example. Obtain that example for the regression corpus when available.
No production behavior was changed during this audit.

**Working increment:** A user opens Duplication, sees verified groups with
clearly defined match types and matched sizes, opens two instances side by
side at the analysed revision, and understands which tokens differ and why
the group was reported. Missing source is shown as unavailable evidence.

## 2. User Story
As a developer reviewing code quality,
I want accurate clone groups with visible evidence and appropriately weighted
signals, so that I can focus on useful improvements without pressure to add
doc comments to every export.

## 3. Audit Findings

### P1: "Exact / 100%" does not establish equality
`src/main/queries/qualityQueries.js` uses `codeTokens`, which blanks string
contents through `maskSource`, and `tokenSimilarity`, which compares token
multisets without preserving order. `getDuplication` assigns `exact` whenever
this score is 100. Direct calls to these production helpers returned:

| Inputs (JavaScript) | Observed similarity | Problem |
|---|---|---|
| `a = b;` versus `b = a;` | 100 | Token order and behavior differ |
| `send("allow");` versus `send("deny");` | 100 | Literal values differ |
| Two empty token lists | 100 | Missing evidence can look identical |

The first two are scoring-layer reproductions, not claims that these short
snippets alone pass the detector's minimum size. `tokensOf` returns an empty
list for missing content, so a stored group with all source missing is also
classified exact. Similarity is measured against the first path-sorted
instance, not all pairs. The help text incorrectly promises identical code
for Exact and a renamed copy for Near.

### P1: Overlap chaining can combine different shared regions
`src/worker/transform/duplication.js` joins same-file regions with at least
50% overlap of the shorter region, then collapses connected components.
Using synthetic fingerprint rows with `(path, hash, start, end)`:

```
(a, 1, 1, 10), (b, 1, 1, 10),
(b, 2, 6, 15), (c, 2, 1, 10)
```

`clusterFingerprints` returns one group with three instances: a:1-10,
b:1-15, c:1-10, and `lineCount: 15`. There is no fingerprint shared by a
and c in this input. This proves the grouping invariant is too weak; it
does not measure how often real repositories exhibit the issue.
`mergeMatches` also works in line coordinates, without proving a consistent
token alignment. The largest instance's span is presented as group size.

### P1: Frequent fingerprints can lose all same-file matches
Above `MAX_PAIRED_OCCURRENCES = 64`, only consecutive occurrences are
paired. Overlapping same-file pairs are discarded. Supplying 65 windows
with hash 1 in file a, at ranges `[i + 1, i + 6]` for i = 0..64,
returns zero groups, although non-overlapping pairs exist. The documented
claim that identical regions still join through union-find is not valid
for this input. Preserve bounded work without silently dropping this case.

### P2: Candidate normalization hides meaningful structure
`src/worker/parse/fingerprints.js` converts every identifier to `$id`, every
literal to `$lit`, drops commas and semicolons, and treats literal nodes as
whole tokens. This is suitable for candidate discovery, not proof of a
consistent rename. Interpolated string expressions can be hidden with their
parent literal. A single numeric hash is accepted without sequence
verification. Hash collision is a risk identified by inspection, not a
collision observed in this audit. Fingerprints have line ranges but no token
offsets; candidates are grouped without a language partition.

### P2: Size and review affordances overstate the evidence
Filtering uses the longest physical span (minimum six lines); formatting,
comments and blank lines can affect acceptance. Display token counts use a
different tokenizer from detection. The UI provides file links and a single
score, without an aligned comparison or an explanation of normalization.
`getQualityStats` unions instance spans for the numerator but restricts the
denominator with `SOURCE_LANGUAGES`; the detector's eligibility is separately
defined. Scope mismatch needs a fixture before claiming an observed bad
percentage. Ranking by longest span times copies also exaggerates uneven
groups.

## 4. Scope and Functional Requirements
This extends FR-042, FR-043 and FR-047 and protects FR-048 consumers.

1. **Verified classification.** Define Exact as equal ordered source-token
   sequences preserving identifiers, operators and literal values, ignoring
   comments and insignificant whitespace. Explain this definition in the UI.
   Structural matches must retain executable syntax, including interpolation
   expressions; define and test identifier renaming consistency. Do not call
   a match semantically equivalent. Separate changed literals from exact
   matches. Missing content produces an unknown/unavailable state, never 100%.
2. **Candidate verification.** Retain indexed fingerprints for discovery.
   Verify candidates using ordered tokens and compatible language/grammar
   rules before storing accepted groups. Store token offsets and exact source
   spans so line boundaries cannot invent matching code. Detect and reject
   hash-only false matches with a controlled collision fixture.
3. **Coherent groups.** Every member must match the group's explicitly
   identified common token region. Split partial-overlap chains into separate
   groups unless a verified common core meets the minimum size. Preserve
   pair evidence; do not treat transitive overlap as equivalence. Display
   shared token size separately from each instance's physical line span.
4. **Bounded frequent-match handling.** Replace adjacent-only pairing with
   an approach that retains non-overlapping occurrences. Test thresholds at
   63, 64 and 65 occurrences and thousands of repeated windows. If an explicit
   resource budget truncates discovery, return a visible incomplete-analysis
   state and counters rather than a clean zero-result claim.
5. **Consistent measurements.** Use a shared eligibility policy for detection,
   duplicated-line numerator and denominator. Count unique covered lines per
   path, excluding unverified span extensions. Use matched-token thresholds
   for eligibility; physical line spans are display information. Expose the
   definition of the percentage and whether tests are included. Rank by
   verified duplicated size, with deterministic ties.
6. **Evidence review.** Add an instance selector and side-by-side comparison
   using stored source from the analysed commit, highlighting matched regions,
   changed identifiers and changed literals. Keep jump-to-file navigation.
   Explain match type, thresholds and unavailable evidence. Retire the current
   Dice percentage, or explicitly label it as token overlap and never use it
   to decide Exact. Show returned/total counts and any query cap honestly.
7. **Undocumented exports are removed** (decision 2026-11-26, DUPACC-008). The
   metric is dropped end to end and the optional inventory is not kept. The
   superseded plan follows for history: Remove their contribution
   to the default quality score and Docs & TODOs finding-count badge. Remove
   the undocumented-export subtitle from the headline TODO metric. Retain the
   underlying inventory in a collapsed, explicitly informational section for
   users who want it; it must not use warning/severity styling or imply that
   every export needs documentation. Default report summaries and help context
   must not promote this count as a quality concern. Keep TODO handling unchanged
   in this ticket. Verify that varying only the undocumented-export count cannot
   alter the quality score or overall health score. Explain changed historical
   scoring when comparing analyses across this policy change.

Out of scope: automatic refactoring, AI adjudication, general semantic clone
detection, and changes to other Code Quality detectors beyond undocumented-export
presentation and scoring. Suppressions and
repository-specific tuning can follow after the default detector is validated.

## 5. Non-Functional Requirements
- Preserve indexed discovery and NFR-012/NFR-006 analysis budgets. Avoid
  all-file pairwise comparison and unbounded quadratic frequent-hash work.
- Preserve Epic 24's progressive loading, source reuse and bounded rendering.
  Perform expensive verification in the worker, not synchronously on view open.
- Record runtime, peak memory, candidate/verified counts and any truncation
  on a 100k-line fixture and representative repositories. Compare against the
  current implementation on the same machine; report accuracy and cost together.
- Results must be deterministic under input permutation. IDs must not imply
  stability across analyses unless a stable identity is explicitly introduced.

## 6. UI/UX Notes
Use match type as descriptive information, not automatic severity. Repeated
test setup or intentionally parallel implementations can be valid findings
without deserving extraction. Show the comparison before recommending action.
Update `src/shared/help/screens/quality.md` and help-screen context to use the
same definitions as the detector and query contract.

Undocumented-export inspection found an actual score penalty, not just visual
noise: `src/shared/report/healthScore.js` computes the `docs_todo` component
from `(todos + undocumentedExports) / sourceFiles`. `qualityQueries.js` adds
undocumented exports to the Docs & TODOs count; `qualityModel.js` displays them
under the TODO headline. Reports also surface the count. Remove this default
emphasis consistently across these consumers, while preserving optional access
to the inventory. Documentation of public APIs can matter, but the current
export-wide heuristic does not establish that need.

## 7. Data Model Impact
Review `raw_fingerprint`, `metric_duplication_cluster` and
`metric_duplication_instance` for token offsets, verified match type, shared
region size, algorithm version and completeness metadata. Persist sufficient
evidence to avoid retokenizing whole groups on each query. Specify schema
migration plus extractor/transform invalidation: old metrics must not silently
inherit new meanings. Reanalysis refreshes query caches and downstream reports.
Select the concrete storage design during the first implementation ticket.

## 8. Integration Impact
Trace parser, transform, query/IPC, quality view model, Code Quality view,
help, quality scores and report consumers. Audit historical comparisons when
the algorithm version changes; show a comparability boundary where needed.
Use the code map and direct source reads to identify all affected consumers.

## 9. Acceptance Criteria
- [ ] Changed string values and reordered statements never receive Exact;
      whitespace/comment-only differences can receive Exact under its definition.
- [ ] Missing source renders unavailable evidence, not an exact match.
- [ ] A-B/B-C overlap does not produce a claimed three-copy region without
      verified common tokens in all three instances.
- [ ] Frequent same-file repetitions retain eligible non-overlapping matches
      across the 64-occurrence boundary, or explicitly report incompleteness.
- [ ] Fixtures cover consistent/inconsistent renaming, interpolated expressions,
      hash collisions, same-file copies, shared blobs at different paths,
      formatting changes, long comments, excluded paths and mixed languages.
- [ ] Numerator and denominator use identical scope; overlapping matches are
      counted once per path; percentages stay in range without clamping defects.
- [ ] Comparison uses the analysed revision even after working-tree edits.
- [ ] UI, help, reports and cached data agree on match type and size semantics.
- [ ] The undocumented-exports metric is removed: it does not affect quality or
      health scores, and it does not appear on the Code Quality screen, in
      reports, in help or in AI context (DUPACC-008).
- [ ] Existing focused suites and new regression tests pass; benchmark results
      and a manually reviewed sample of true/false findings are recorded.
- [ ] Build and end-to-end review pass; closeout refreshes the code map.

## 10. Risks and Unknowns
The audit establishes implementation defects, not a repository-wide false
positive rate. Review labelled samples before setting new defaults. Stricter
verification may reduce recall; measure missed known clones as well as false
positives. Grammar-specific token handling needs language fixtures. Preserve
analysis performance and clarify how old snapshots are upgraded or invalidated.
The original pasted example remains unavailable for confirmation.

## 11. Dependencies
- Epic 7 supplies extraction, clustering, queries and quality consumers.
- Epic 24 supplies the performance behavior this work must preserve.

## 12. References and Audit Validation
- `src/worker/parse/fingerprints.js`: normalization and fingerprint windows.
- `src/worker/transform/duplication.js`: pairing, merging and clustering.
- `src/main/queries/qualityQueries.js`: similarity, classification and statistics.
- `src/renderer/lib/qualityModel.js`: Exact/Near presentation and sizes.
- `src/shared/help/screens/quality.md`: user-facing meaning of the findings.
- `docs/Epics/epic_07_CODE_QUALITY.md` and
  `docs/Epics/epic_24_CODE_QUALITY_LOAD_PERFORMANCE.md`.

Audit command: `npx vitest run tests/unit/worker/transform/duplication.test.js
tests/unit/worker/transform/duplication.perf.test.js
tests/unit/main/queries/qualityQueries.duplication.test.js
tests/unit/renderer/qualityModel.test.js` (one shell command).
Result: **4 files, 38 tests passed** on 2026-11-23. The direct production-helper
probes above expose gaps beyond that passing suite; no full UI audit or
production-database benchmark was performed.

## 13. Implementation Notes and Suggested Tickets
1. **DUPACC-001: Contracts and regression corpus.** Turn the audit probes into
   failing regression cases, define exact/structural semantics and shared-region
   invariants, review sample findings, and choose storage/versioning changes.
2. **DUPACC-002: Verified token evidence.** Preserve token/source positions,
   handle interpolation, verify candidate sequences and implement invalidation.
   Depends on 001.
3. **DUPACC-003: Coherent and bounded clustering.** Fix overlap chaining and
   frequent same-file pairing, with deterministic outputs and completeness
   reporting. Depends on 002.
4. **DUPACC-004: Truthful queries and metrics.** Replace Exact classification,
   handle missing source, unify scope and sizes, update downstream consumers
   and caches. Depends on 003.
5. **DUPACC-005: Comparison and explanations.** Deliver revision-correct paired
   review, meaningful labels, count/cap messaging and updated help. Depends on 004.
6. **DUPACC-006: Accuracy, performance and closeout.** Review labelled results,
   run regression/build/end-to-end checks and benchmarks, record tradeoffs,
   and regenerate `codemap.html`, `codemap.json`, `codemap.lock` together.
   Depends on 005 and 007.
7. **DUPACC-008: Drop undocumented exports** (created as 008 because DUPACC-007
   is now the comparison ticket). Superseded plan: Remove the default score
   penalty and headline/badge counts; collapse the optional inventory and align
   reports/help. Add score-invariance and presentation regression checks, and
   document historical-score comparability. This can ship independently of the
   duplication changes.

These are suggested ticket boundaries, not created backlog records. Before
editing a module, consult `docs/Code Map/codemap.json` for callers, affected
consumers and tests; fill gaps with direct reads and record them in ticket notes.
Do not regenerate the code map inside intermediate feature tickets.
