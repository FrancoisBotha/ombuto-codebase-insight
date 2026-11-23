# TOOLS-009: Settings > MCP tab, checked in the running app

Run 2026-11-23 on jefffinance with `mcp-shot.mjs` (throwaway userData; the
Electron process ended itself with `app.exit(0)`). The script opens the repo,
waits for the analysis, turns tool access on with the `source` scope off,
opens Settings > MCP and takes screenshots.

`result.json`:
- the tabs are General, Prompts and MCP;
- the MCP tab has 5 setup steps;
- the Available tools table lists all 19 registry tools;
- `search_code` and `read_file` are marked scope off;
- General no longer has the AI tool access section.

Screenshots:
- `mcp-top.png`: the instructions;
- `mcp-section.png`: the agent setup and recent calls;
- `mcp-tools.png`: the tools table;
- `mcp-tools-scope-off.png`: the source tools dimmed.

Full suite: 62 failures, the same count as the tree without this change, and
the 12 new tests pass. The one file that differed between the two runs
(`snapshotRetention`) passes when run alone.
