// AI-assisted markers on diagram exports (AIDIAG-008, epic 18, NFR-036).
// Pure module, no I/O: shared by the Diagrams screen
// (src/renderer/views/DiagramsView.vue) and the SVG / PNG builder
// (src/renderer/lib/diagramSvg.js).
//
// An AI-assisted diagram is a diagram model built from the validated JSON the
// model returned, rendered by the Epic 17 generators like any computed
// diagram, with one extra field:
//   aiAssisted: { provider, model, commit? }
// commit falls back to the model's commitSha. A model without it (or with
// null / false) is computed and exports exactly as before.
//
// Markers:
//   .mmd   '%% ' comment lines at the top. When the generator writes YAML
//          front matter (a title), Mermaid needs '---' on the first line, so
//          the header goes straight after it as '# ' YAML comment lines.
//   .puml  "' " comment lines before @startuml.
//   .svg   a footer note under the drawing (diagramSvg); the .png is
//          rasterised from that SVG, so it carries the same note.
// The model never writes Mermaid or PlantUML: the text after the header is
// the Epic 17 generator output, byte for byte.
//
// Escaping (NFR-032, NFR-036): provider, model and commit are untrusted. Each
// is reduced to one line (cleanText) and, in the text formats, written with
// the format's label escaping (mermaidText / plantUmlText), so no value can
// end the comment line, start a directive, or carry '@enduml'. The SVG
// footer escapes it as XML text.
import { toMermaid, toPlantUml } from './diagramSource.js';
import { cleanText, mermaidText, plantUmlText } from './diagramText.js';

/** Fixed note on every AI-assisted export (the prototype notice strip, in short). */
export const AI_NOTICE = 'Structure traced from code. Labels and grouping written by AI. Check against source before sharing.';

/** Lines in the header comment: title, provider, model, commit, notice. */
export const AI_HEADER_LINE_COUNT = 5;

const MAX_FIELD = 120;
const field = (v) => [...cleanText(v)].slice(0, MAX_FIELD).join('').trim();

/**
 * The AI-assisted marker of a diagram model as plain one-line strings, or
 * null for a computed diagram.
 *
 * @param {object|null} model
 * @returns {{provider: string, model: string, commit: string}|null}
 */
export function aiAssistedInfo(model) {
  const a = model?.aiAssisted;
  if (!a || typeof a !== 'object') return null;
  return {
    provider: field(a.provider) || 'unknown',
    model: field(a.model) || 'unknown',
    commit: field(a.commit ?? model.commitSha) || 'unknown',
  };
}

/** The footer note: 'AI-assisted diagram · Provider: … · Model: … · Commit: …'. */
export function aiMarkerText(info) {
  if (!info) return '';
  return `AI-assisted diagram · Provider: ${info.provider} · Model: ${info.model} · Commit: ${info.commit}`;
}

/**
 * The header comment lines for a text format, without line ends.
 *
 * @param {{provider: string, model: string, commit: string}} info
 * @param {'mermaid'|'plantuml'} format
 * @param {{yaml?: boolean}} [opts]  yaml: Mermaid front-matter comments ('# ')
 */
export function aiHeaderLines(info, format, { yaml = false } = {}) {
  const esc = format === 'plantuml' ? plantUmlText : mermaidText;
  const prefix = format === 'plantuml' ? "' " : yaml ? '# ' : '%% ';
  return [
    'AI-assisted diagram',
    `Provider: ${esc(info.provider, 'unknown')}`,
    `Model: ${esc(info.model, 'unknown')}`,
    `Commit: ${esc(info.commit, 'unknown')}`,
    AI_NOTICE,
  ].map((l) => `${prefix}${l}`);
}

/**
 * Generator text with the AI-assisted header when `model` is AI-assisted;
 * the text unchanged otherwise (and null stays null).
 *
 * @param {string|null} text  Epic 17 generator output for `model`
 * @param {'mermaid'|'plantuml'} format
 * @param {object} model
 */
export function withAiHeader(text, format, model) {
  if (typeof text !== 'string') return text ?? null;
  const info = aiAssistedInfo(model);
  if (!info) return text;
  if (format === 'mermaid' && text.startsWith('---\n')) {
    return `---\n${aiHeaderLines(info, 'mermaid', { yaml: true }).join('\n')}\n${text.slice(4)}`;
  }
  return `${aiHeaderLines(info, format).join('\n')}\n${text}`;
}

/**
 * The .mmd / .puml file text for a diagram: the Epic 17 generator output,
 * with the AI-assisted header for AI-assisted diagrams. null when the format
 * can't express the type (PlantUML and the git graph).
 *
 * @param {object} model
 * @param {'mermaid'|'plantuml'} format
 * @param {{direction?: 'LR'|'TB', title?: boolean}} [options]
 * @returns {string|null}
 */
export function exportSource(model, format, options) {
  const out = format === 'plantuml' ? toPlantUml(model, options) : toMermaid(model, options);
  return out.supported ? withAiHeader(out.text, format === 'plantuml' ? 'plantuml' : 'mermaid', model) : null;
}
