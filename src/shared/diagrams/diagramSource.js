// Diagram source text (CDIAG-008, FR-116, FR-117, NFR-032): Mermaid and
// PlantUML generated from the computed diagram models
// (src/shared/diagrams/diagramModel.js) by our own code; the mermaid
// library is not used. Read by Mermaid Source, Copy Mermaid and the .mmd /
// .puml exports. Pure module, no I/O.
//
// Every generator returns { supported, text, reason }:
//   supported  false when the format has no equivalent for the type (PlantUML
//              and the git graph); text is then null and reason says why
//   text       the source, '\n'-terminated, byte-identical for the same model
//              and options (FR-116)
// Options: { direction: 'LR' | 'TB' (flowcharts and component diagrams,
// default 'LR'), title: boolean (default true) }.
import { mermaidLines } from './mermaid.js';
import { plantUmlLines, PLANTUML_UNSUPPORTED } from './plantuml.js';
import { normaliseOptions } from './diagramText.js';

/** Text formats, in export-menu order. */
export const DIAGRAM_FORMATS = Object.freeze(['mermaid', 'plantuml']);

/** File extension per format. */
export const FORMAT_EXTENSIONS = Object.freeze({ mermaid: 'mmd', plantuml: 'puml' });

/**
 * Whether `format` can express a diagram of `type`, and if not, why: for
 * disabling an export with a reason (FR-117) before building the text.
 *
 * @param {string} type
 * @param {string} format
 * @returns {{supported: boolean, reason: string|null}}
 */
export function formatSupport(type, format) {
  if (!DIAGRAM_FORMATS.includes(format)) return { supported: false, reason: `Unknown diagram format: ${String(format)}` };
  if (format === 'plantuml' && Object.hasOwn(PLANTUML_UNSUPPORTED, type)) return { supported: false, reason: PLANTUML_UNSUPPORTED[type] };
  return { supported: true, reason: null };
}

/** Mermaid source for a diagram model. */
export function toMermaid(model, options) {
  return { supported: true, text: mermaidLines(model, normaliseOptions(options)), reason: null };
}

/** PlantUML source for a diagram model; unsupported for the git graph. */
export function toPlantUml(model, options) {
  const text = plantUmlLines(model, normaliseOptions(options));
  if (text === null) return { supported: false, text: null, reason: PLANTUML_UNSUPPORTED[model.type] };
  return { supported: true, text, reason: null };
}

/**
 * Source text of a diagram in a format, with the file extension.
 *
 * @param {object} model
 * @param {'mermaid'|'plantuml'} format
 * @param {{direction?: 'LR'|'TB', title?: boolean}} [options]
 * @returns {{format: string, extension: string|null, supported: boolean, text: string|null, reason: string|null}}
 */
export function diagramSource(model, format, options) {
  const support = formatSupport(model?.type, format);
  if (!support.supported && !DIAGRAM_FORMATS.includes(format)) return { format, extension: null, supported: false, text: null, reason: support.reason };
  const out = format === 'mermaid' ? toMermaid(model, options) : toPlantUml(model, options);
  return { format, extension: FORMAT_EXTENSIONS[format], ...out };
}
