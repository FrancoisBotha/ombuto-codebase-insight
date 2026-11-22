# SECF-001 spike: security rule catalogue, first TS/JS and Python rules

Epic 29 §13 step 1. Measured 2026-11-22 on Node 24.22.3, Windows 11 x64
(AMD Ryzen 7 H 255). Raw numbers: `scripts/spikes/secf-001/results.json`;
high-finding verdicts: `scripts/spikes/secf-001/labels.json`.

## Summary

- **Schema and rules: done.** `src/shared/security/catalogue.schema.json`
  defines rule files, request sources, sanitisers, the three matcher kinds and
  smell-overlap decisions. `rules/javascript.json` (TS/JS/TSX, 12 rules) and
  `rules/python.json` (13 rules) cover all ten classes; every rule has a
  vulnerable and a safe fixture (`tests/fixtures/security/`).
- **Timing: within budget.** Matching adds **7.7 %** to Extract files on the
  reference repo (target ≤ 15 %), 5–10 % elsewhere.
- **Precision: target not met as measured.** High-confidence precision is
  **2 / 15 = 13 %** across six real repos. All 13 false highs come from
  file-level reach promoting code in vendored library copies. Without them
  the figure is 2 / 2, but n = 2 proves nothing. A same-function request
  source produced **no** high finding in about 2.0 M lines. The ladder can
  only be trusted once ticket 5 has the changes listed under Decisions; the
  closeout ticket (12) must measure again before high confidence is shown as
  a headline.

## How it was measured

- `scripts/spikes/secf-001/scan.mjs <repo>` runs both catalogues over every
  tracked TS/JS/TSX/Python file, skipping generated, vendored and minified
  files as Extract files does. It times `parseSource` (the per-blob Extract
  files work) and, separately, `matchSource` on a tree of the same text
  (best of 3 runs). In the pipeline the matcher reuses the tree
  `parseSource` already built, so the parse is not counted twice.
- `scripts/spikes/secf-001/reach.mjs <repo>` runs the real pipeline offline
  into a throw-away database. It records the Extract files stage time and the
  per-file reach from production entry points of kind `http_route`,
  `message` or `ipc` (`metric_flow_file.by_kind`, epic 27).
- `scripts/spikes/secf-001/ladder.mjs` is the spike's evidence ladder.
  - **high:** a request source in the same function, or a non-literal
    argument in a file reached from a request entry point.
  - **medium:** a non-literal or interpolated argument.
  - **low:** a literal argument, or a pattern-only match (the rule's
    `baseConfidence`).
  - A sanitiser lowers the level by one step.
- `scripts/spikes/secf-001/summarise.mjs` joins the findings with the manual
  verdicts and writes `results.json`. It fails while any high finding has no
  verdict.
- Corpus (HEAD at measurement):

  | Repo | Kind | Files | Lines |
  |---|---|---|---|
  | LibreChat `000349681` (reference) | TS/JS Express + React | 4,519 | 1,305,443 |
  | CTFd `f9fa28b` | Flask + JS | 483 | 73,449 |
  | redash `f561a53` | Flask + React | 970 | 121,513 |
  | Resume-Matcher `7719d1b` | FastAPI + Next.js | 243 | 47,547 |
  | agents `8a00727` (course repo) | Python | 1,220 | 107,378 |
  | longcli-bench `2015f37` | Python tasks with vendored Flask | 1,284 | 343,504 |

  CTFd and redash were shallow-cloned into the OS temp dir for this spike.
  They were only parsed, never executed.

## Precision

Precision of high-confidence findings (target ≥ 80 %):

| Repo | High | From same-function source | From reach | True positives | Precision |
|---|---|---|---|---|---|
| LibreChat | 0 | 0 | 0 | 0 | — |
| CTFd | 0 | 0 | 0 | 0 | — |
| redash | 0 | 0 | 0 | 0 | — |
| Resume-Matcher | 0 | 0 | 0 | 0 | — |
| agents | 0 | 0 | 0 | 0 | — |
| longcli-bench | 15 | 0 | 15 | 2 | 13 % |
| **All** | **15** | **0** | **15** | **2** | **13 %** |

- **The 2 true positives.** Both are `py-eval` in two copies of the CS61
  editor's `web_server.py`. `eval(val[0])` runs on a value read back from
  SQLite, which the `/process2` POST route stored from `request.form`. As
  written it is hard to exploit (`repr` round-trips), but it is the weakness
  the rule describes: `ast.literal_eval` is the fix.
- **The 13 false positives.** They are `py-eval`, `py-os-system` and
  `py-pickle-load` inside vendored copies of Flask, Jinja2, Click and
  Werkzeug (`libs/flask`, `libs/jinja2`, …): compiled template code,
  `PYTHONSTARTUP`, the pager command and the bytecode cache. The path
  heuristics (`isGeneratedPath`) don't flag `libs/<package>/`. File-level
  reach then marks whole library files as reached from the app's routes.
  None of the arguments is request data.
- **Excluding vendored copies,** high precision is 2 / 2. That is
  consistent with the target, but the sample is far too small to show it is
  met.
- **Medium findings,** reviewed by hand but not part of the target:
  - Mostly real "signals" with no evidence of outside control: shell
    commands in dev scripts (LibreChat `config/*.js`, redash
    `query_runner/script.py`) and `exec` in redash's Python query runner,
    which is intended behaviour.
  - Plus library internals (`innerHTML` in minified Ace editor bundles,
    socket.io `pickle.loads` of queue messages).
  - Medium is the right level for these: worth a look, not a verdict.
- **Rules that never fired on real code:**
  - TS/JS: `js-sql-string`, `js-unsafe-deserialise`, `js-path-traversal`,
    `js-ssrf`, `js-tls-disabled`.
  - Python: `py-yaml-load`, `py-path-traversal`, `py-ssrf`,
    `py-django-debug`.
  - Their precision is untested beyond the fixtures. A corpus with known
    vulnerable apps would test recall, but not precision.

## Timing

NFR-058 (≤ 15 % added to Extract files on the reference repo):

| Repo | Matcher ms | Extract files stage ms | Added | Matcher / parseSource |
|---|---|---|---|---|
| **LibreChat (reference)** | 3,042 | 39,374 | **7.7 %** | 10.7 % |
| CTFd | 181 | 3,192 | 5.7 % | 10.2 % |
| redash | 379 | 5,058 | 7.5 % | 11.9 % |
| Resume-Matcher | 82 | 1,614 | 5.1 % | 11.1 % |
| agents | 324 | 6,215 | 5.2 % | 14.5 % |
| longcli-bench | 1,094 | 10,585 | 10.3 % | 14.2 % |

- **How it was measured.** The stage time comes from a full pipeline run
  (`reach.mjs`) and the matcher time from `scan.mjs`. They are separate
  processes on the same machine, minutes apart.
- **A conservative bound.** The last column compares the matcher with the
  parse-and-extract work alone. That is the upper bound if blob reading and
  the SQLite writes were free, and it is still under 15 % everywhere.
- **What it took to get there.** The first version cost 22–27 % of
  `parseSource`. Three changes brought it down:
  - a whole-file pre-check per rule (module, receiver or callee names, or a
    query's `textHint`), so most files run few rules: 22 % → 14.5 %;
  - collecting calls with one native tree-sitter query instead of a JS cursor
    walk over every node: 14.5 % → 10.8 %;
  - dropping the combined multi-rule query, which was unnecessary once the
    pre-check filters per rule.
- **Unchanged blobs.** NFR-058's "no work for unchanged blobs" comes from
  blob-keyed matching in ticket 3. Nothing in the spike changes that.

## Smell overlap

Each epic 7 smell rule that touches security gets a keep or move decision.
The decisions are recorded in the rule files' `smellOverlap` and enforced by
`tests/unit/spikes/secf001.test.js`:

| Smell | Decision | Why |
|---|---|---|
| `ts/any` | keep | A type-safety smell. `any` alone lets no input reach a sink; no security rule reports it. |
| `ts/ts-ignore` | keep | Code quality only. |
| `js/eslint-disable` | keep | Counts lint opt-outs. eslint-plugin-security ideas are ported as catalogue rules, not read from directives. |
| `py/bare-except` | keep | Error handling, not a sink. |
| `rust/unsafe` | keep | Stays a smell for every `unsafe` block. The Rust rules (ticket 4) must report only specific operations (transmute, raw-pointer slices, shell `Command`, SQL via `format!`), never bare `unsafe`. |
| `ruby/string-eval` | **move** → `rb-eval` | Code injection (CWE-95). SECF-013 adds `rb-eval` and removes the smell in the same ticket. |

- **No eval smell exists for JS or Python,** so `js-eval` and `py-eval`
  double-report nothing.
- **The fixture test checks it.** No smell fires on any line a vulnerable
  fixture expects a security rule to report, and no line is reported by two
  security rules.

## Dropped or downgraded

Every change below was made because it was noise on the corpus. The
fixtures were updated to pin each one.

| Change | Rule / part | Noise it removed |
|---|---|---|
| Dropped `req.file` / `req.files` from the Express sources (kept `req.file.originalname`) | sources | 11 false highs on LibreChat: multer's `req.file.path` is a server-made temp path |
| Path-traversal and SSRF rules report only a request-source argument; a non-literal path or URL alone is dropped | `js-path-traversal`, `py-path-traversal`, `js-ssrf`, `py-ssrf` | `fs.readFile(p)` and `fetch(url)` with configured values are everywhere |
| SSRF reads only the URL and host properties of an options object, and ignores URLs with a fixed scheme and host prefix | `js-ssrf`, `py-ssrf` | LibreChat's e2e proxy (`hostname: '127.0.0.1', path: req.url`) and request values only in the path |
| Dropped `remove` / `unlink` / `rmtree` from the callees | `py-path-traversal` | `list.remove(...)` |
| Plain non-literal argument dropped; only string building or a source is reported | `py-mark-safe` | 46 of 47 hits were `Markup(value)` plumbing inside Jinja2 and MarkupSafe |
| `baseConfidence` medium → low ("signal") | `js-insecure-random`, `py-insecure-random` | redash `fetchToken = Math.random()` (request-cancellation ids). The real hit, LibreChat's `password = Math.random()…`, stays visible as low |
| `reachPromotes: false` | `js-inner-html`, `js-dangerously-set-html` | Reach to client components said nothing about the value: 4 false highs in redash and CTFd (Gatsby markdown, map icons, a template helper) on the all-entry-points run |
| `sanitize*` prefix sanitiser (callee or variable name) | JS and Python sanitisers | 8 LibreChat `dangerouslySetInnerHTML={{ __html: sanitize(...) }}` now low |
| String literal text is never a source; calls other than pass-through ones (`join`, `format`, `str`, sanitisers, methods on a source) don't carry one | matcher | CTFd webpack `eval("…location.hash…")` and `send_file(dump_csv(name=table))` |
| Names assigned only constants, and constant ternaries, count as literal | matcher | LibreChat dev scripts: 13 exec hits → 5 |
| A bare builtin shadowed by a module-level definition or import is skipped | matcher (`js-eval`, `py-eval`) | Interpreters that define their own `eval` |
| Reach promotes only from request entry points (`http_route`, `message`, `ipc`), not `main` / `cli_command` / `job` | ladder | longcli-bench highs fell from 38 to 15, including 10 terminal-bench CLI `subprocess` hits: a CLI user controlling their own command line is not an attack |

No rule was dropped outright. Every rule still has at least one vulnerable
fixture it must report.

## Decisions

1. **Catalogue shape.**
   - One JSON file per language family, validated by
     `catalogue.schema.json`.
   - `src/shared/security/schemaCheck.js` is a small checker for exactly the
     draft 2020-12 keywords the schema uses. The project has no JSON Schema
     library, and a new dependency needs approval.
   - Beyond the epic's field list, the schema adds:
     - optional `notes` and `reachPromotes` on rules;
     - `textHint` and `languages` on query matchers;
     - `globals`, `requires` / `excludes`, `context`,
       `argument.objectProperties` / `textPattern` / `unlessTextPattern` on
       call matchers;
     - `prefix` on sanitisers.

     Each one was needed by a rule or by a noise fix above.
2. **Matcher.**
   - `src/shared/security/matcher.js` is shared and worker-side. It needs a
     tree-sitter tree and accepts the one `parseSource` built.
   - Ticket 3 should run it inside `parseSource` (or next to it) on the same
     tree, so blobs are not parsed twice.
3. **Ladder, for ticket 5.**
   - Use the **enclosing function's** reach (call edges), not file-level
     reach.
   - Count only request entry points (`http_route`, `message`, `ipc`).
   - **Skip vendored and generated code.** Extend the vendored-path
     heuristics to third-party copies such as `libs/<package>/` and
     `static/**/src-min*/`, in a separate ticket for `fileHeuristics.js`.
   - Honour `reachPromotes`.
   - Re-measure precision in the closeout ticket (12) on a corpus with more
     request-handling Python before high confidence is used for Overview
     risks.
4. **Same-function sources are rare in real code.** None of the six repos had
   one at a sink. Most real handlers pass request data to a service function
   first. Reach is therefore the ladder's main route to high, which is why
   its precision matters most.
5. **Smell overlap:** as in the table above.
6. **Licensing.**
   - Rule ideas come from Bandit (Apache-2.0), eslint-plugin-security
     (Apache-2.0), eslint-plugin-no-unsanitized (MPL-2.0) and gosec
     (Apache-2.0), or are original (vendor documentation and OWASP guidance).
   - No Semgrep, CodeQL or Brakeman rule text was used. All messages and
     fixes are written in our own words.
   - Each rule records `source` and `licence`. `SOURCES.md` comes with
     ticket 2.
