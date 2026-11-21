// The fixed markers and the renderers of the content the prompt registry
// (./promptRegistry.js) fills in at request time: numbered snippets, skeleton
// lines, glossary blocks, the guard payload. They live here, next to the
// registry, because their text is part of what the model is told (epic 25
// NFR-048: no prompt text outside src/main/ai/prompts/). The flow modules
// re-export what their validators and callers use.

/** The line every stored hotspot explanation carries (explanations.withSuggestionLine). */
export const SUGGESTION_PREFIX = '💡 Suggestion:';

/** What the help chatbot must say when the material does not answer the question. */
export const CANNOT_ANSWER = "I can't answer that from this screen's help or data.";

/** The source markers a help answer cites. */
export const SOURCE_MARKERS = Object.freeze({
  help: '[help]',
  screenData: '[screen data]',
  glossary: (id) => `[glossary:${id}]`,
});

/** A code fence one backtick longer than the longest run of backticks in `text`. */
export function fence(text) {
  const longest = Math.max(2, ...(String(text).match(/`+/g) ?? []).map((m) => m.length));
  return '`'.repeat(longest + 1);
}

/** The header line of Ask snippet `n` (1-based). */
export function snippetHeader(n, s) {
  return `[${n}] ${s.path} (blob ${String(s.blobSha).slice(0, 7)}) lines ${s.startLine}-${s.endLine}`;
}

const list = (v) => (Array.isArray(v) ? v : []);

/** Ask: the numbered, fenced snippets. */
export function renderAskSnippets(snippets) {
  return list(snippets)
    .map((s, i) => {
      const f = fence(s.text);
      return `${snippetHeader(i + 1, s)}\n${f}\n${s.text}\n${f}`;
    })
    .join('\n\n');
}

/** Ask retry: one "- [n] header" line per snippet. */
export function renderAskSnippetList(snippets) {
  return list(snippets)
    .map((s, i) => `- ${snippetHeader(i + 1, s)}`)
    .join('\n');
}

/** Explanations: the numbered, fenced snippets of the analysed version. */
export function renderExplanationSnippets(snippets) {
  return list(snippets)
    .map((s, i) => {
      const f = fence(s.text);
      return `[${i + 1}] ${s.path} lines ${s.startLine}-${s.endLine}${s.label ? ` (${s.label})` : ''}\n${f}\n${s.text}\n${f}`;
    })
    .join('\n\n');
}

/** Diagrams: 'Showing 40 of 112 modules (the largest); the rest are left out to fit this model.' or null. */
export function truncationLine(completeness) {
  if (!completeness?.truncated) return null;
  return `Showing ${completeness.shown} of ${completeness.total} ${completeness.unit ?? 'elements'} (the largest); the rest are left out to fit this model.`;
}

function elementLine(e) {
  return JSON.stringify({ id: e.id, kind: e.kind, label: e.label, ...(e.detail ? { detail: e.detail } : {}), at: `${e.path}:${e.startLine}-${e.endLine}` });
}

function edgeLine(e) {
  return JSON.stringify({ id: e.id, from: e.from, to: e.to, kind: e.kind, ...(e.label ? { label: e.label } : {}), at: `${e.path}:${e.startLine}-${e.endLine}` });
}

/** Diagrams: one JSON line per skeleton element. */
export function renderSkeletonElements(elements) {
  return list(elements).map(elementLine).join('\n');
}

/** Diagrams: one JSON line per skeleton edge, or '(none)'. */
export function renderSkeletonEdges(edges) {
  const lines = list(edges).map(edgeLine);
  return lines.length ? lines.join('\n') : '(none)';
}

/** Diagrams: each snippet with the IDs it backs. */
export function renderDiagramSnippets(snippets) {
  const parts = [];
  for (const s of list(snippets)) parts.push(`--- ${s.path} lines ${s.startLine}-${s.endLine} (for ${s.ids.join(', ')})`, s.text);
  return parts.join('\n');
}

function glossaryBlock(m) {
  const lines = [`${m.name}: ${m.short}`, m.long];
  if (m.formula) lines.push(`Computed as: ${m.formula}`);
  return lines.join('\n');
}

/** Help: one "### Source [glossary:<id>]" block per glossary entry. */
export function renderGlossary(glossary) {
  return list(glossary)
    .map((m) => `### Source ${SOURCE_MARKERS.glossary(m.id)}\n${glossaryBlock(m)}`)
    .join('\n\n');
}

/** LLM guard: the outgoing messages, each with its index and role. */
export function renderGuardPayload(payload) {
  return list(payload)
    .map((m, i) => `[message ${i} · ${m.role}]\n${m.content}`)
    .join('\n\n');
}
