// Footer wording and the AI marker come from the HTML renderer so every
// export uses its exact defaults and disclosure text.
export { reportFooterText, AI_WRITTEN_MARK } from './reportHtml.js';

// Model timestamps use Unix seconds; section tables display ISO dates.
/**
 * A UTC calendar date "YYYY-MM-DD", or null. Numbers below 1e12 are Unix
 * seconds (the report model's timestamps), larger ones milliseconds.
 *
 * @param {number|string|Date|null|undefined} value
 */
export function formatReportDate(value) {
  let date = null;
  if (value instanceof Date) date = value;
  else if (typeof value === 'number' && Number.isFinite(value)) date = new Date(Math.abs(value) < 1e12 ? value * 1000 : value);
  else if (typeof value === 'string' && value.trim() !== '') date = new Date(value);
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}
