# HELP-009 running-app check: Ask about this screen

The manual check for the HELP-009 criterion "checked end to end in the running
app with the embedded or Ollama provider on jefffinance Hotspots". Run on
2026-11-21 on the `ticket/HELP-009` branch.

## Set-up

- **Repo:** `C:/dev/build/jefffinance` (341 files, 222 commits).
- **App:** the real Electron app (`src/main/main.js`), with the renderer built
  by `npm run build`. [`drive.mjs`](drive.mjs) starts it with a throwaway
  userData folder, so no model is downloaded and the embedded provider is not
  ready. It answers the folder dialog with the repo, waits for the analysis to
  finish, opens Hotspots and the help panel's **Ask about this screen** tab,
  then:
  1. asks with no provider ready, and expects the no-provider state with its
     link to Settings → LLM Provider; the About tab still shows Hotspots help;
  2. sets the provider to Ollama on `127.0.0.1:11434` through the preload
     bridge, as the Settings pane does;
  3. reads the starter questions, asks "why is the top file first?", samples
     the answer while it streams, and reads the finished answer's eyebrow,
     text and source chips;
  4. asks again, presses **Cancel** mid-stream and expects `cancelled`;
  5. asks a code question, expects the handoff, clicks **Ask the Codebase
     instead** and reads Ask's prefilled composer;
  6. returns to Hotspots and counts the turns, to check the screen's history
     is kept.
- **Run:** `npx electron docs/ScratchPad/help-009-app-check/drive.mjs <worktree> <repo> <outDir> <ollamaModel>`.
  The screenshots and `results.json` go to `<outDir>`.

## Result

Ollama model `gpt-oss:20b`, window 1500×950, Windows 11, Electron 45.3.2.
Full output is in [`results.json`](results.json); screenshots `1-…` to `8-…`.

- **No provider** (embedded, model not downloaded): the first question gets
  main's `no-provider` reply. The tab says "No AI provider is set up" and
  links to Settings → LLM Provider. The About tab still shows Hotspots help.
- **Starters:** the five "Common questions" from `hotspots.md`.
- **Streaming:** the answer streamed ("Because it has…") with Cancel shown,
  then finished: "Because it has the highest churn × complexity score in the
  repository, which is the default ranking metric for Hotspots. The file's
  score is 9 210, the largest among all files." That is the screen's #1 file,
  `scheduler.js`, at 9,210.
- **Sources:** "this screen's help", "screen data" and "glossary: Churn ×
  Complexity (hotspot score)".
- **Eyebrow:** "Local · Ollama · gpt-oss:20b", the same as the title-bar
  badge. The answer is local, so it has no What was sent link.
- **Cancel:** a second question was cancelled mid-stream, and its status
  became `cancelled`.
- **Handoff:** "where is the import function defined in the code?" showed
  the handoff. **Ask the Codebase instead** opened Ask with the question
  prefilled.
- **History:** back on Hotspots, the screen's three turns were still there.

Earlier runs with `qwen2.5-1.5b-instruct` streamed and finished correctly,
but that model answered "I can't answer that from this screen's help or
data". The UI showed this as an answer without sources. The answer quality
comes from the model, not from this tab.
