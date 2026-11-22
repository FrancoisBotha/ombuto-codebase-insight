# HELP-014 build notes

Follow-up to HELP-013 (branch `ticket/HELP-014` starts from `ticket/HELP-013`,
which is not merged yet). 2026-11-22.

## Changes

- **Overview screen data** (`src/main/help/screenContext.js`). The Sub-scores
  block lists only scored sub-scores, under the line "Each is out of 100;
  lower is worse." Unscored ones are not in the screen data at all.
  - First try: unscored names on a separate closing "Not scored" line. On the
    embedded 3B model, Overview still answered "The lowest sub-score is
    Ownership / bus factor" (run 1). HELP-013 saw the same with a separate
    line. So unscored sub-scores are left out, as criterion 1 allows.
- **Help prompts** (`src/main/ai/prompts/promptRegistry.js`), editable parts
  only. Locked parts and the marker checker are unchanged.
  - `help.system.markerExample` (after the locked marker rule): markers in
    brackets at the end of each sentence; values read from the screen data are
    marked `[screen data]` and given with their value; a marked example answer.
  - `help.system.reminder` (last line of the prompt, after the screen data):
    give the values read in the screen data and end every sentence with its
    marker.
  - `help.retry.noMarker` (reworded) and `help.retry.example`.
  - All show in Settings > Prompts and can be overridden. HELP-013's budget
    composes the registry prompt, so the new text is counted.
- **Tests.**
  - Overview screen data with unscored sub-scores.
  - Registry parts and their order.
  - The help prompt snapshots (intentional change) and the fixed budget of one
    HELP-013 history-cut test, 500 → 600 tokens, so it still tests the cut order.

## End to end on jefffinance

`drive.mjs` is HELP-012's script with three additions: progress logs, a 60 s
limit per page script, and opening the help panel before each chat step (see
"Stalled runs" below). It was run with
`PART=rest CHAT_SCREENS=hotspots,overview OVERVIEW_Q="which sub-score is the lowest?"`
(plus `CHAT_PROVIDER=embedded` for the embedded runs), each in a throwaway
userData folder. Raw answers are in `results.json`.

| Run | Provider | Prompt / screen data | Hotspots | Overview |
|---|---|---|---|---|
| 1 | Embedded 3B | first prompt, "Not scored" line | correct, `[screen data]` | "Ownership / bus factor", glossary source: **fail** |
| 4 | Embedded 3B | first prompt, unscored left out | correct, `[screen data]` | "The lowest sub-score is Quality.", glossary source: right answer, wrong marker |
| oll1 | Ollama gpt-oss:20b | final | correct, `[screen data]` + help | "The lowest sub-score is Quality, which is 35/100.", `[screen data]`: **pass** |
| 2, 3, 5–8 | Embedded 3B | first prompt (2, 3), then final (5–8) | not asked (script stopped) | not asked (script stopped) |
| 9, 10 | Embedded 3B | final | correct, `[screen data]` | "The lowest sub-score is Quality.", `[screen data]`: **pass**, same answer both runs |

- The final prompt wording (values read from the screen data → `[screen data]`)
  was added after run 4. Runs 9 and 10 use it.
- On embedded, Overview names Quality but leaves out the value (35/100). The
  answer comes from the screen data and is marked that way. Whether the value
  must be stated is for the evaluator.
- Screenshots: `hotspots-embedded.png`, `overview-embedded.png` (run 9), and
  `hotspots-ollama.png`, `overview-ollama.png`.
- No context-shift, "compress chat history" or "too long" error appears in any
  embedded log. The Ollama `server.log` has no "truncating input prompt" line
  for this run (`n_ctx_slot = 4096`, prompts 2,366 and 2,436 tokens). Its last
  truncation line is from 09:11, two hours earlier.

### Stalled runs: a test-script bug, not the app

Runs 2, 3 and 5 to 8 stopped before the first question. At first this looked
like the embedded runtime blocking the Electron main process (logged as
HELP-015). **That was wrong.** A log filter had hidden the lines after the
failed navigation. The full log shows `help.context` answering two seconds
later, so the main process was running.

The real cause is in `drive.mjs`:

1. The "More in help" step closes the help panel and expects a click on the
   Complexity tooltip to reopen it. When the hover misses, which depends on
   timing, the panel stays closed.
2. `goTo` checks the screen through the help panel, so it then returns false.
3. Clicking the Ask tab throws on `null`. The unhandled rejection ends the
   script's flow, and the run sits until the timeout kills it.

The copy in this folder opens the panel before each chat step. Runs 9 and 10
then completed. No app change was needed, and HELP-015 is withdrawn.

All Electron processes started by this ticket ended or were stopped by PID
(11364). No others were touched.

## Status

Criterion 5 holds on Ollama and on embedded. On embedded, Overview gives
"Quality" without the 35/100 value (see above). The other criteria are covered
by the changes and unit tests listed above.
