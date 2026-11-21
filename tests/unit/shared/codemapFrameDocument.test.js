// CMAP-005 (epic 26 §3 "Map tab (sandboxed)", FR-165, NFR-049): the document the
// Map frame shows. Insight's CSP meta tag comes first, then window.CODEMAP (the
// validated JSON plus its computed object, serialised so no value can end the
// script), then the model's HTML. The frame is sandboxed with allow-scripts only.
import { describe, it, expect } from 'vitest';
import {
  CODEMAP_FRAME_CSP,
  CODEMAP_FRAME_SANDBOX,
  CODEMAP_FRAME_SCHEME,
  buildCodemapFrameDocument,
  serializeForScript,
  codemapFrameUrl,
  parseCodemapFrameUrl,
} from '../../../src/shared/codemap/frameDocument.js';

const DATA = {
  overview: { what_it_does: 'Tracks </script><script>alert(1)</script> spending', start_here: [] },
  nodes: [{ id: 'api', path: 'src/api', summary: 'line\u2028sep\u2029para & <b>' }],
  edges: [],
  flows: [],
  computed: { nodes: { api: { reach: 3, chokepoints: 1, testedShare: 0.5 } }, edges: [], flows: {} },
};

describe('the Map frame sandbox and CSP (AC1)', () => {
  it('sandboxes with allow-scripts only: no same origin, top navigation, popups or forms', () => {
    expect(CODEMAP_FRAME_SANDBOX).toBe('allow-scripts');
    expect(CODEMAP_FRAME_SANDBOX).not.toMatch(/same-origin|top-navigation|popups|forms/);
  });

  it('uses the CSP of the epic exactly', () => {
    expect(CODEMAP_FRAME_CSP).toBe("default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:");
  });
});

describe('buildCodemapFrameDocument (AC1)', () => {
  const html = '<!doctype html><html><head><title>Map</title></head><body><div id="app"></div><script>draw(window.CODEMAP)</script></body></html>';
  const doc = buildCodemapFrameDocument(DATA, html);

  it('puts the CSP meta tag before anything else, then window.CODEMAP, then the model HTML', () => {
    const csp = doc.indexOf(`<meta http-equiv="Content-Security-Policy" content="${CODEMAP_FRAME_CSP}">`);
    const inject = doc.indexOf('window.CODEMAP =');
    const model = doc.indexOf('<div id="app"></div>');
    expect(csp).toBeGreaterThan(-1);
    expect(doc.slice(0, csp)).not.toMatch(/<script|<link|<img|<style/i);
    expect(inject).toBeGreaterThan(csp);
    expect(model).toBeGreaterThan(inject);
    expect(doc.endsWith(html)).toBe(true);
  });

  it('injects the validated JSON with its computed object, recoverable exactly', () => {
    const m = /window\.CODEMAP = (.*?);<\/script>/s.exec(doc);
    expect(m).not.toBeNull();
    expect(JSON.parse(m[1])).toEqual(DATA);
    expect(JSON.parse(m[1]).computed.nodes.api.reach).toBe(3);
  });

  it('serialises safely: model text cannot close the script or open a tag', () => {
    const m = /<script>window\.CODEMAP = (.*?);<\/script>/s.exec(doc);
    expect(m[1]).not.toMatch(/[<>&\u2028\u2029]/);
    // Only Insight's own script, the model's script and the closing tags exist.
    expect(doc.split('</script>').length - 1).toBe(2);
  });

  it('serializeForScript escapes <, >, &, U+2028 and U+2029 and round-trips', () => {
    const s = serializeForScript({ a: '</script><!-- & \u2028 \u2029' });
    expect(s).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(s)).toEqual({ a: '</script><!-- & \u2028 \u2029' });
    expect(serializeForScript(undefined)).toBe('null');
  });

  it('without data injects null, and without HTML the document holds no model markup', () => {
    expect(buildCodemapFrameDocument(null, '')).toContain('window.CODEMAP = null;');
    expect(buildCodemapFrameDocument(DATA, null)).toMatch(/<\/script>$/);
  });
});

describe('the Map frame URL', () => {
  it('names a stored map by id on the codemap-frame scheme', () => {
    expect(CODEMAP_FRAME_SCHEME).toBe('codemap-frame');
    expect(codemapFrameUrl(7)).toBe('codemap-frame://map/7');
    expect(parseCodemapFrameUrl('codemap-frame://map/7')).toBe(7);
    expect(parseCodemapFrameUrl('codemap-frame://map/7?k=2')).toBe(7);
  });

  it('rejects anything else', () => {
    for (const u of ['codemap-frame://map/x', 'codemap-frame://map/-1', 'codemap-frame://other/7', 'https://map/7', 'codemap-frame://map/7/../8', '', null]) {
      expect(parseCodemapFrameUrl(u), String(u)).toBeNull();
    }
    expect(() => codemapFrameUrl('x')).toThrow();
  });
});
