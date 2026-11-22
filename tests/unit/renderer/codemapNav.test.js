// CORNAV-001: the Code Map sidebar entry in Core Insights,
// its screen id, the command palette entry and its location keys.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

vi.mock('../../../src/renderer/stores/repoStore.js', () => ({ useRepoStore: () => ({ reanalyse: vi.fn() }) }));
vi.mock('../../../src/renderer/stores/helpStore.js', () => ({ useHelpStore: () => ({ toggle: vi.fn() }) }));

const { NAV } = await import('../../../src/renderer/lib/constants.js');
const { LOCATION_KEYS } = await import('../../../src/renderer/stores/navHistory.js');
const { palItems } = await import('../../../src/renderer/lib/palette.js');

describe('Code Map navigation', () => {
  it('has a sidebar entry "Code Map" (mdi-map-outline) right after Hotspots', () => {
    const i = NAV.findIndex((n) => n.id === 'codemap');
    expect(i).toBeGreaterThan(-1);
    expect(i).toBe(3);
    expect(NAV[i - 1].id).toBe('hotspots');
    expect(NAV[i]).toMatchObject({ label: 'Code Map', icon: 'map-outline', g: 'c' });
  });

  it('renders CodeMapView for the screen id codemap', () => {
    const src = readFileSync(fileURLToPath(new URL('../../../src/renderer/App.vue', import.meta.url)), 'utf8');
    expect(src).toMatch(/codemap:\s*CodeMapView/);
  });

  it('has the location keys cmTab, cmNode and cmFlow', () => {
    expect(LOCATION_KEYS.codemap).toEqual(['cmTab', 'cmNode', 'cmFlow']);
  });

  it('has a command palette entry that opens the screen', () => {
    const go = vi.fn();
    const store = { state: { q: 'code map', palFiles: [] }, go, scr: 'overview', setState: vi.fn(), back: vi.fn(), forward: vi.fn() };
    const items = palItems(store).filter((i) => !i.header);
    const entry = items.find((i) => i.label === 'Go to Code Map');
    expect(entry).toBeDefined();
    entry.run();
    expect(go).toHaveBeenCalledWith('codemap');
  });
});
