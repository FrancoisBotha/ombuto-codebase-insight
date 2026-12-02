# CXPERF-004: Complexity on the real 22,985-function repo

Closeout measurement for epic 54. The repo is LibreChat (`dcaeaf`), at HEAD
`0003496`, on 2026-12-03, under Node 24.22.3 and SQLite 3.54.1. The results
are summarised in the epic's Results section.

## Files

- `bench.mjs`: times `getComplexity` on an `insight.db` (best of three per
  case) and compares the whole result with the pre-CXPERF-001 implementation.
  The old implementation is `git show e6d0116f:src/main/queries/complexityQueries.js`,
  saved as `oldComplexityQueries.mjs` beside the script.
  Usage: `node bench.mjs <worktree> <insight.db> [--skip-old]`.
- `bench-v30.log`: run on a copy of the saved `insight.db` (schema 30).
- `bench-v52.log`: run on the same repo after the current app re-analysed it
  (schema 52).
- `launch.mjs`: Electron entry that points `userData` at an isolated folder,
  then loads the worktree's `src/main/main.js`. Run it from a folder with a
  `package.json` whose `main` is `launch.mjs`:
  `electron <folder> --remote-debugging-port=9333 C:\dev\repos\LibreChat`.
- `drive.mjs`: drives that app over the DevTools protocol. It opens
  Complexity, switches presets four times and requests the Help context
  three times. Meanwhile it pings main every 5 ms and records the worst
  round trip and the worst renderer frame gap.
  Usage: `node drive.mjs 9333 "22,985/1,894/1,123"`.
- `app-results.json`: `drive.mjs` output.
- `complexity-10-20.png`, `complexity-15-30.png`: the screen in the app.

## Results

| Case | Old | New (best of three) |
|---|---|---|
| Screen, 10 / 20, limit 100 (schema 30 copy) | 134,815 ms (epic) / 169,997 ms (this run, under load) | 54.2 ms |
| Screen, 15 / 30, limit 100 (schema 30 copy) | 179,162 ms (this run, under load) | 54.5 ms |
| Screen, 10 / 20 (schema 52, re-analysed) | 133,556 ms | 56.7 ms |
| Screen, 15 / 30 (schema 52, re-analysed) | 133,311 ms | 47.4 ms |

On both databases and both presets, the old and new results are deep-equal.

In the app: opening Complexity showed the full screen in 162 ms. Each
preset switch took 70–86 ms. Each Help context call took 53–59 ms. The
main process never stalled for more than 99 ms.

The saved database was schema 30, so opening the repo made the app run a
full re-analysis first. That ran in the isolated profile, on a copy; the
user's own profile was not touched.
