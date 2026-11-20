# Share Report

## What this screen shows

Share Report is a preview of a health report you can share with people who don't use the app. The header says what it contains: metrics and file paths only, with no source code.

This screen is still a prototype. A banner under the header reads "Prototype — this screen shows sample data, not your repository". The report, the badges and the numbers on it are sample data. They do not come from the repository you have open.

## How to read it

- **Include Sections**: A checklist on the left: "Executive summary", "Health breakdown", "Top hotspots", "Key risks", "Dependency health" and "AI narrative". A ticked box shows that section in the preview.
- **README Badges**: Sample badges for health, hotspots, cycles and coverage. Each badge has the Markdown snippet you would paste into a README. The "Flat", "Square" and "Large" buttons change the badge style.
- Report preview: The white page on the right. Its header has the title **Codebase Health Report**, the repository, branch, commit and date, and a health score with its band.
- **Health Breakdown**: One bar per subscore. Green is a good score, amber is fair and red is poor.
- **Top Hotspots**: Files ranked by churn times complexity, with their commit count and complexity.
- **Key Risks**: Risks tagged **CRITICAL** or **WARNING**.
- **Dependency Health**: A one-line summary of direct packages, vulnerabilities, outdated versions and licence changes.
- **✦ AI narrative**: A short written summary in a dashed indigo box. The footer notes that sections marked ✦ are AI-written.

## What to do next

- Tick or untick items under **Include Sections** to see how the report changes.
- Switch between "Flat", "Square" and "Large" to compare badge styles.
- Click the copy button (**Copy Markdown**) next to a badge to copy its snippet. A check mark confirms the copy. The snippet points at the sample badge.
- For real figures on your repository, use Overview for the health score and subscores, Hotspots for risky files, and Dependencies for package health.

## Common questions

### Why doesn't the report show my repository?

This screen has not been connected to your analysis yet. Everything on it is sample data, as the **Prototype** banner says. Use the other screens to see your repository's real metrics.

### Do the PDF, HTML and Markdown buttons save a file?

Not yet. In this prototype the "PDF", "HTML" and "Markdown" buttons only show a message. No file is written.

### Are the badge files written to my repository?

Not by this screen in its current form. The text under the badges describes the planned behaviour: SVG files in `.insight/badges/` that refresh on each analysis, with no external badge service.

### What does the ✦ mark mean?

It marks AI-written text. In the preview only the "AI narrative" section carries it. Every other section is made of metrics.
