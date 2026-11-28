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

### Investigate with tools

The **Investigate with tools** switch sits beside the provider pill. It is off by default, and Ask remembers it for each repository. With it off, Ask works as described above.

- *What it does.* With it on, the model chooses which queries to run against what Insight has stored about this repository: metrics, hotspots, chokepoints, history, the call graph and, with the **source** scope, file contents. It runs them as read-only tools: they can't change your analysis or your repo. While it works you see each step stream in, such as "Step 2 · list_chokepoints · 14 rows".
- *Steps.* The answer has a **Steps** list above its citations. Each step shows the tool, its arguments and the number of rows. Expand **Result** to see the rows as the tool returned them. A step about a file or a screen has a link that opens it in Files, Hotspots, Overview and so on. Claims about data cite the step they came from, such as `[step:2]`, and code claims cite lines as usual. Both are checked, and a crossed-out chip didn't check out. If none of an answer's citations check out, Ask asks the model once more, as it does without tools. A checked citation shows that the step or lines exist and hold the files named; it doesn't prove the model read them correctly, so open the step to confirm.
- *Bounds.* The model can make at most 8 tool calls and has 2 minutes. The tool results also have a budget sized to the model's context. When it reaches a bound, it is told to answer with what it has. Investigate is slower than Ask and uses more of the model's context, so small models may do it badly; a larger model helps.
- *Privacy with a remote provider.* With OpenRouter, the Direct API or a remote Ollama, every tool result passes the outbound guard before it is sent, just as Ask's snippets do. Each step then shows a guard chip: **Sent** (sent unchanged), **Redacted** (parts were redacted) or **Withheld** (blocked: the model only saw "[withheld by the outbound guard]"). Each check is logged in **What was sent** with the kind `tool`. Local providers send nothing, so they show no chip.
- *The source scope.* With **source** on, `read_file` can send any file of the analysed commit to a remote model. That is more of your code than Ask's snippets. To keep file contents back, turn off **source** in Settings → AI tool access: then `read_file`, `search_code` and `run_sql` on `raw_file_content` refuse. The scopes apply here and to external agents using the MCP server.

**Choosing a model.** Local models are unreliable at multi-step investigations: they may call the wrong tools or draw wrong conclusions, and may not cite lines. Check the Steps and citations. For complex questions use a stronger model: a hosted provider, or Claude Code with the Insight MCP server.

## What to do next

- Type a question in the box and press Enter, or click **Ask**. Shift+Enter adds a new line. Click **Stop** to stop an answer being written. A stopped answer is not saved.
- On an empty conversation, click one of the starter questions.
- Click a follow-up suggestion above the box to keep going.
- Click a citation chip to see its lines in the preview pane.
- Use **Ask again with…** to re-run a question with another retrieval mode. The two answers appear side by side.
- When you come from **Ask** on Hotspots or **Ask About File** on Files, or press ⌘J there, the box is pre-filled and scoped to that file. Click the × on the file chip to ask about the whole repository instead.
- If an answer shows **What was sent**, click it to see that request in Settings.
- If Ask shows "Local AI runtime not installed", click **Install local AI runtime**, then download the model.

## Common questions

### Why does it say "No model downloaded yet."?

The built-in local model is not on your machine yet. Click the download button to fetch it once, or click **LLM Settings** to choose another provider. Only the model download uses the network.

If it says "Local AI runtime not installed" instead, the built-in model also needs the local AI runtime (node-llama-cpp), which an app installed with npx doesn't include. Click **Install local AI runtime** to download it once with your npm (the size is shown), then download the model. Ollama doesn't need it, and neither do cloud providers such as OpenRouter or Direct API: click **LLM Settings** to switch.

### What if the model fails to load or runs out of memory?

The error offers a button to switch to the smaller model, which needs about half the memory. You can also click **Retry** or open **LLM Settings**.

### What does "Ollama isn’t responding." mean?

Ollama is the active provider, but nothing answered at its endpoint. Start it with `ollama serve`, or switch provider in **LLM Settings**. Your question was not sent anywhere else.

### Why was my question blocked?

The outbound guard refused the request, or could not check it. Nothing was sent. The message gives the reason. Change the guard settings or the question, then ask again.

### Why is **Investigate with tools** disabled?

The active provider or model can't call tools. Hover the switch for the reason. Ollama needs a model that lists tool support, and the built-in model must support function calls. The local CLI providers can't call Insight's tools from inside the app: connect the CLI to the Insight MCP server in Settings → AI tool access instead.

### Why can't I see the cited lines?

The file is no longer in the analysed commit, so the preview pane can't show it. Re-analyse the repository and ask again to get citations for the current code.
