# Ask the Codebase

## What this screen shows

Ask the Codebase lets you ask questions about the open repository in plain English. The app searches the indexed code, gives the matching snippets to the AI model and writes an answer that cites files and line ranges. The chat is on the left. The right-hand pane shows the lines behind the citation you click.

Answers you have asked before reload when you come back to this screen. An answer that is still being written keeps going while you look at another screen.

## How to read it

- **Header.** The subtitle names the repository and commit the answers cite. The retrieval mode control picks how snippets are found: **Lexical** (words and symbols), **Semantic** (meaning) or **Hybrid** (both). A mode that isn't available is disabled, and hovering it gives the reason. The pill beside it shows the active model and provider.
- **AI answer.** Each answer is labelled **AI answer**, with the provider, the model and the retrieval mode it used. While the answer is being written you see the steps, such as searching the code index and checking citations.
- *Citations.* Chips such as `session.js:14–23` under an answer. A crossed-out chip means the cited lines were not found in the indexed code.
- *Snippets read.* Expand the snippets list to see every snippet the model read. A marker on a chip or snippet means it was **Found by meaning** (semantic search).
- **Footer.** "Grounded in N files · M lines read" tells you how much code backs the answer. Always verify before acting.
- *Preview pane.* The cited file with the cited lines highlighted.

## What to do next

- Type a question in the box and press Enter, or click **Ask**. Shift+Enter adds a new line. Click **Stop** to stop an answer being written. A stopped answer is not saved.
- On an empty conversation, click one of the starter questions.
- Click a follow-up suggestion above the box to keep going.
- Click a citation chip to see its lines in the preview pane.
- Use **Ask again with…** to re-run a question with another retrieval mode. The two answers appear side by side.
- When you come from **Ask** on Hotspots or **Ask About File** on Files, or press ⌘J there, the box is pre-filled and scoped to that file. Click the × on the file chip to ask about the whole repository instead.
- If an answer shows **What was sent**, click it to see that request in Settings.

## Common questions

### Why does it say "No model downloaded yet."?

The built-in local model is not on your machine yet. Click the download button to fetch it once, or click **LLM Settings** to choose another provider. Only the model download uses the network.

### What if the model fails to load or runs out of memory?

The error offers a button to switch to the smaller model, which needs about half the memory. You can also click **Retry** or open **LLM Settings**.

### What does "Ollama isn’t responding." mean?

Ollama is the active provider, but nothing answered at its endpoint. Start it with `ollama serve`, or switch provider in **LLM Settings**. Your question was not sent anywhere else.

### Why was my question blocked?

The outbound guard refused the request, or could not check it. Nothing was sent. The message gives the reason. Change the guard settings or the question, then ask again.

### Why can't I see the cited lines?

The file is no longer in the analysed commit, so the preview pane can't show it. Re-analyse the repository and ask again to get citations for the current code.
