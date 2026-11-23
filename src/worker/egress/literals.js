import { isIP } from 'node:net';
import { sanitiseUrl } from '../../shared/egress/sanitiseUrl.js';

// Static, deliberately conservative literal evidence; never resolve names,
// execute source, resolve DNS, or open a destination. Unknown/dynamic strings
// remain for the later call-site analysis.
const NETWORK_CALL = /(?:\b(?:fetch|WebSocket|EventSource|XMLHttpRequest|Socket|TcpClient|TCPSocket)\s*|\b(?:https?|net|tls|dns|socket|requests|httpx|axios|urllib\.request|smtplib|Net::HTTP|TcpStream)\s*(?:\.|::)\s*[\w]+|\b(?:connect|Dial|DialContext|openConnection|sendBeacon|openExternal))\s*$/;
const CONFIG_PATH = /(?:\.(?:json|ya?ml|env)|(?:^|\/)\.env(?:\.[^/]*)?)$/i;

export function extractEgressLiterals({ text, paths = [] }) {
  if (typeof text !== 'string') return [];
  const rows = new Map();
  const lineStarts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') lineStarts.push(i + 1);
  const lineAt = offset => {
    let lo = 0;
    let hi = lineStarts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (lineStarts[mid] <= offset) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const add = (offset, kind, value, host = null, local = false) => {
    const line = lineAt(offset);
    rows.set(JSON.stringify([line, kind, value]), { line, kind, value, host, is_local: local ? 1 : 0 });
  };
  const addUrl = (offset, kind, raw) => {
    if (/\$\{|#\{|\{\{|[<>]/.test(raw)) return;
    const safe = sanitiseUrl(raw);
    if (safe) add(offset, kind, safe.url, safe.host, safe.local);
  };
  const destinations = (value, offset, network) => {
    for (const m of value.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>]+/gi)) addUrl(offset + m.index, 'url', m[0]);
    for (const policy of value.matchAll(/\bconnect-src\s+([^;\n]*)/gi)) {
      for (const m of policy[1].matchAll(/[^\s]+/g)) {
        const entry = m[0];
        const at = offset + policy.index + policy[0].indexOf(policy[1]) + m.index;
        if (entry.includes('://')) addUrl(at, 'csp', entry);
        else if (/^(?:'self'|'none'|\*|[a-z][a-z0-9+.-]*:|(?:\*\.)?[a-z0-9.-]+(?::[0-9*]+)?(?:\/[^?\s#@]*)?)$/i.test(entry)) {
          const safe = sanitiseUrl(`https://${entry.replace(/^\*\./, '')}`);
          add(at, 'csp', entry, /['*]|:$/.test(entry) ? null : safe?.host ?? null, safe?.local);
        }
      }
    }
    const bare = value.trim();
    const ip = bare.replace(/^\[|\]$/g, '');
    if (isIP(ip)) {
      const safe = sanitiseUrl(`http://${isIP(ip) === 6 ? `[${ip}]` : ip}`);
      add(offset, 'ip', ip.toLowerCase(), safe?.host ?? ip, safe?.local);
    } else if (network && /^(?:localhost|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*)(?::\d+)?$/i.test(bare)) {
      const safe = sanitiseUrl(`http://${bare}`);
      if (safe) add(offset, 'host', bare.toLowerCase(), safe.host, safe.local);
    }
  };

  // Walk strings and comments once. Parenthesis context recognises multiline
  // network arguments without treating unrelated nearby log messages as hosts.
  const tokens = /\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|`(?:\\[\s\S]|[^`\\])*`|[()]/g;
  const stack = [];
  let code = '';
  let end = 0;
  let masked = '';
  for (const m of text.matchAll(tokens)) {
    code += text.slice(end, m.index);
    masked += text.slice(end, m.index);
    const token = m[0];
    if (token === '(') { stack.push(NETWORK_CALL.test(code) || stack.at(-1) === true); code = ''; masked += token; }
    else if (token === ')') { stack.pop(); code = ''; masked += token; }
    else if (/^["'`]/.test(token)) {
      destinations(token.slice(1, -1), m.index + 1, stack.at(-1));
      masked += token;
      code += ' STRING ';
    } else {
      masked += token.replace(/[^\n]/g, ' ');
      code += ' ';
    }
    end = m.index + token.length;
  }
  masked += text.slice(end);
  const env = /\bprocess\s*\.\s*env\s*\.\s*([A-Za-z_][\w]*)|\b(?:os\.environ|ENV)\s*\[\s*['"]([A-Za-z_][\w]*)['"]\s*\]|\bos\.(?:environ\.get|Getenv)\s*\(\s*['"]([A-Za-z_][\w]*)['"]/g;
  for (const m of masked.matchAll(env)) add(m.index, 'env_name', m[1] ?? m[2] ?? m[3]);
  if (paths.some(p => CONFIG_PATH.test(p))) {
    for (const m of text.matchAll(/(?:^|[\n{,])\s*(?:export\s+)?["']?([A-Za-z_][\w.-]*_(?:URL|HOST|ENDPOINT|DSN|BASE))["']?\s*[:=]/g)) {
      add(m.index + m[0].indexOf(m[1]), 'config_key', m[1]);
    }
    // .env and YAML allow unquoted URLs. Only literal URLs are read; other
    // config values are neither resolved nor retained.
    for (const m of text.matchAll(/[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>]+/gi)) addUrl(m.index, 'url', m[0]);
  }
  return [...rows.values()].sort((a, b) => a.line - b.line);
}
