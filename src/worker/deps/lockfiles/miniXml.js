// Minimal XML reader for pom.xml (DEPHL-002).
//
// Enough XML for Maven POMs: elements, attributes (read but unused), text,
// comments, CDATA, processing instructions, a DOCTYPE without an internal
// subset, and the five predefined plus numeric character entities. Namespace
// prefixes are dropped from element names. Throws on mismatched or unclosed
// tags, so a truncated pom is reported as malformed.

/**
 * @typedef {{name: string, children: XmlElement[], text: string}} XmlElement
 *   text: the element's own character data, concatenated (child elements excluded)
 */

/** Start tag after its `<`: name, attributes, optional self-closing slash. Sticky. */
const START_TAG = /([A-Za-z_][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;

const NAMED_ENTITIES ={ lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (whole, ref) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[ref] ?? whole;
  });
}

function localName(qname) {
  const colon = qname.indexOf(':');
  return colon === -1 ? qname : qname.slice(colon + 1);
}

/**
 * Parses an XML document into its root element.
 *
 * @param {string} text
 * @returns {XmlElement}
 */
export function parseXml(text) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const stack = [];
  let root = null;
  let i = 0;

  const fail = (msg) => {
    const line = src.slice(0, i).split('\n').length;
    throw new Error(`XML: ${msg} (line ${line})`);
  };
  const skipPast = (marker, what) => {
    const end = src.indexOf(marker, i);
    if (end === -1) fail(`unterminated ${what}`);
    const body = src.slice(i, end);
    i = end + marker.length;
    return body;
  };
  const addText = (s) => {
    if (stack.length > 0) stack[stack.length - 1].text += s;
    else if (s.trim() !== '') fail('text outside the root element');
  };

  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      addText(decodeEntities(src.slice(i)));
      break;
    }
    if (lt > i) addText(decodeEntities(src.slice(i, lt)));
    i = lt;

    if (src.startsWith('<!--', i)) {
      i += 4;
      skipPast('-->', 'comment');
    } else if (src.startsWith('<![CDATA[', i)) {
      i += 9;
      addText(skipPast(']]>', 'CDATA section'));
    } else if (src.startsWith('<?', i)) {
      i += 2;
      skipPast('?>', 'processing instruction');
    } else if (src.startsWith('<!', i)) {
      if (stack.length > 0 || root) fail('unexpected declaration');
      i += 2;
      const body = skipPast('>', 'declaration');
      if (body.includes('[')) fail('DOCTYPE internal subsets are not supported');
    } else if (src.startsWith('</', i)) {
      i += 2;
      const name = skipPast('>', 'end tag').trim();
      const open = stack.pop();
      if (!open) fail(`unexpected </${name}>`);
      if (open.qname !== name) fail(`</${name}> does not close <${open.qname}>`);
    } else {
      i += 1;
      START_TAG.lastIndex = i;
      const m = START_TAG.exec(src);
      if (!m) fail('malformed start tag');
      i += m[0].length;
      const el = { name: localName(m[1]), qname: m[1], children: [], text: '' };
      if (stack.length > 0) stack[stack.length - 1].children.push(el);
      else if (root) fail('more than one root element');
      else root = el;
      if (m[3] !== '/') stack.push(el);
    }
  }

  if (stack.length > 0) fail(`<${stack[stack.length - 1].qname}> is not closed`);
  if (!root) throw new Error('XML: no root element');
  return root;
}

/** The first child element named `name`, or undefined. */
export function child(el, name) {
  return el?.children.find((c) => c.name === name);
}

/** All child elements named `name`. */
export function children(el, name) {
  return el ? el.children.filter((c) => c.name === name) : [];
}

/** The trimmed text of the child element named `name`, or null when it is absent or empty. */
export function childText(el, name) {
  const c = child(el, name);
  const t = c ? c.text.trim() : '';
  return t === '' ? null : t;
}
