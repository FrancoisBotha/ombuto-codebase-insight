# Epic 28: Markdown Preview in Files (Formatted / Raw)

Status: TICKETS
Owner: human
Created: 2026-11-21
Last Updated: 2026-11-21
Depends On: epic_01_OPEN_AND_INVENTORY, epic_23_NAVIGATION_HISTORY

---

## 1. Purpose
Markdown files (`README.md`, `CHANGELOG.md`, docs folders) open in Files as
plain source text in the code pane. That suits reviewing the source. It is
a poor way to read documentation, and docs are often the first thing a user
opens in an unfamiliar repo.

This epic adds a **Formatted / Raw** switch to the Files code pane for
Markdown files. Formatted mode renders the document. Raw mode is today's
code view, with every line-based feature: heat gutter, blame strip, secret
markers, line highlight and go-to-line.

**Working increment:** The user opens `README.md` in Files and it shows
formatted, with headings, lists, tables, code blocks and links. They click
**Raw** and see the source with line numbers, blame and heat, then click
**Formatted** to switch back. A relative link such as `docs/setup.md` opens
that file in Files. Opening a Markdown file at a line (a TODO, or a secret
finding) opens it in Raw mode with that line highlighted.

## 2. User Story
As a user reading a repository's documentation in Files,
I want to switch a Markdown file between formatted and raw views,
So that I can read the docs comfortably and still inspect the source lines
when I need to.

## 3. Scope
- **In Scope:**
  - **Which files.** The switch appears when the open file's language is
    `markdown` (`.md`, `.markdown`, `.mdx` as text). It is hidden for
    binary files and for files too large to show.
  - **The switch.** A two-button segmented control, **Formatted** and
    **Raw**, in the code pane's legend bar, left of "⌘G go to line · ⌘F
    find".
    - Formatted mode hides the heat, blame and secret legends and the
      ⌘G / ⌘F hint, since those apply only to Raw mode.
    - The header's Call graph button stays disabled in both modes, as it
      is for any file without functions.
  - **Default and memory.**
    - Markdown files open Formatted by default.
    - The choice is a Files location key (`fview`: `'formatted'` |
      `'raw'`), so Back and Forward (epic 23) restore it. Add it to the
      Files entry of the store's location-key list.
    - The last choice carries over to the next Markdown file opened in
      the session. It is not persisted across restarts.
  - **Line-targeted opens force Raw.** `store.openFileAt(path, start, end)`
    on a Markdown file sets `fview: 'raw'`, so the highlighted lines,
    finding panel and scroll target work as today. This covers TODOs,
    secret findings, dead code, clone locations and citations. The user
    can switch to Formatted afterwards.
  - **Safe rendering (NFR-056).** Repo content is untrusted, the same as
    AI answers (NFR-016).
    - The renderer produces plain data, and Vue draws it through text
      interpolation only: no `v-html`, no `innerHTML`.
    - Raw HTML in the Markdown shows as literal text.
    - Nothing loads from the network. Remote images show as a placeholder
      with their alt text and URL as text.
    - Rendering makes no IPC calls beyond the file content Files already
      fetched.
  - **Markdown coverage.** Extend the existing in-house parser
    (`src/renderer/lib/askMarkdown.js`) with a document mode. The current
    Ask answer behaviour stays unchanged. Document mode adds:
    - GitHub-style tables, with column alignment;
    - horizontal rules;
    - nested lists, one level of indent at least;
    - task lists (`- [ ]` / `- [x]`, shown read-only);
    - `~~strike~~`;
    - autolinks (`<https://…>`);
    - headings with in-document anchors;
    - fenced code with the language label, using the existing code-block
      style (no syntax highlighting needed);
    - images: relative images show as a placeholder with their alt text
      (see Out of Scope).
  - **Links.**
    - **Relative links** to a file in the repo (`docs/setup.md`,
      `../src/index.js`) open that file in Files: resolve against the
      open file's folder and go through `go('file', { fsel })`. A
      `#L10` / `#L10-L20` suffix opens at those lines, which forces Raw.
    - **Anchor links** (`#installation`) scroll to the matching heading
      in Formatted mode.
    - **External links** (`http(s):`, `mailto:`) are shown with their
      target. Clicking one asks for confirmation, then opens it in the
      system browser through a new, narrow `shell:openExternal` IPC that
      allows only `http`, `https` and `mailto`. The app has no
      open-external path today.
    - Links to files that don't exist in the repo are shown muted, with a
      "Not in this commit" tooltip.
  - **Layout.** The formatted document scrolls in the code pane, with a
    readable maximum width (about 80ch), centred, on `var(--om-inset)`.
    It uses the sans-serif type scale, and keeps mono for code. The pane's
    right-hand tabs (Metrics, History, Dependencies, Summary) are
    unchanged.
- **Out of Scope:**
  - Rendering images from the repo (that needs blob-to-data-URL IPC and
    size limits) and loading any remote image.
  - Raw HTML rendering, even when sanitised; Mermaid or math blocks;
    footnotes; front matter as a table (front matter shows as a code
    block).
  - Formatted Markdown anywhere other than Files, for example Ask
    citations, the Help panel or diagram notes.
  - A side-by-side split view.
  - Editing.

## 4. Functional Requirements
1. FR-172: Markdown files in Files have a Formatted / Raw switch in the
   code pane. Formatted renders the document (headings, lists, nested and
   task lists, tables, quotes, rules, code blocks, links). Raw shows the
   source with every line-based feature. Markdown opens Formatted by
   default, the choice carries to the next Markdown file in the session
   and is restored by Back / Forward, and opening a file at specific lines
   always shows Raw. Relative links open the linked repo file in Files,
   anchors scroll to the heading, and external links open in the system
   browser after confirmation.

## 5. Non-Functional Requirements
1. NFR-056: Formatted Markdown is rendered without HTML injection: no
   `v-html` or `innerHTML`, raw HTML shown as text, and no network request
   (remote images are placeholders). A test renders a fixture containing
   `<script>`, `<img onerror>`, `javascript:` links and remote images, and
   asserts that none of them becomes an element, attribute or request.
   A 5,000-line Markdown file renders within 300 ms on a typical laptop.

## 6. UI/UX Notes
- Segmented control: match the Architecture header's Module Graph /
  C4 · Containers toggle, at legend-bar size.
  - Icons: `mdi-text-box-outline` for Formatted, `mdi-code-tags` for Raw.
  - Tooltips: "Show formatted (rendered) Markdown" and "Show the raw
    source with line numbers".
- Typography: h1 to h3 use the screen title scale. Paragraphs are .82rem
  sans at line-height 1.6. Tables use the app's table style, with a header
  row on `var(--om-card)` and borders `var(--om-border)`. Inline code uses
  the existing inline-code style.
- Links: in-repo links in `var(--om-mint)`; external links get an
  `mdi-open-in-new` glyph. The external confirmation names the full URL.
- Image placeholder: a dashed `var(--om-border)` box with
  `mdi-image-outline`, the alt text, and the source as muted mono text.

## 7. Data Model Impact
- None. Renderer only; `Schema.ddl` is untouched.

## 8. Integration Impact
- `src/renderer/lib/askMarkdown.js`: a document mode with the new block
  and inline types. Ask mode output is unchanged, and the existing Ask
  tests must still pass.
- A new `MarkdownDocument.vue` component, or a document variant of
  `AskMarkdown.vue`, renders the blocks.
- `src/renderer/views/FileView.vue`: the switch, the formatted pane and
  link handling.
- `src/renderer/stores/insightStore.js`:
  - `fview` state;
  - the Files location key;
  - `openFileAt` setting `fview: 'raw'`.
- `src/main/main.js` and the preload bridge: a new allow-listed
  `shell:openExternal` IPC (http, https and mailto only; anything else is
  rejected), with a unit test.
- Help: add the switch to `src/shared/help/screens/file.md` ("How to read
  it" and "What to do next").

## 9. Acceptance Criteria
- [ ] The application builds and runs. A repo's `README.md` opens
      Formatted, and the switch toggles between Formatted and Raw.
- [ ] Tables, nested and task lists, rules, code fences and headings
      render. Raw HTML and `javascript:` links in the source show as
      text.
- [ ] A relative link opens the target file in Files, and `#L10-L20`
      opens it at those lines in Raw. An anchor scrolls to the heading.
      An external link asks for confirmation and opens in the system
      browser.
- [ ] Opening a Markdown TODO from Code Quality, or a secret finding,
      shows Raw with the line highlighted.
- [ ] Back and Forward restore Formatted or Raw. The choice carries to the
      next Markdown file opened in the session.
- [ ] The NFR-056 injection and no-network test passes.
- [ ] `npx vitest run` passes.

## 10. Risks & Unknowns
- **Parser scope.** A hand-written parser won't match CommonMark exactly.
  That's acceptable: the goal is readable docs, not a perfect replica of
  GitHub. Unsupported syntax must degrade to visible text, never to
  missing content.
  - Using a library (for example `markdown-it`) would mean a new
    dependency plus an HTML sanitiser and `v-html`. That needs approval
    under the engineering guide, and it weakens the injection guarantee.
    This epic assumes the in-house parser.
- **Shared parser.** Ask relies on the current `askMarkdown.js` output.
  Keep document mode behind an option, and run the existing Ask tests in
  every ticket that touches the parser.
- **Large files.** Rendering a very long CHANGELOG at once could be slow.
  Measure against NFR-056 before adding chunked rendering.
- **Location keys.** Epic 23's coverage test must still pass once `fview`
  is added.

## 11. Dependencies
- epic_01_OPEN_AND_INVENTORY: Files view and file content.
- epic_23_NAVIGATION_HISTORY: location keys for Back and Forward.

## 12. References
- prd: docs/Product Requirements Document/PRD.md
- architecture: docs/Architecture/Architecture.md
- epic: epic_28_MARKDOWN_PREVIEW.md
- related: NFR-016 (safe rendering of AI Markdown), src/renderer/lib/askMarkdown.js

## 13. Implementation Notes
Suggested split:
1. Parser document mode: tables, rules, nested and task lists,
   strikethrough, autolinks, heading anchors and image tokens. Unit tests,
   including the NFR-056 injection fixture (renderer lib only).
2. `MarkdownDocument` component, safe rendering and the image placeholder,
   with component tests that assert no `v-html` and no requests.
3. Files switch: `fview` state and location key, the formatted pane,
   the legend-bar changes, and `openFileAt` forcing Raw.
4. Links: relative paths and `#L` ranges into Files, anchors, and external
   links with confirmation (plus the allow-listed IPC).
5. Closeout: help text for Files, the performance check on a large
   CHANGELOG, and regenerating the code map.
