# Bounded discovery (DUPACC-003)

`discoverCandidates(rows, options)` returns `{candidates, discovery}`. Each pair
contains `{hash, anchor, member}` with the original blob, language, version,
token offsets and line ranges for the verification/grouping consumer.
`analyzeFingerprints` and `loadDuplicationAnalysis` add legacy `clusters` to
that envelope. Empty inputs also return the complete envelope. Transform
progress carries `duplicationDiscovery` and labels truncated discovery.
The compatibility functions `clusterFingerprints` and `loadDuplication` still
return arrays; consumers needing completeness must use the envelope APIs.

Discovery partitions by hash, language, algorithm version and coordinate kind,
sorts partitions and occurrences deterministically, and deduplicates identical
occurrences. A binary search finds each occurrence's first non-overlapping
successor, skipping arbitrarily long overlapping runs. Subsequent occurrences
in that partition are eligible, including other paths. Token ranges are
half-open; legacy line ranges are inclusive. Different token windows sharing
one physical line remain distinct. No file-pair scan is performed.

Defaults are 50,000 emitted pairs per analysis and 2,048 per partition. Both
budgets accept non-negative safe integers, including zero. Sorting/indexing
costs O(W log W), emitting pairs O(B), and storage O(W + B), where W is input
windows and B is the candidate cap. Skipped pairs are counted from suffix
lengths, never enumerated. The old 64-occurrence switch no longer controls
discovery; all eligible pairs at 63, 64 and 65 sliding six-line windows fit
within the default per-partition budget.

`discovery` contains `candidateCount` (emitted), `eligibleCount`, `skippedCount`,
`status`, `reason`, the effective `budget`, and sorted `exhausted` limit names.
Any omitted eligible pair yields `incomplete` / `candidate_budget`, even when
zero pairs are emitted. Ordering and limits do not depend on input ordering.
Lexicographic selection favors earlier occurrences; larger caps improve recall
but increase verification work and memory. The status makes that tradeoff
explicit rather than suggesting a complete search.

## Grouping frequent repeats

Candidates are only useful if grouping keeps them. Legacy line merging chains
the pairs of a frequent fingerprint into one region that either overlaps
itself in one file (previously dropped, giving a silent zero result) or grows
on one side only (one 6-line window "matching" a 2,000-line run when the
per-partition budget favours the first anchor). Grouping now detects both:

- a same-file merged region whose two sides overlap, or
- a region whose longer side exceeds `MAX_REGION_SKEW` (2) times the shorter
  side and where some window matched more than one window on the other side.

Such a region is replaced by its own window pairs, visited in position order
and kept only when each side is an already accepted tile or overlaps none
(and, in one file, the two sides do not overlap). Every instance is therefore
one window long and same-file instances never overlap. Ordinary copies,
including real code where normalised hashes repeat inside a function, keep
legacy maximal merging. Tiling costs O(P log T) per region (P pairs, T tiles),
within the bounded emitted set.

The epic reproduction (`[i + 1, i + 6]`, hash 1, file `a`) now gives one
cluster of 11 non-overlapping six-line instances (`a:1-6`, `a:7-12` …
`a:61-66`) at 63, 64 and 65 windows, with discovery `complete`. At 3,000 and
10,000 windows discovery is `incomplete` / `candidate_budget` and the cluster
has 343 six-line instances rather than an inflated `a:7-2059` instance.

`analyzeFingerprints` / `loadDuplicationAnalysis` also return `grouping`:
`regionCount` (pair-regions linked), `tiledRegionCount` (chained repeats split
into tiles) and `rejectedMatchCount` (candidate pairs not used because their
windows overlap an accepted tile). For a tiled region the pairs are accounted
for exactly: linked plus rejected equals emitted candidates.

Verified common-region grouping and persisted verified-analysis metadata
remain separate work. Do not interpret discovery completeness as verification
completeness or legacy group counts as verified counts. The O(W log W + B)
bound applies to discovery; legacy grouping can do quadratic work in the
bounded emitted set.

## Same-machine comparison, 2026-11-26

The benchmark uses the DUPACC-001 script's identical 100k-line fixture and its
two repository source proxies. The pre-change detector at
`cd78b450d0d8a52d03720c87e1cdbda5cbd32b5f` is byte-for-byte unchanged from the
001 baseline commit `512d053fd32136c141e663ae820e8f5ab72dc113` (checked with git
diff). Both versions were rerun against the same current repository files;
Insight has grown from 621 to 626 files since the original recorded baseline.

| Input | Old/new ms | Old/new peak RSS KiB | Old/new candidate pairs | New skipped | Old/new groups |
|---|---:|---:|---:|---:|---:|
| 100k lines, 46,000 windows | 39.54 / 49.50 | 100848 / 95372 | 20700 / 20700 | 0 | 20 / 20 |
| Insight, 116,664 lines | 582.88 / 667.50 | 168364 / 198352 | 6299 / 11021 | 155014 | 163 / 162 |
| Ombuto Code, 1,657 lines | 7.33 / 8.76 | 170896 / 205144 | 10 / 10 | 0 | 3 / 3 |

Raw outputs are `duplication-discovery-baseline.json` and
`duplication-discovery-bounded.json`. Node 24.22.3, Windows, AMD Ryzen 7 H 255.
Each detector runs in a fresh process; RSS is a cumulative process high-water
mark across its cases, not per-case allocation. Timings include fixture/proxy
construction and clustering. The new detector retains more candidates in
Insight, reports per-partition truncation honestly, and changes legacy group
counts. These counts are not accuracy adjudication; verified counts are null.

Reproduce from PowerShell (replace the commit only to compare another baseline):

```powershell
git show cd78b450d0d8a52d03720c87e1cdbda5cbd32b5f:src/worker/transform/duplication.js | node scripts/duplication-discovery-benchmark.mjs --baseline C:/dev/build/ombuto-codebase-insight C:/dev/build/ombutocode
git show cd78b450d0d8a52d03720c87e1cdbda5cbd32b5f:src/worker/transform/duplication.js | node scripts/duplication-discovery-benchmark.mjs C:/dev/build/ombuto-codebase-insight C:/dev/build/ombutocode
```

NFR-012's indexed-discovery constraint is preserved. The 50 ms synthetic result
is well below the existing 15 s duplication allocation within NFR-006's 120 s
Extract + Transform budget, at a 10 ms cost versus the rerun baseline (the bounded figures were rerun
after repeat tiling was added; tiling did not change any candidate or group
count on these inputs). Raising the per-partition cap improves recall on
frequent repeats but raises emitted pairs, grouping work and memory
linearly in B; lowering it shortens runs but marks more analyses incomplete. This
scoped microbenchmark is not evidence that a full parsed pipeline meets that
budget: parser cost, verified grouping and full-pipeline peak memory require
test-phase measurement. Section 10 prohibits those integration/performance
runs during build. No full suite or production build was run.
