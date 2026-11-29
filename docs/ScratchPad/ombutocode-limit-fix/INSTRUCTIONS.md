# Ombuto Code: usage limits stall the queue for weeks (fix for v1.0.7)

Patch: `limit-reset-fix.patch` (next to this file). It is a diff against the
v1.0.7 tag, with paths relative to the Ombuto Code repo root
(`.ombutocode/src/...`). It was checked with `git apply --check` against the
current `C:\dev\build\ombutocode` working tree, including its uncommitted
`main.js` changes, and applies cleanly.

## What goes wrong

The agent-wide pause ("disable claude until X") was removed in v1.0.4
(commit 2623a9c). Since then, a run that hits a usage limit reschedules only
its own ticket (`runOutcomePolicy.js` sets `scheduled_start` to the reset
time). That is the right design, but four faults made it work like an
agent-wide pause that lasted for weeks:

1. **The wrong reset time.** `inferLimitExpiryFromSegments` (scheduler.js)
   searches the whole stdout transcript for `reset…`, `retry…`, `expires…` and
   `resume…` keys and for any ISO time. Claude Code's final stream-json
   `result` line contains `"credential_expires_at":"<login token expiry>"`.
   That matched both the `expires_at` key and the ISO regex.
2. **The latest time wins.** Of all the future times found, the parser kept
   the LATEST. So the token expiry (19 days away) beat the real
   "resets 4:30am".
3. **Every following ticket gets the same date.** The scheduler then picked
   up the next ticket. It hit the same limit and was rescheduled to the same
   date, and so on until no ticket was left to run.
4. **Nothing wakes the scheduler.** Dispatch is driven only by events: a run
   finishing, a status change in the UI, or the timer for the earliest
   `scheduled_start`. A ticket made eligible outside the app (a CLI tool, a
   cleared `scheduled_start` in the DB) waits for an unrelated event. The
   headless CLI already sends a `cli-poll` nudge; the Electron app did not.

Seen on 2026-11-28 in ombuto-codebase-insight. DUPHL-006, SCORE-003 and
DEPCK-006 were all set to `scheduled_start 2026-12-18T09:23:32Z`. The real
reset was 2026-11-28T17:30Z.

## What the patch changes

`src/main/scheduler.js`
- New `findRejectedResetFromStreamJson`. It reads Claude stream-json
  `rate_limit_info` objects whose `status` is `"rejected"` and takes their
  `resetsAt` (epoch seconds). Earlier `allowed_warning` events are ignored.
  If several windows are rejected, the latest one binds. This structured
  value is used before any text parsing.
- Text parsing now:
  - scans only the last 16,000 characters of stdout (`STDOUT_TAIL_CHARS`),
    because the rest is the agent's own transcript;
  - first strips key/value pairs whose key mentions credential, token,
    session, cookie, auth, timestamp, created, updated, started or finished
    (`NON_LIMIT_TIMESTAMP_PATTERN`);
  - requires the expiry key to start a word, so `credential_expires_at` no
    longer counts as `expires_at`;
  - keeps the EARLIEST plausible time, not the latest. Retrying early costs
    one quick failed run; retrying late stalls the queue.
- Any reset time more than 8 days ahead is ignored
  (`MAX_LIMIT_HORIZON_MS`), because limits are at most weekly. With no
  plausible time, the existing path applies: the ticket is unassigned and a
  person schedules it.

`main.js`
- The existing database reload interval (`app_refresh_interval`, default
  30 s) now also calls `scheduler.dispatch({ reason: 'periodic-refresh' })`
  while the scheduler is running. `dispatch()` already ignores calls while
  the scheduler is stopped or busy.
- A known side effect: a ticket held by a file overlap logs
  `ticket.held_file_conflict` (info) on each pass, so about every 30 s while
  it is held. Consider moving that log to debug.

Tests
- `test/scheduler-assignment.test.js`: the fixed 2099 reset dates are now
  relative (they are beyond the 8-day horizon). Three new regression tests:
  credential expiry in stream-json, credential expiry in plain text with a
  far-future time, and earliest-of-several.
- `test/run-outcome-policy.test.js`: `RESET_AT` and the gate test's
  `nowMs` are now relative to the current time.

Results in ombuto-codebase-insight: `npm test` gives 781 pass and 15 fail.
The same 15 tests fail on an unmodified v1.0.7 checkout (eval summary, codex
prompt, Grok-enabled, benchmark profile and swift template tests), so the
patch adds no failures. Replaying the DEPCK-006 run log through the patched
parser gives the real reset ("resets 4:30am Australia/Sydney") instead of
2026-12-18.

## Applying it to the Ombuto Code project

```bash
cd /c/dev/build/ombutocode
git apply --check --ignore-whitespace \
  /c/dev/build/ombuto-codebase-insight/docs/ScratchPad/ombutocode-limit-fix/limit-reset-fix.patch
git apply --ignore-whitespace \
  /c/dev/build/ombuto-codebase-insight/docs/ScratchPad/ombutocode-limit-fix/limit-reset-fix.patch
cd .ombutocode/src && npm test      # expect the same pre-existing failures, no new ones
```

Your repo has uncommitted changes in `.ombutocode/src` (llmProvider work,
SettingsView and others). The patch touches `main.js`, which is one of
them. Either commit those changes first, or commit the patch on its own with
`git add -p`.

Then release it the usual way (for example v1.0.8) and bump the installer
pin, so that `npx create-ombutocode@latest --upgrade` delivers it.

## Two related problems the patch does NOT fix

**A. A squash merge undoes uncommitted changes in the main checkout,
including a workbench upgrade.**
- In ombuto-codebase-insight, the v1.0.7 upgrade (2026-11-28 11:10) was not
  committed.
- At 12:55:41Z, the STRAC-007 squash merge rewrote every tracked
  `.ombutocode/src` file back to the committed v1.0.3. Untracked v1.0.7
  files such as `runOutcomePolicy.js` stayed.
- The running app still had v1.0.7 in memory, so nobody noticed. Restarting
  it would have loaded a mix of v1.0.3 and v1.0.7.
- The cause is the stash/merge/pop sequence in `worktreeManager.js`, around
  lines 1196–1330 in v1.0.3. When the pop fails, it runs
  `git checkout --theirs .`, then `reset` and `stash drop`.
- Suggested fix: never discard the stash. If the pop fails, keep the stash,
  stop the scheduler and tell the user. Also exclude `.ombutocode/` from the
  stash entirely.
- UPGRADING.md already says to commit before upgrading. Consider having
  `--upgrade` refuse to run, or warn, when the working tree is dirty, and
  print "commit this now" when it finishes.

**B. Projects still on a release older than v1.0.4 still pause the whole
agent.** These have `src/main/windowTracker.js`, which holds the agent-wide
pause until the parsed time (with the same parser bug). On
2026-11-29 that was:
- acmn-platform-designer, acmn-platform, ombuto-binder-99 (0.1.2)
- ombuto-binder (0.2.3)
- ombuto-cabinet, sales-warz (0.2.5)
- ombuto-chat (0.2.6)
- ombuto-distribution-workbench, ombuto-jobsearch, star-job-search,
  star-photo-organiser, zzstar-job-search1 (0.2.4)
- ombuto-opportunity-solution-tree (0.2.17)
- ost-reactive-old (0.2.16)
- ombuto-time-machine (1.0.1)

Upgrade them after the fixed release, committing first. ombuto-photo-organizer
(1.0.4) has 32 uncommitted workbench changes, so it is exposed to problem A
in the same way.
