# PROMPT-002 running-app check: edit the Ask instructions, ask, reset

This is the manual check for the PROMPT-002 / epic 25 §9 criterion: "End-to-end
in the running app on jefffinance: edit the Ask instructions, ask a question,
the answer follows the edit with valid citations; Reset restores the default."
It was run on 2026-11-21 on the `ticket/PROMPT-002` branch.

## Set-up

- **Repo:** `C:/dev/build/jefffinance` (361 files at `788b35a`).
- **App:** the real Electron app (`src/main/main.js`). The renderer was built
  with `npm run build`. [`drive.mjs`](drive.mjs) starts the app with a throwaway
  userData folder (deleted after the run). It answers the folder dialog with
  the repo and waits for the analysis to finish. It then sets the provider to
  Ollama (`gpt-oss:20b` on `127.0.0.1:11434`) through the preload bridge. It
  wraps `fetch` in main so it can record every `/api/chat` request body.
- **Steps:**
  1. Open Settings and read the General | Prompts tab bar. Open Prompts and
     read the flow-grouped list. Select the guard prompt and check that it
     has no editor and no actions, and that it says "View only".
  2. Select **Ask the Codebase** (`ask.system`) and check that Save is
     disabled. Use real keyboard input to replace the `instructions` part in
     the CodeMirror editor with *"Answer in exactly three Markdown bullet
     points and nothing else. Start the first bullet with the word EDITED."*
     Save, then check for the Customised pill.
  3. On Ask the Codebase, ask "How does the app import bank transactions?".
     Read the answer, its citation chips, and the system message that was
     sent to Ollama.
  4. Back in Settings → Prompts, press **Reset to default**. Check that the
     default wording comes back, then ask the same question again.
- **Run:** `npx electron docs/ScratchPad/prompt-002-app-check/drive.mjs <worktree> <repo> <outDir> <ollamaModel>`.

## Result

Full output: [`results.json`](results.json). Screenshots: `1-…` to `7-…`.

- **Tab bar:** General (selected by default) | Prompts. **List:** ask, explain,
  summary, diagram, help, report, guard and cli groups (19 prompts). The
  next-request note is shown.
- **Guard (`guard.classifier`):** it has 0 editors and no action buttons, and
  it shows "View only".
- **Ask parts:** `role` and `instructions` are CodeMirror editors. The
  injection, citation and frame parts are locked. `snippets` and `question`
  are placeholders. Save is disabled before the edit and enabled after it.
- **After save:** the Customised pill is shown and there is no error.
  `prompts:get` returns the new wording.
- **Edited answer:** the system message sent to Ollama ends with the edited
  instructions. The locked citation lines are still in it. The answer is
  three bullets, each starting with "EDITED". It has 3 citation chips, all
  valid: `__init__.py:1–11`, `qif_parser.py:1–21` and
  `test_import_wizard.py:1–13`.
- **Reset:** the Customised pill is gone. The editor shows the default
  again: "If the snippets do not answer the question, say so instead of
  guessing. Answer in Markdown and be concise." The next request sends the
  default wording and not the edit. The answer is in normal prose, with 3
  valid citations.
- **Processes:** this run started one Electron app, with main PID 32184 and
  renderer PID 8068. `app.exit(0)` ended it, and `tasklist` then confirmed
  that neither PID was still running. No other process was stopped. Other
  `electron.exe` processes on the machine were started before this run from
  other checkouts. They were left alone.
