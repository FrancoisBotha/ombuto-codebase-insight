# Share Report

## What this screen shows

Share Report builds a one-page health report for the analysed commit of the repository you have open. You can send it to people who don't use the app. The header says what it contains: metrics and file paths only, never source code. Secret values, masked previews and line content are never included.

The left column holds the section checklist, the AI narrative, the contributor names option and the README badges. The right side is a live preview of the report, exactly as the HTML and PDF exports will look. The header has the **HTML**, **PDF** and **Markdown** export buttons.

Before a repository has been analysed, the screen says "Analyse a repository first."

## How to read it

- **Include Sections**: Summary, Health breakdown, Trend, Top hotspots, Key risks, Code quality, Dependency health, Secrets, Architecture and AI narrative. A ticked section is in the preview and in every export. A section with no data for this repository (no previous analysis for Trend, no AI provider for the AI narrative) is greyed out, with the reason under it. The choice is remembered for each repository.
- **Health breakdown**: The health score, each subscore with its weight, and the formula version. A subscore that is switched off shows "off" with the reason.
- **Top hotspots** and **Key risks**: Files ranked by churn times complexity, and the risks grouped by severity, with their category and target.
- **Architecture**: The module graph drawn as a picture. A large graph shows only the biggest modules and says how many it left out.
- **✦ AI-written**: The mark on the AI narrative, a 3–5 sentence summary written from the report figures only, never from code. The row on the left shows its state: not generated (**Generate**), being written (**Cancel**), ready (**Regenerate**, with the provider and model) or unavailable (with the reason).
- **README Badges**: Badges for the health score, critical hotspots, import cycles and mapped tests, drawn on this machine with no external badge service. "mapped tests" is the share of source files with a mapped test, by naming or import convention. It is not line coverage. The badge file is still `tested-files.svg`. **Flat**, **Square** and **Large** change the style.
- The footer line under the report says which app version made it, on which date, which sections it includes, and whether contributor names are hidden.

## What to do next

- Tick or untick sections under **Include Sections** and watch the preview change.
- Click **HTML**, **PDF** or **Markdown** to export. The save dialog suggests `<repository>-health-<date>` in your Downloads folder. The Markdown export also saves the architecture picture as an SVG file next to it.
- Click **Generate** on the AI narrative row to add a written summary, then tick AI narrative to include it.
- Use **Copy SVG** or **Copy Markdown** on a badge, or tick the badges you want and click **Save badges…** to save them as SVG files in a folder you choose.

## Common questions

### Do the exported files need the internet?

No. The HTML file has its styles and pictures built in, with no scripts and no links to load. It uses your system fonts. The PDF is made from the same page with every network request blocked. Both open with the network off.

### Are contributor names in the report?

Not by default. Authors appear as "Contributor A", "Contributor B" and so on, with the same letter for the same person throughout the report. Tick **Include contributor names** to put the real names back. The footer then no longer says names are hidden. Hiding names doesn't make a report anonymous: in a small team, "Contributor A" may still be easy to recognise.

### Does generating the narrative again call the model every time?

No. The narrative is stored for this commit and this choice of sections and names. The preview and every later export reuse it without a new request. **Regenerate** writes a new one. With a remote provider, the request goes through the outbound guard like every other AI request.

### Are badge files written to my repository?

Never automatically. **Save badges…** writes only to the folder you pick. If that folder is inside the repository, the Markdown snippets use the path from the repository root. Otherwise they use just the file name. Badges show the analysed commit, so save them again after a new analysis.

### Why is the AI narrative greyed out?

No AI provider is set up. Choose one in Settings → LLM Provider (embedded, Ollama or a remote provider), then come back to Share Report.
