// The fixed markers and the renderers of the content the prompt registry
// (./promptRegistry.js) fills in at request time: numbered snippets, skeleton
// lines, glossary blocks, the guard payload. They live here, next to the
// registry, because their text is part of what the model is told (epic 25
// NFR-048: no prompt text outside src/main/ai/prompts/). The flow modules
// re-export what their validators and callers use.
import { entryPointTotalsText } from '../../../shared/report/entryPointTotals.js';

/** The line every stored hotspot explanation carries (explanations.withSuggestionLine). */
export const SUGGESTION_PREFIX = '💡 Suggestion:';

/** What the help chatbot must say when the material does not answer the question. */
export const CANNOT_ANSWER = "I can't answer that from this screen's help or data.";

/** What an Investigate answer must say when the tool results do not answer the question (TOOLS-007). */
export const INVESTIGATE_CANNOT_ANSWER = "I can't answer that from the Insight tool results.";

/** What a tool result blocked by the outbound guard is replaced with before it is sent (TOOLS-007). */
export const WITHHELD_BY_GUARD = '[withheld by the outbound guard]';

/** The strict step citation of an Investigate data claim (TOOLS-007). */
export const STEP_CITATION_FORMAT = '[step:N]';
export const STEP_CITATION_EXAMPLE = '[step:2]';

/** Why the Investigate loop stopped calling tools, as the model is told it. */
export const INVESTIGATE_BOUND_REASONS = Object.freeze({
  calls: 'the limit of {max} tool calls is reached',
  time: 'the time limit for tool calls is reached',
  budget: 'the tool-output budget for this model is used up',
});

/** Investigate: the bound reason sentence, `{max}` filled in. */
export function renderBoundReason(bound, values = {}) {
  const text = INVESTIGATE_BOUND_REASONS[bound] ?? INVESTIGATE_BOUND_REASONS.calls;
  return text.replace('{max}', String(values.maxToolCalls ?? 8));
}

/** Investigate: one step's summary, e.g. "list_chokepoints returned 14 rows (truncated)". */
export function renderStepSummary(_v, values = {}) {
  const tool = String(values.tool ?? '');
  if (values.status === 'withheld') return `${tool}: the result was withheld by the outbound guard`;
  if (values.status !== 'ok') return `${tool} failed (${values.status ?? 'error'})`;
  const n = Number.isInteger(values.rows) ? values.rows : 0;
  return `${tool} returned ${n} ${n === 1 ? 'row' : 'rows'}${values.truncated ? ' (truncated)' : ''}`;
}

/** The source markers a help answer cites. */
export const SOURCE_MARKERS = Object.freeze({
  help: '[help]',
  screenData: '[screen data]',
  glossary: (id) => `[glossary:${id}]`,
  // XLAP-029: an entry of the assumption register (src/shared/help/assumptions.json).
  assumption: (id) => `[assumption:${id}]`,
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

/** Ask: the context sources (EGRS-009), each its label and its text. */
export function renderAskContextSources(sources) {
  return list(sources)
    .filter((s) => s && typeof s.text === 'string' && s.text.trim() !== '')
    .map((s) => `${s.label}:\n${s.text}`)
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

/** Help (XLAP-029): one "### Source [assumption:<id>]" block per assumption-register entry. */
export function renderAssumptions(entries) {
  return list(entries)
    .map((e) => `### Source ${SOURCE_MARKERS.assumption(e.id)}\n${e.statement}\nWhy: ${e.why}\nEffect: ${e.effect}\nEnforced by: ${e.source}`)
    .join('\n\n');
}

/** Help: one "### Source [glossary:<id>]" block per glossary entry. */
export function renderGlossary(glossary) {
  return list(glossary)
    .map((m) => `### Source ${SOURCE_MARKERS.glossary(m.id)}\n${glossaryBlock(m)}`)
    .join('\n\n');
}

// --- Code map (epic 26 CMAP-002) ---------------------------------------------------

const fmtInt = (n) => String(Number(n ?? 0));

/**
 * Code map: the computed context (FR-173), from computedContext.js. `ctx` is
 * { commitSha, totalProd, totalTest, entryPoints: [{entryId, kind, label, path, line,
 * reachFiles}] (already in kind order), omittedEntryPoints, maxTokens,
 * topFiles: [{path, reachProd, chokepointCount, approximate}], topLimit,
 * chokepoints: [{path, entryPoints: [entryId], omitted}] }. The totals give
 * production and test entries apart (epic 51 FR-256).
 */
export function renderCodemapComputedContext(ctx) {
  const lines = [];
  const entries = list(ctx?.entryPoints);
  lines.push(`[computed by static analysis${ctx?.commitSha ? ` of commit ${String(ctx.commitSha).slice(0, 12)}` : ''}]`);
  lines.push(
    `Entry point totals: ${entryPointTotalsText(Number(ctx?.totalProd ?? 0), Number(ctx?.totalTest ?? 0))}. ` +
      'Test entries are not listed below and are not counted in reach or chokepoints.',
  );
  lines.push(`Production entry points (${fmtInt(entries.length + (ctx?.omittedEntryPoints ?? 0))}), by kind. Each line: entry_id | label | handler path:line | reach.`);
  if (entries.length === 0 && !ctx?.omittedEntryPoints) lines.push('(none found)');
  let kind = null;
  for (const e of entries) {
    if (e.kind !== kind) {
      kind = e.kind;
      lines.push(`${kind}:`);
    }
    lines.push(`- ${e.entryId} | ${e.label} | ${e.path}:${e.line} | reach ${fmtInt(e.reachFiles)} files`);
  }
  if (ctx?.omittedEntryPoints > 0) {
    lines.push(
      `(${fmtInt(ctx.omittedEntryPoints)} lower-reach production entry points left out to keep this context within ${Number(ctx.maxTokens ?? 0).toLocaleString('en-US')} estimated tokens.)`,
    );
  }
  lines.push('');
  const files = list(ctx?.topFiles);
  lines.push(`Files with the highest flow reach (top ${fmtInt(ctx?.topLimit ?? files.length)}): how many production entry points reach the file, and for how many it is a chokepoint.`);
  if (files.length === 0) lines.push('(none)');
  for (const f of files) {
    lines.push(`- ${f.path}: reach ${fmtInt(f.reachProd)} of ${fmtInt(ctx?.totalProd)} entry points, chokepoint for ${fmtInt(f.chokepointCount)}${f.approximate ? ' (approximate)' : ''}`);
  }
  lines.push('');
  const chokes = list(ctx?.chokepoints);
  lines.push('Chokepoint files: every path from the entry point to most of the files it reaches goes through the file. Each line lists the entry points it dominates.');
  if (chokes.length === 0) lines.push('(none)');
  for (const c of chokes) {
    const ids = list(c.entryPoints).join(', ');
    const more = c.omitted > 0 ? `${ids ? ', ' : ''}and ${fmtInt(c.omitted)} entry points left out above` : '';
    lines.push(`- ${c.path}: dominates ${ids}${more}`);
  }
  return lines.join('\n');
}

/** Code map, update mode: one line per affected flow, or '(none)'. */
export function renderCodemapAffectedFlows(flows) {
  const lines = list(flows).map((f) => `- ${f.id} "${f.name ?? ''}" (entry point ${f.entryPoint}) reaches changed ${list(f.files).join(', ')}`);
  return lines.length ? lines.join('\n') : '(none: no previous flow reaches a changed file)';
}

/** Code map: a module list, or '(none)'. */
export function renderModuleList(modules) {
  const l = list(modules);
  return l.length ? l.join(', ') : '(none)';
}

/** LLM guard: the outgoing messages, each with its index and role. */
export function renderGuardPayload(payload) {
  return list(payload)
    .map((m, i) => `[message ${i} · ${m.role}]\n${m.content}`)
    .join('\n\n');
}
