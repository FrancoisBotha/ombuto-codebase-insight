// Settings → Local CLI helpers (epic 13 FR-082..FR-084, LCLI-006). Pure
// functions: the command template is an argument array in main (never a shell
// string); the pane edits it as one line of text, so these format and parse
// that line. Quoting is only for arguments with spaces, quotes or no text:
// nothing here is ever run by a shell.

/** The provider each CLI sends prompts to (the yellow note in the pane). */
export const CLI_VENDORS = Object.freeze({ 'cli:claude': 'Anthropic', 'cli:codex': 'OpenAI', 'cli:gemini': 'Google' });

const NEEDS_QUOTES = /[\s"\\]/;

/** ['-p', '--tools', ''] → '-p --tools ""'. */
export function formatCliTemplate(args) {
  if (!Array.isArray(args)) return '';
  return args
    .map((a) => {
      const s = String(a ?? '');
      return s === '' || NEEDS_QUOTES.test(s) ? `"${s.replace(/[\\"]/g, (c) => `\\${c}`)}"` : s;
    })
    .join(' ');
}

/**
 * '-p --tools "" --model "a b"' → { ok: true, args: ['-p', '--tools', '', '--model', 'a b'] },
 * or { ok: false, message } for an unclosed quote. Double quotes group, a
 * backslash escapes the next character inside them.
 */
export function parseCliTemplate(text) {
  const src = String(text ?? '');
  const args = [];
  let cur = '';
  let inArg = false;
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '\\' && i + 1 < src.length) {
        i += 1;
        cur += src[i];
      } else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') {
      quoted = true;
      inArg = true;
    } else if (/\s/.test(ch)) {
      if (inArg) args.push(cur);
      cur = '';
      inArg = false;
    } else {
      cur += ch;
      inArg = true;
    }
  }
  if (quoted) return { ok: false, message: 'The command template has an unclosed quote (").' };
  if (inArg) args.push(cur);
  return { ok: true, args };
}

/** Detection's signedIn (true | false | 'unknown') → the label; anything unsure is "Unknown". */
export function signedInLabel(signedIn) {
  if (signedIn === true) return 'Signed in';
  if (signedIn === false) return 'Not signed in';
  return 'Unknown';
}

/** A duration in ms → "1.8 s". */
export const secondsText = (ms) => `${(Math.max(0, Number(ms) || 0) / 1000).toFixed(1)} s`;
