// The four sections of an egress explanation (EGRS-007, epic 35 §3 "Explain a
// destination"). The prompt (explain.egress in src/main/ai/prompts/
// promptRegistry.js) asks for them under these headings; main stores the
// answer in ai_explanation.body_md with the headings normalised, and main and
// the renderer split it back into fields with parseEgressExplanation.

/** The sections, in the order they are asked for and shown. */
export const EGRESS_EXPLAIN_SECTIONS = Object.freeze([
  Object.freeze({ key: 'service', heading: 'Service' }),
  Object.freeze({ key: 'purpose', heading: 'Why the code calls it' }),
  Object.freeze({ key: 'data', heading: 'Data sent' }),
  Object.freeze({ key: 'trigger', heading: 'What triggers it' }),
]);

// Lenient heading matchers: "### Service", "**Service:**", "Service:", "2. Data sent", …
const ALIASES = {
  service: ['service', 'the service'],
  purpose: ['why the code calls it', 'why', 'purpose', 'why it is called'],
  data: ['data sent', 'what data is sent', 'what data appears to be sent', 'data'],
  trigger: ['what triggers it', 'trigger', 'triggers', 'when it runs'],
};

const LEAD = String.raw`^\s*(?:[-*]\s+)?(?:\d+[.)]\s*)?`;
const NAME = String.raw`([A-Za-z][A-Za-z ]{0,40}?)`;
const HEADINGS = [
  new RegExp(`${LEAD}#{1,6}\\s*${NAME}\\s*:?\\s*$`), // ### Service
  new RegExp(`${LEAD}(?:\\*\\*|__)${NAME}\\s*:?\\s*(?:\\*\\*|__)\\s*:?\\s*(.*)$`), // **Service:** text
  new RegExp(`${LEAD}${NAME}\\s*:\\s*(.*)$`), // Service: text
];

/** { key, rest } when the line is the heading of a section, else null. */
function headingKey(line) {
  for (const re of HEADINGS) {
    const m = re.exec(line);
    if (!m) continue;
    const name = m[1].trim().toLowerCase();
    for (const [key, names] of Object.entries(ALIASES)) if (names.includes(name)) return { key, rest: (m[2] ?? '').trim() };
  }
  return null;
}

/**
 * The four fields of an egress explanation: { service, purpose, data, trigger },
 * each the trimmed section text or null when the answer has no such section.
 */
export function parseEgressExplanation(bodyMd) {
  const out = { service: null, purpose: null, data: null, trigger: null };
  const buf = {};
  let current = null;
  for (const line of String(bodyMd ?? '').split('\n')) {
    const h = headingKey(line);
    if (h && !(h.key in buf)) {
      current = h.key;
      buf[current] = h.rest ? [h.rest] : [];
      continue;
    }
    if (current) buf[current].push(line);
  }
  for (const key of Object.keys(out)) {
    const text = (buf[key] ?? []).join('\n').trim();
    out[key] = text === '' ? null : text;
  }
  return out;
}

/** The answer rewritten with the canonical "### <heading>" sections; the text as it is when it has none. */
export function normaliseEgressExplanation(bodyMd) {
  const text = String(bodyMd ?? '').trim();
  const fields = parseEgressExplanation(text);
  if (EGRESS_EXPLAIN_SECTIONS.every((s) => fields[s.key] === null)) return text;
  return EGRESS_EXPLAIN_SECTIONS.map((s) => `### ${s.heading}\n${fields[s.key] ?? 'Not clear from the code.'}`).join('\n\n');
}
