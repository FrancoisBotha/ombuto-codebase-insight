# XLAP-013 harness run: async/blocking-call-in-async

Labelling harness run for the new rule (epic 41 §3.5). This file holds counts only, no source text (NFR-076).

- **Date:** 2026-11-28
- **Harness:** `scripts/antipatterns/label.mjs` (XLAP-010), run on the XLAP-013 working tree's catalogue
- **Rule version:** `rules/async.json` v2, `models/js.json` v2, `models/python.json` v2

| Corpus repo | HEAD | Findings (all rules) | `async/blocking-call-in-async` | Raw engine matches (production paths) |
|---|---|---|---|---|
| ombuto-codebase-insight | `838b95532fd9` | 0 | 0 | 78 |
| LibreChat | `000349681e4d` | 0 | 0 | 56 |
| jefffinance | `788b35a80f3c` | 0 | 0 | 54 |
| jeff-seo | `0634ea362eb6` | 0 | 0 | 54 |
| oshili-doc | `d187d0633ca8` | 0 | 0 | 157 |
| ombuto-opportunity-solution-tree | `ce9da72d6a6d` | 0 | 0 | 78 |

- **Sampled for labelling:** 0 of 0. No label file was committed, because there was nothing to label.
- **Why the raw matches give no finding:** the "raw engine matches" column is a direct `matchBlob` scan, before Transform. All of these matches are dropped by the rule's `reachFrom` (request or message entry point, reached by call):
  - The Electron repos (this one, and the `.ombutocode` / `.jeffcode` copies in the others) have no `http_route` or `message` entry points. Their sync file I/O runs in the Electron main process, behind IPC and CLI entry points, which the rule deliberately leaves out.
  - In LibreChat, two matches are `startServer` (start-up code, correctly silent). The rest are in the local file-storage strategy (`saveLocalFile`, `saveLocalBuffer`, `uploadLocalImage` and others). Routes reach these only through a strategy lookup that the call graph does not resolve, so the finding stays silent (§3.1, uncertainty means silence). They are real blocking calls. Better call resolution (epic 27) would surface them.
  - The remainder are in `config/` scripts and non-production folders.
- **Control:** a throw-away Express repo had one `fs.readFileSync` in an async route handler and one in an async start-up function. It gave exactly 1 finding, the handler. The start-up call was silent. The empty result above is real, not a broken pipeline.
- **Not run:** the Rails and Django/FastAPI apps. None of them is checked out locally, and outside repos need written approval (XLAP-018). A FastAPI app is the most likely source of Python findings (`requests` / `time.sleep` in `async def` routes).

**Maturity:** `maturity.json` has no entry for this rule, so it stays `audit` for every language. With 0 findings, the rule is far short of the §3.5 floor of 50 labelled findings across 3 repos. Graduation is left to XLAP-018 and XLAP-019.
