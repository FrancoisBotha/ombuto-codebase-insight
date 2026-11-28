# Anti-pattern labels (epic 41 §3.5)

Committed labels for the anti-pattern graduation gates. Each `*.json` file
here holds **ids and labels only, never source text** (NFR-076):

```json
{
  "version": 1,
  "labels": [
    {"repo": "librechat", "rule": "async/floating-promise", "language": "javascript",
     "fingerprint": "<32 hex: metric_antipattern_finding.fingerprint>", "reviewer": "fb",
     "label": "TRUE_DEFECT", "wouldFix": true}
  ],
  "reviews": [
    {"rule": "async/floating-promise", "language": "javascript", "reviewer": "fb",
     "messageUnderstood": true, "worstThreeEmbarrassing": false}
  ]
}
```

- `label`: `TRUE_DEFECT` | `VALID_RISK` | `INTENTIONAL` | `FALSE_POSITIVE` | `UNSURE`.
- `wouldFix`: the reviewer would fix it.
- `idiom`: a slug (`guard-clause`) naming the idiom behind a `FALSE_POSITIVE`
  (required) or `INTENTIONAL` (optional), so repeats can be counted.
- `reviews`: per reviewer and rule × language, whether the message and fix
  were understood without explanation, and whether any of the reviewer's
  "worst 3" findings is embarrassing.

The format and the gates are in `src/shared/antipatterns/gates.js`.

## Workflow

1. `node scripts/antipatterns/label.mjs <repo>… [--name <corpus-name>]…`
   writes a labelling sheet (`sheet.md`, `sheet.json`) to a new folder in the
   OS temp dir. The sheet holds source text: never commit it.
2. Fill in `sheet.json` (reviewer, labels, would-fix, idioms, reviews).
3. `node scripts/antipatterns/label.mjs --import <sheet.json>` merges the ids
   and labels into `scripts/antipatterns/labels/<reviewer>.json`.
4. `node scripts/antipatterns/label.mjs --report` prints precision, would-fix
   rate, agreement and the gate verdict per rule × language.

## Harness run records

`runs/<theme>-<rule>.json` records a harness run of a rule ticket (e.g.
XLAP-011): the corpus names, findings per language, how many were labelled
and the resulting maturity, as counts only (no paths, lines or source text).
The rule's tests check that the recorded maturity agrees with `maturity.json`.
These files are not label files: `--report` and the gates ignore the
subfolder.

`runs/round-<n>.json` records a labelling round (XLAP-018 round 1): the
corpus and how each repo was obtained, the reviewers, per rule × language
statistics before and after the round's fixes, and every false-positive
idiom seen with the fix and regression fixture that now keeps it silent (or,
under `openIdioms`, why it is still open; round 1 leaves none open), and
`afterFixes`, the counts of a harness re-run with the fixes.
`tests/unit/antipatterns/labellingRound1.test.js` checks it against the label
files; `labellingRound1.crossFile.test.js` runs the cross-file and pip-install
fixes through Extract files and Transform.

`runs/round-2.json` records labelling round 2 (XLAP-019). Round 2 has its
own reviewers (`claude-c`, `claude-d`), so each round's labels can be told
apart. Besides the corpus, the record holds:
- `pairs`: per rule × language, the round-1 and round-2 statistics;
- `worstThree`: each reviewer's worst 3 findings per pair, as ids;
- `decisions`: the maturity of every pair still in the catalogue, with the reason;
- `removed`: the pairs that failed two rounds. These are removed through the rule's
  `removedLanguages` (`src/shared/antipatterns/catalogue.schema.json`).

A cloned corpus repo also records its `origin`, `clone` command, `location`
(`os-temp-dir`) and the owner's `approval`. A repo with no findings records
why, per rule, under `noFindings`.
`tests/unit/antipatterns/labellingRound2.test.js` checks the record.

`tests/unit/antipatterns/maturity.test.js` (NFR-074) fails when
`src/shared/antipatterns/maturity.json` promotes a rule × language beyond
what the files here support.
