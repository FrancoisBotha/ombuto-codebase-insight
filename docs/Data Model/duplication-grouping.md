# Duplication grouping: coherent groups around verified common token regions (DUPACC-004)

Algorithm ID: `duplication-v2` (DUPHL-001 adds invariant 7; the evidence
contract is the one in `duplication-evidence.md`). Results stored by
`duplication-v1` read as `reanalysis_required`. Code: `src/worker/transform/groupDuplication.js`
(grouping), `src/worker/transform/duplication.js` (load and envelope) and
`src/worker/transform/persistDuplication.js` (storage).

## Invariants

1. **Every group has one explicit common region.** A group is an anchor
   instance (its first instance in path/token order) and members whose
   half-open token ranges have the same length, `shared_tokens`. Each member
   is verified directly against the anchor with `verifyCandidate` on stored
   tokens. A member that fails is dropped and counted (`droppedMemberCount`).
   Each persisted `metric_duplication_evidence` row is one such anchor/member
   pair: match kind, identifier map and literal changes. The group also
   reports how many verified pair regions supported it (`supportingPairCount`).
2. **Transitive overlap merges nothing.** Verified window pairs merge into
   *pair regions* only when they have the same instance pair and the same
   token displacement. Each extension is verified again over the whole region,
   so one bijective identifier map holds across it. Boundary refinement then
   projects every region boundary through every region covering it, until no
   new cuts appear. This splits regions into elementary segments that
   correspond one-to-one across the instances. Segments that verified regions
   join form components. Consecutive components with the same members
   coalesce. A component of at least `MIN_MATCHED_TOKENS` (50) tokens is a
   *core group*. If part of a pair region falls in a component below the
   minimum, the whole pair region stays its own two-instance group. For the
   audit's A-B/B-C chain this gives separate A-B and B-C groups, unless the
   region common to all three has at least 50 verified tokens. In that case
   the common region is a three-instance group, and any longer pair region
   whose remainder is below the minimum stays a separate pair group.
3. **Exact spans.** Instances carry token ranges and UTF-16 source offsets
   taken from their first and last tokens. Code that shares a physical line
   but falls outside the token range is never part of the evidence. A
   same-file region may not overlap its own copy.
4. **Size and eligibility.** Eligibility and ranking use the shared
   matched-token size only. `start_line`/`end_line` and `line_count` (the
   longest instance's physical span) are display information. Comments, blank
   lines and reformatting can widen a span, but they cannot add matched
   tokens.
5. **Instances and determinism.** Same-file non-overlapping copies are kept,
   including copies on one physical line. A blob shared by two paths gives one
   instance per path. Every map is visited in sorted order. Groups rank by
   `duplicatedTokens` (shared tokens × (instances − 1)), then shared tokens,
   then instance positions. Any permutation of the input gives identical
   groups, ids, evidence and ranking inputs.
6. **IDs are analysis-local.** `cluster_id` is the rank within one analysis
   of one commit. No stable identity is implemented, so ids must not be
   compared across analyses or commits.
7. **Periodic self-matches are not duplication (DUPHL-001, epic 49 FR-239).**
   A row-shaped table matches itself at every multiple of its row length.
   After verification and before pair regions are formed, the verified
   same-file pairs of each path are merged into maximal contiguous token
   regions (their sides overlap or touch). A region that holds pairs (both
   sides inside it) at `PERIODIC_MIN_DISPLACEMENTS` (3) or more distinct
   token displacements is periodic, and every same-file pair inside it is
   discarded (`periodicPairCount`). Code pasted twice has one displacement.
   Copies pasted far apart never form one region. Both stay reported.
   Cross-file pairs that touch a periodic region are kept. After ranking,
   of the groups whose instances all lie in one file over the same merged
   line coverage, only the highest-ranked is kept (`duplicateCoverageCount`).
8. **Declarative matches and import/export lists (DUPHL-002, epic 49
   FR-240).** Each token is classified from the grammar ancestry already
   stored in `raw_duplication_syntax` (no schema change), read from the
   innermost node outwards through a per-language node-kind table
   (`src/worker/transform/declarativeTokens.js`). A token is *import* inside
   an import statement or an export specifier list / re-export, and
   *declarative* inside an object or array literal, an enum body, a type
   alias, an interface or type-literal body, unless a function, method or
   lambda (or its body) nested within them is met first. A language without
   an entry has no declarative tokens. A pair region (and again a group's
   common region) made entirely of import tokens is discarded in one file or
   across files (`importExportPairCount`). A same-file one whose import plus
   declarative tokens are at least `DECLARATIVE_SHARE` (0.9) of its tokens is
   discarded (`declarativePairCount`). Cross-file declarative matches (the
   same config object in two files) are kept with their match kind.

## Eligibility and completeness

`loadDuplicationAnalysis` admits only paths in the contract's eligible
languages that are not generated or vendored. Parsed grammars outside that set
(SQL, YAML) therefore never reach verification, so they cannot leave every
analysis permanently incomplete. `metric_duplication_analysis` is written on
every run, even when no group survives. It records `algorithm_version`,
`status`, `reason`, the candidate/verified/skipped counters and
`eligible_files`/`eligible_lines`. In this ticket `eligible_lines` is the
physical line count of the eligible files. The query ticket defines the
coverage denominator. The status is `incomplete` when one of these happens:

| reason | cause |
|---|---|
| `candidate_budget` | discovery omitted eligible pairs (DUPACC-003) |
| `unavailable_evidence` | a candidate had no verifiable tokens (legacy rows, missing source, grammar mismatch) |
| `grouping_budget` | refinement exceeded `GROUPING_BUDGET.maxRefinementCuts` (200,000). No core is claimed; verified pair regions are returned as pair groups |

## Storage (schema 41)

- `metric_duplication_cluster.shared_tokens` stores the common-region size.
  `line_count` stays as display information.
- `metric_duplication_instance.start_offset` and `end_offset` store exact
  source offsets beside `start_token`/`end_token`. The key includes
  `start_token`.
- Migration 40 → 41 drops the derived group tables and rebuilds them from
  `Schema.ddl`. Old groups have no verified common region, so they are never
  promoted; reanalysis repopulates them.

## Measurements (2026-11-26, Node 24.22.3, Windows 11, same machine)

- `tests/unit/worker/transform/duplication.perf.test.js`: a 100k-line
  synthetic repository (2,000 files, 50,000 positioned windows, 200 copies
  of 20 templates). It returned 20 groups of 10 instances with 400 shared
  tokens each. Load, verify and group took 1,146 ms; the whole Transform
  stage took 1,736 ms. The budget is 15,000 ms.
- `node scripts/duplication-grouping-review.mjs src tests/fixtures/duplication`
  (this checkout) parsed 551 files in 4.6 s. The script reported 61,083
  windows and 31,440 candidate pairs. Of these, 18,669 verified and 12,771
  were rejected. Grouping produced 1,332 pair regions, 159 core groups,
  1,119 pair groups and 1,277 groups in total. Grouping took 487 ms, with
  4,198 refinement cuts. The analysis is `incomplete` with reason
  `candidate_budget`, because discovery skipped 118,177 eligible pairs. The
  reason is reported, not hidden.

Not measured here: a full-pipeline run on representative repositories and a
comparison of the old and new detectors on the same database. Section 10
assigns those to the test and closeout phases.

## Labelled review sample

Labels are manual, from reading the source at the reported spans. The sample
is the top 12 groups by rank plus every 97th group from rank 41 (13 groups).
Here *true* means real duplicated code that someone might consider for
extraction. *Noise* means the verified match is correct under the contract
but not useful as a finding.

| rank | tokens × copies | kind | where | label |
|---|---|---|---|---|
| 1 | 58 × 8 | changed_literal | `open*Store` ElectronStore preamble (8 settings stores) | true |
| 2 | 79 × 5 | exact | `*Graph.js` stream-consumption loop (ai) | true |
| 3 | 157 × 3 | changed_literal | `aiDiagramIpc` / `helpAskIpc` / `reportNarrativeIpc` | true |
| 4 | 72 × 5 | structural | `*Graph.js` `run*` event wrapper | true |
| 5 | 54 × 6 | structural | `insightData.js` bridge-call wrappers (same file) | true |
| 6–8 | 246–264 × 2 | changed_literal | `renderer/mock/harborApi.js` data rows at several alignments | noise (data table) |
| 9 | 243 × 2 | changed_literal | `statusAssignments/csharp.js` vs `javascript.js` | true (parallel implementation) |
| 10 | 80 × 4 | exact | copied `redact` helper in four AI IPC modules | true |
| 11 | 60 × 5 | exact/changed_literal | `parse/languages/*.js` `booleanOperator` rule and neighbours | true |
| 12 | 118 × 3 | exact/changed_literal | fixture base/exact/renamed (known clone) | true |
| 41 | 158 × 2 | exact | `aiDiagramIpc` vs `helpAskIpc` | true |
| 138 | 128 × 2 | changed_literal | `entryPointsStore` vs `ownershipRisksStore` | true |
| 235 | 101 × 2 | structural | `askGraph` vs `helpGraph` | true |
| 332 | 84 × 2 | structural | `askGraph` vs `helpGraph` at a second alignment | noise (shifted repetition of 235) |
| 429 | 75 × 2 | changed_literal | `reportSettingsStore` vs `analysisStagesStore` | true |
| 526 | 69 × 2 | changed_literal | `main.js` import block vs import block | false (imports) |
| 623 | 66 × 2 | changed_literal | `harborApi.js` mock data rows | noise (data table) |
| 720 | 66 × 2 | changed_literal | `db.prepare('…')` statement maps, different SQL | noise (prepared-statement table) |
| 817 | 61 × 2 | changed_literal | `settingsStore.js` setter/getter pairs | true (boilerplate) |
| 914 | 58 × 2 | changed_literal | object-literal option tables | false (data table) |
| 1011 | 56 × 2 | changed_literal | route parser module headers (imports + constants) | false (imports) |
| 1108 | 53 × 2 | exact | copied `sha256`/`displayName` helpers | true (small) |
| 1205 | 51 × 2 | changed_literal | import blocks | false (imports) |

Sample result (25 groups): 15 true, 4 false and 6 noise (ranks 6–8 count as three).
Across all 1,277 groups a line-shape heuristic flags 96 groups as import-only
and 78 as literal-table-only. These are candidates for a follow-up rule, not
adjudicated counts. No sampled group claimed a region that was not common to
all of its instances. No sampled group extended past its matched tokens.

## Missed known clones

Each case was probed with the production parser and grouping (the probe
script is the same in-memory path as the review script):

| case | expected | result |
|---|---|---|
| fixture base / exact / renamed | one three-way group | **found** (118 tokens) |
| same file content at two paths (shared blob) | one group per pair of paths | **found** (unit test) |
| same function `export`ed in one file, not in the other | match | **missed** |
| function body vs the same body as a class `static` method | match | **missed** |
| top-level function vs the same function nested in another | match | **missed** |
| two statements swapped | no Exact across the swap | correct: only the unswapped suffix (118 tokens) groups |

The three misses come from the DUPACC-002 verifier rule that requires equal
grammar ancestry from the root (`raw_duplication_syntax`). Copies under
different enclosing syntax are rejected. This is documented as conservative
in `duplication-evidence.md`. Relaxing it to ancestry relative to the region
is a verifier change for a follow-up ticket. Grouping does not cause the
misses.
