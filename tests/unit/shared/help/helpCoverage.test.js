// Per-screen help coverage (HELP-002, epic 21 NFR-041). Fails when a screen id
// the insight store can navigate to has no help file in src/shared/help/screens/,
// or a help file is missing a required section (or breaks the format rules in
// helpContent.js). Also checks that every **bold** UI label a help file quotes
// appears verbatim in the renderer source or the glossary, so the text names
// buttons, tabs and columns exactly as the app shows them.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCREEN_IDS, allMetrics } from '../../../../src/shared/help/glossary.js';
import { helpCoverage, helpFileName, loadScreenHelp, parseHelp } from '../../../../src/shared/help/helpContent.js';
import { NAV } from '../../../../src/renderer/lib/constants.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const SCREENS_DIR = path.join(ROOT, 'src/shared/help/screens');
const RENDERER = path.join(ROOT, 'src/renderer');

const readHelp = (name) => {
  const p = path.join(SCREENS_DIR, name);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
};

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(vue|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

const rendererFiles = walk(RENDERER).filter((p) => !p.includes(`${path.sep}mock${path.sep}`));
const rendererSource = rendererFiles.map((p) => fs.readFileSync(p, 'utf8')).join('\n');
// Labels the renderer shows but shared modules define (e.g. the history window options).
const sharedSource = walk(path.join(ROOT, 'src/shared'))
  .filter((p) => !p.includes(`${path.sep}help${path.sep}`))
  .map((p) => fs.readFileSync(p, 'utf8'))
  .join('\n');

/** Every screen id the insight store can show: App.vue's view map, the sidebar and every go('<id>') target. */
function storeScreenIds() {
  const ids = new Set(NAV.map((n) => n.id));
  const app = fs.readFileSync(path.join(RENDERER, 'App.vue'), 'utf8');
  const views = /const VIEWS = \{([\s\S]*?)\};/.exec(app);
  expect(views, 'App.vue VIEWS map').not.toBeNull();
  // Ids may be hyphenated and quoted, e.g. 'repo-settings': RepoSettingsView (epic 33).
  for (const m of views[1].matchAll(/'?([\w-]+)'?\s*:\s*\w+View\b/g)) ids.add(m[1]);
  for (const m of rendererSource.matchAll(/\bgo\(\s*'([a-z-]+)'/g)) ids.add(m[1]);
  for (const m of rendererSource.matchAll(/\bscreen:\s*'([a-z-]+)'/g)) ids.add(m[1]);
  return [...ids].sort();
}

describe('per-screen help coverage (NFR-041)', () => {
  const used = storeScreenIds();

  it('finds the 18 screens the insight store uses, all of them glossary screen ids', () => {
    expect(used.length).toBe(18);
    expect(used).toEqual([...SCREEN_IDS].sort());
  });

  it('has a valid help file for every screen id the insight store uses', () => {
    expect(helpCoverage(used, readHelp)).toEqual([]);
  });

  it('has no help files for unknown screens', () => {
    const files = fs.readdirSync(SCREENS_DIR).filter((f) => f.endsWith('.md'));
    expect(files.sort()).toEqual(SCREEN_IDS.map(helpFileName).sort());
  });

  it('fails when a used screen has no help file or a file loses a required section', () => {
    const missing = helpCoverage(used, (n) => (n === 'hotspots.md' ? null : readHelp(n)));
    expect(missing).toEqual(['hotspots: no help file (hotspots.md)']);
    const broken = helpCoverage(used, (n) => (n === 'deps.md' ? readHelp(n).replace('## How to read it', '## How to use it') : readHelp(n)));
    expect(broken.join('\n')).toMatch(/deps: missing section "How to read it"/);
  });

  it('loads every screen with its generated metrics section', () => {
    for (const id of SCREEN_IDS) {
      const help = loadScreenHelp(id, readHelp);
      expect(help, id).not.toBeNull();
      expect(help.sections.find((s) => s.heading === 'Metrics on this screen'), id).toBeDefined();
    }
  });

  it('quotes UI labels (bold text) exactly as they appear in the renderer, shared UI text or the glossary', () => {
    const corpus = [
      rendererSource.replace(/&amp;/g, '&').replace(/&rsaquo;/g, '›').replace(/&hellip;/g, '…'),
      sharedSource,
      ...allMetrics().map((m) => m.name),
    ].join('\n');
    const unknown = [];
    for (const id of SCREEN_IDS) {
      const md = readHelp(helpFileName(id)) ?? '';
      for (const m of md.matchAll(/\*\*(.+?)\*\*/g)) {
        const label = m[1].replace(/[.:]$/, ''); // a list lead-in such as **Git Graph.**
        if (!corpus.includes(label)) unknown.push(`${id}: **${label}**`);
      }
    }
    expect(unknown).toEqual([]);
  });

  it('keeps each answer and section short enough to read in a side panel', () => {
    for (const id of SCREEN_IDS) {
      const h = parseHelp(readHelp(helpFileName(id)) ?? '');
      for (const s of h.sections) expect(s.body.length, `${id}: ${s.heading}`).toBeLessThan(4000);
    }
  });
});
