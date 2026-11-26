# Duplication evidence contract v1 (DUPACC-001)

Algorithm ID: `duplication-v1`. DUPACC-002 implements source-token extraction
and worker candidate verification; the legacy overlap clusterer does not
implement the common-region contract. DUPACC-003 consumes the verifier and
populates group/pair evidence, and DUPACC-004 adopts the shared
scope and DTOs throughout metrics and reports. No legacy row is verified.

Exact means equal ordered source tokens preserving identifiers, operators,
punctuation and literal spelling/value, ignoring comments and insignificant
whitespace only. Grammar-significant layout remains syntax. Interpolated
expressions remain executable syntax, never an opaque normalized literal.
Structural means equal syntax and literals with a consistent bijective mapping
of identifiers across the entire common region (including unchanged names).
Changed-literal means that structural rule holds but one or more literal
values differ; it takes precedence over structural. Different means a mismatch
outside those rules. Unavailable means absent, empty, unsupported or unverified
evidence. None of these categories establishes semantic equivalence.
The classifier rejects malformed tokens, empty token text and unsupported token
kinds as unavailable before comparing either sequence.

The shared policy in `src/shared/duplication/contract.js` requires 50 matched
tokens, parsed supported source, identical language/grammar partition, and
excludes configured exclusions and generated/vendor paths or blobs. Tests
participate, including same-file non-overlapping copies. Cross-language matches
are not permitted, even JavaScript versus TypeScript. Grammar upgrades require
an algorithm version bump. Comments and blank lines never qualify a short
match by stretching its physical span.

Coverage counts the union of lines touched by retained tokens, once per path.
The denominator uses all retained-token lines of exactly the same eligible
files; the numerator uses only verified common-region tokens. Multiline tokens
cover their start through end lines inclusively. Whitespace gaps between tokens
do not count. Identical blobs at different paths count separately. Physical
instance spans are display information, not shared size or eligibility.

Storage is relational. `raw_duplication_token` is keyed by blob, version and
zero-based token index. Source offsets are zero-based UTF-16 code-unit offsets,
half-open, into the stored analysed-revision text; lines are one-based inclusive.
`raw_fingerprint` adds nullable half-open start/end token indexes and defaults
to algorithm `legacy`. Null positions cannot verify a candidate.

DUPACC-002 stores ordered tokens from the same parse used for symbols. The
`duplicationTokens` and `evidenceFingerprints` parse results retain punctuation,
source spelling and executable interpolation. The legacy `fingerprints` result
remains available to existing parser callers; indexed extraction writes the
new positioned candidates. Fingerprint identity includes `start_token` so
equal hashes on one physical line do not discard distinct occurrences.

`raw_duplication_syntax` stores each token's named grammar ancestry as JSON,
with a cascading foreign key to its token. This preserves significant layout
and implicit statement boundaries without inventing source offsets or treating
indentation width as meaningful. Verification conservatively requires equal
grammar ancestry; identical fragments in different enclosing syntax may be
rejected. Rows lacking this companion evidence cannot verify.

Worker API: `createEvidenceStore(db).read(candidate)` reads only the requested
half-open token range for `{blobSha, path, language, algorithmVersion,
startToken, endToken}`. It rejects missing/empty stored source, unparsed blobs
and paths whose language differs from the stored blob's grammar. Multiple
paths reuse one blob's rows; JavaScript and TypeScript never share a verification
partition. The parser ID `c_sharp` maps to the contract ID `csharp`.
`verifyCandidate(anchor, member)` returns match kind, exact ranges, identifier
map and literal changes. Hash equality never proves a match. Discovery windows
are 30 tokens; the grouping consumer must enforce the contract's 50-token
minimum and reverify the entire common region with one identifier mapping.
Neither API reparses source or performs whole-group query-time tokenization.

Schema 40 adds grammar evidence and rebuilds the fingerprint key, invalidating
the extractor stamp. Extractor 28 triggers the existing raw/metric/report
rebuild on reanalysis. Tokens, syntax evidence and candidate windows are written
transactionally; unchanged blobs reuse their stored rows.

`metric_duplication_evidence` stores a direct anchor/member pair for every
member of a common region. The half-open token ranges are `[anchor_start,
anchor_start + shared_tokens)` and the analogous member range. Every row in
a group must use the same anchor path/blob/start, shared size and version.
The anchor is itself a group instance. Pair evidence preserves identifier-map
JSON and literal-change JSON (`[{anchorToken, memberToken, before, after}]`).
Source ranges are resolved from the first/last persisted tokens; no whole-line
extension is evidence. Writers must validate these invariants and write tokens,
pairs, clusters and analysis metadata transactionally. SQL enforces parent
ownership, minimum size, token offsets and match-state domains.

Evidence DTO: `{algorithmVersion, clusterId, sharedTokens, matchKind, anchor,
member, identifierMap, literalChanges}`. Each instance is `{path, blobSha,
startToken, endToken, startOffset, endOffset, startLine, endLine}`. Identity is
snapshot-local; cluster IDs do not promise stability across analyses.

`metric_duplication_analysis` records version, status, eligible files/lines,
candidate pairs considered, verified pairs accepted and skipped candidate work.
Complete requires zero skipped work; unsupported/missing source or a discovery
budget yields incomplete with a reason, even with zero groups. Unavailable is
used when no trustworthy analysis exists. Counters are work counts, not query
row counts. Verified pairs can form fewer groups than their pair count.

`queryEnvelope` defines `{algorithmVersion, available, reason, incomplete,
candidates, verified, skipped, total, returned, capped, clusters}`. A query limit
only changes returned/capped; it never changes analysis completeness. Unknown
versions return unavailable/reanalysis_required and no verified clusters.
Available incomplete results retain the stored reason (for example,
`candidate_budget`), independently of whether the query capped its rows.

Schema 39 migrates schema 38 additively, removes old fingerprint/duplication
rows and writes an invalid extractor stamp. Extractor 27 uses the existing
version-rebuild path to clear raw, metric and report data before reanalysis;
the successful run stamps the new extractor version. Read-only opens reject
old schema versions. Fresh legacy candidate writes default to `legacy` and
the existing query returns unavailable/null similarity regardless of token
overlap. Follow-up writers must explicitly opt into v1; merely upgrading the
database cannot promote an old finding. Historical metrics across versions
are not comparable. Other report metrics retain their existing meaning.

Baseline: `duplication-baseline.json`, measured before query changes at commit
`512d053fd32136c141e663ae820e8f5ab72dc113` on 2026-11-24. Reproduce with
`node scripts/duplication-baseline.mjs C:/dev/build/ombuto-codebase-insight C:/dev/build/ombutocode`.
Peak RSS is the process high-water mark (cumulative across cases), not a
per-case allocation delta. The synthetic fixture has 20 known template groups
and returns 20. Manually labelled reorder, changed-string and empty-source
probes all incorrectly receive 100 from the old scorer (three false Exacts).
Repository counts are candidate findings, not adjudicated precision/recall.
The repository proxy uses query tokens, not tree-sitter extraction; it measures
neither parser cost nor full-pipeline accuracy. Section 10 build gates prohibit
full pipeline/performance integration runs here. A full same-machine pipeline
baseline and representative finding review remain required in the test phase;
these bounded measurements must not be reported as that completed baseline.

The epic and code map are absent from this worktree; the epic was read from
the supplied main repository. Direct source inspection traced schema opening,
extractor invalidation, candidate transform and quality-query consumers.

Retry verification (2026-11-24, Node 24.22.3, Vitest 4.1.12): the existing
worktree dependency installation resolves Vitest; no package or lockfile change
was needed. Run all four ticket test files plus the required schema guard from
the checkout root:

```powershell
node node_modules/vitest/vitest.mjs run --configLoader native --pool threads tests/unit/shared/duplicationContract.test.js tests/unit/shared/duplicationSchema.test.js tests/unit/main/queries/qualityQueries.duplication.test.js tests/unit/main/queries/qualityQueries.test.js tests/unit/schema.test.js
```

Result: five files, 50 tests passed (exit code 0). Invoke the installed Vitest
entry point directly: the test-phase retry showed that `npx --no-install`
still entered npm package resolution and failed with `ENOTCACHED` before
executing any tests. The direct Node command bypasses npm and its cache;
it requires the existing checkout dependencies and performs no installation.
This command rechecks the previous missing-Vitest failure as well as fresh-schema,
migration, contract and legacy-query behavior. Section 10 defines formatter,
linter and type checks as none for these files. This checkout's base branch is
`master`; `main...HEAD` does not resolve, so ticket scope was inspected with
`git diff --name-only master...HEAD`.
