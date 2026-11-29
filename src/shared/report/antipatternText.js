// The anti-pattern checked/empty sentence (QFP-004, epic 51 FR-252), shared
// by the Code Quality panel, the HTML and Markdown reports, the help context
// and the Ask context, so they all say the same thing. Pure: no I/O.
//
//   - No rule applies to the repository's languages: say nothing was checked,
//     never "Nothing worth flagging".
//   - Rules ran and found nothing: "Checked N functions against M rules.
//     Nothing worth flagging."
//   - Rules ran and found something: only what was checked.

export const NO_ANTIPATTERN_RULE_TEXT = "No anti-pattern rule applies to this repository's languages yet, so nothing was checked.";

const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * What the anti-pattern rules checked, as one sentence.
 *
 * @param {{functions?: number, rules?: number, findings?: number}} [checked]
 *   functions checked, rules that apply, and findings shown
 * @returns {string}
 */
export function antipatternCheckedText({ functions, rules, findings } = {}) {
  const r = count(rules);
  if (r === 0) return NO_ANTIPATTERN_RULE_TEXT;
  const checked = `Checked ${plural(count(functions), 'function')} against ${plural(r, 'rule')}.`;
  return count(findings) > 0 ? checked : `${checked} Nothing worth flagging.`;
}
