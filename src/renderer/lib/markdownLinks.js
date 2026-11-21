// Markdown link targets in Files (epic 28 FR-172, MDPRV-005). Pure helpers
// used by views/FileView.vue for the formatted pane's link events:
// - relative links resolve against the open file's folder, with . and ..
//   normalised; a leading / means the repo root; a path that climbs above the
//   root resolves to nothing;
// - a resolved path not in the repo file list is "missing" (muted, inert);
// - #L10 / #L10-L20 give a line-targeted open, other fragments a heading anchor;
// - #anchor links scroll the formatted pane;
// - http, https and mailto links need confirmation before they open;
// - anything else (javascript:, data:, file:, protocol-relative, …) does
//   nothing. The href is re-classified here, so a token that claims a safe
//   kind for an unsafe target is still refused.
import { classifyLink } from './askMarkdown.js';

/**
 * Resolves `linkPath` against the folder of `fromFile` (both repo-relative,
 * '/'-separated). Returns the normalised repo path, or null when it is empty
 * or escapes the repo root.
 */
export function resolveRepoPath(fromFile, linkPath) {
  const link = String(linkPath ?? '').replace(/\\/g, '/');
  if (!link) return null;
  const fromDir = String(fromFile ?? '').replace(/\\/g, '/').split('/').slice(0, -1);
  const parts = link.startsWith('/') ? [] : fromDir.filter((p) => p && p !== '.');
  for (const seg of link.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.length ? parts.join('/') : null;
}

/** The set of file paths in a files:tree answer, or null without a tree. */
export function repoFileSet(tree) {
  if (!tree) return null;
  const out = new Set();
  const walk = (n) => {
    for (const c of n?.children ?? []) {
      if (c.type === 'dir') walk(c);
      else if (c.path) out.add(c.path);
    }
  };
  walk(tree);
  return out;
}

const EXTERNAL = /^(https?:\/\/[^/\s]|mailto:\S)/i;

/**
 * What a click on a Markdown link token does.
 * @param {object} token  a document-mode link token (askMarkdown.js)
 * @param {{ from: string, files: Set<string> | null }} ctx  the open file and
 *   the repo file list (null while it loads: nothing resolvable is missing)
 * @returns {{ action: 'open', path, start, end, anchor } | { action: 'missing', path }
 *   | { action: 'anchor', anchor } | { action: 'external', url } | { action: 'none' }}
 */
export function linkTarget(token, ctx = {}) {
  if (!token || token.type !== 'link' || typeof token.href !== 'string') return { action: 'none' };
  const cls = classifyLink(token.href);
  if (cls.kind === 'anchor') return cls.anchor ? { action: 'anchor', anchor: cls.anchor } : { action: 'none' };
  if (cls.kind === 'external') {
    const url = token.href.trim();
    return EXTERNAL.test(url) ? { action: 'external', url } : { action: 'none' };
  }
  if (cls.kind !== 'relative') return { action: 'none' };
  const path = resolveRepoPath(ctx.from, cls.path);
  if (!path) return { action: 'missing', path: null };
  if (ctx.files && !ctx.files.has(path)) return { action: 'missing', path };
  return { action: 'open', path, start: cls.start, end: cls.end, anchor: cls.anchor };
}
