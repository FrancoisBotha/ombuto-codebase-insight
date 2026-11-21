// CMAP-005 (epic 26 §3 "Map tab (sandboxed)", FR-165, NFR-049): the host side of
// the Map frame. Only {type: 'openFile', path, line?} with a path in the
// analysed tree is accepted; anything else is ignored. A missing or oversized
// map HTML gives a message pointing to the other tabs.
import { describe, it, expect } from 'vitest';
import { treePathSets, acceptFrameMessage, mapFrameState, MAP_OTHER_TABS } from '../../../src/renderer/lib/codemapFrame.js';

const TREE = {
  commitSha: 'a'.repeat(40),
  children: [
    { type: 'dir', name: 'src', path: 'src', children: [
      { type: 'file', name: 'index.js', path: 'src/index.js' },
      { type: 'dir', name: 'api', path: 'src/api', children: [{ type: 'file', name: 'routes.js', path: 'src/api/routes.js' }] },
    ] },
    { type: 'file', name: 'README.md', path: 'README.md' },
  ],
};
const sets = treePathSets(TREE);

describe('treePathSets', () => {
  it('collects the analysed tree files and folders', () => {
    expect([...sets.files].sort()).toEqual(['README.md', 'src/api/routes.js', 'src/index.js']);
    expect([...sets.dirs].sort()).toEqual(['src', 'src/api']);
    expect(treePathSets(null).files.size).toBe(0);
  });
});

describe('acceptFrameMessage (AC3)', () => {
  it('accepts openFile with a tracked path, with or without a line', () => {
    expect(acceptFrameMessage({ type: 'openFile', path: 'src/index.js' }, sets.files)).toEqual({ path: 'src/index.js', line: null });
    expect(acceptFrameMessage({ type: 'openFile', path: 'src/api/routes.js', line: 12 }, sets.files)).toEqual({ path: 'src/api/routes.js', line: 12 });
    expect(acceptFrameMessage({ type: 'openFile', path: './README.md', line: null }, sets.files)).toEqual({ path: 'README.md', line: null });
  });

  it('ignores every other shape', () => {
    const bad = [
      null,
      undefined,
      'openFile src/index.js',
      ['openFile', 'src/index.js'],
      { type: 'openfile', path: 'src/index.js' },
      { type: 'navigate', url: 'https://evil.example/' },
      { type: 'openFile' },
      { type: 'openFile', path: 42 },
      { type: 'openFile', path: 'src/missing.js' },
      { type: 'openFile', path: 'src' },
      { type: 'openFile', path: '../etc/passwd' },
      { type: 'openFile', path: '/etc/passwd' },
      { type: 'openFile', path: 'C:\\Windows\\win.ini' },
      { type: 'openFile', path: 'src/../src/index.js' },
      { type: 'openFile', path: 'src/index.js', line: 0 },
      { type: 'openFile', path: 'src/index.js', line: 1.5 },
      { type: 'openFile', path: 'src/index.js', line: '3' },
      { type: 'openFile', path: 'src/index.js', extra: true },
      { type: 'openFile', path: 'src/index.js', __proto__: { line: 3 }, toString: 1 },
    ];
    for (const d of bad) expect(acceptFrameMessage(d, sets.files), JSON.stringify(d) ?? String(d)).toBeNull();
  });

  it('ignores everything when the tree is not known', () => {
    expect(acceptFrameMessage({ type: 'openFile', path: 'src/index.js' }, new Set())).toBeNull();
    expect(acceptFrameMessage({ type: 'openFile', path: 'src/index.js' }, null)).toBeNull();
  });
});

describe('mapFrameState (AC5)', () => {
  it('shows the frame for a stored map with HTML', () => {
    expect(mapFrameState({ id: 7, html: '<div></div>', validation: { html: { stored: true, bytes: 11 } } })).toEqual({ kind: 'frame', url: 'codemap-frame://map/7' });
  });

  it('says the HTML is missing and points to the other tabs', () => {
    const s = mapFrameState({ id: 7, html: null, validation: { html: { stored: false, reason: 'The reply has no CODEMAP_HTML block. The Map tab cannot show it.' } } });
    expect(s.kind).toBe('missing');
    expect(s.message).toContain('no CODEMAP_HTML block');
    expect(s.message).toContain(MAP_OTHER_TABS);
    expect(MAP_OTHER_TABS).toMatch(/Flows, Modules and Report tabs/);
  });

  it('says the HTML was too large', () => {
    const s = mapFrameState({ id: 7, html: null, validation: { html: { stored: false, bytes: 3_000_000, reason: 'The HTML is 2.9 MB, over the 2 MB limit, so it was not stored.' } } });
    expect(s.kind).toBe('oversized');
    expect(s.message).toContain('over the 2 MB limit');
    expect(s.message).toContain(MAP_OTHER_TABS);
  });

  it('is missing without a map', () => {
    expect(mapFrameState(null).kind).toBe('missing');
  });
});
