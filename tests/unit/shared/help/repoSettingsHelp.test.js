// REPSET-006 (epic 33 §3 "Help"): help for the Repository Settings screen
// (screen id 'repo-settings'), the Settings help's Analysis section as
// "Defaults for new repositories", and the Analysis Pipeline help's
// "Off in Repository Settings" link target.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCREEN_TITLES, helpFileName, loadScreenHelp, parseHelp, validateHelp } from '../../../../src/shared/help/helpContent.js';
import { SCREEN_IDS } from '../../../../src/shared/help/glossary.js';
import { screenHelp } from '../../../../src/renderer/lib/helpPanelModel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const SCREENS_DIR = path.join(ROOT, 'src/shared/help/screens');
const readHelp = (name) => {
  const p = path.join(SCREENS_DIR, name);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
};
const md = (id) => readHelp(helpFileName(id)) ?? '';

describe('Repository Settings help (screen id repo-settings)', () => {
  it('is a registered screen with a valid help file titled Repository Settings', () => {
    expect(SCREEN_IDS).toContain('repo-settings');
    expect(SCREEN_TITLES['repo-settings']).toBe('Repository Settings');
    expect(helpFileName('repo-settings')).toBe('repo-settings.md');
    expect(validateHelp('repo-settings', readHelp('repo-settings.md'))).toEqual([]);
    const help = loadScreenHelp('repo-settings', readHelp);
    expect(help.title).toBe('Repository Settings');
  });

  it('is what the in-app help panel shows on that screen', () => {
    const help = screenHelp('repo-settings');
    expect(help.title).toBe('Repository Settings');
    expect(help.sections.map((s) => s.heading)).toContain('What this screen shows');
    expect(help.questions.length).toBeGreaterThanOrEqual(3);
  });

  it('describes Appearance, Analysis, Ignored paths, Risks and Entry points', () => {
    const t = md('repo-settings');
    expect(t).toContain('**Appearance**');
    expect(t).toContain('**Analysis**');
    expect(t).toContain('**Ignored Paths**');
    expect(t).toContain('**Risks**');
    expect(t).toContain('**Entry points**');
    expect(t).toMatch(/title bar colou?r/i);
  });

  // REPSET-007: Appearance moved from the top of the screen to the bottom.
  it('lists the cards in screen order, with Appearance last', () => {
    const t = md('repo-settings');
    const order = ['**Analysis**', '**Ignored Paths**', '**Risks**', '**Entry points**', '**Appearance**'];
    const cardList = t.slice(t.indexOf('The cards, in order:'), t.indexOf('App-wide options'));
    const howToRead = t.slice(t.indexOf('## How to read it'), t.indexOf('## What to do next'));
    for (const section of [cardList, howToRead]) {
      const positions = order.map((label) => section.indexOf(label));
      expect(positions.every((p) => p >= 0)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    }
  });

  it('epic 33 §3 lists the cards in the new order', () => {
    const epic = fs.readFileSync(path.join(ROOT, 'docs/Epics/epic_33_REPOSITORY_SETTINGS_SCREEN.md'), 'utf8');
    const s3 = epic.slice(epic.indexOf('**Cards, in this order**'), epic.indexOf('**Stays app-wide in Settings.**'));
    const labels = ['1. **Analysis.**', '2. **Ignored paths**', '3. **Risks**', '4. **Entry points**', '5. **Appearance'];
    const positions = labels.map((l) => s3.indexOf(l));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
  });

  it('says the settings apply to this repository only', () => {
    expect(md('repo-settings')).toMatch(/apply to this repository only/i);
  });

  it("answers 'Why didn't my change apply to my other repo?'", () => {
    const h = parseHelp(md('repo-settings'));
    const q = h.questions.find((x) => x.question === "Why didn't my change apply to my other repo?");
    expect(q).toBeDefined();
    expect(q.answer).toMatch(/this repository only|each repository/i);
  });
});

describe('Settings help (REPSET-006)', () => {
  it("describes the Analysis section as 'Defaults for new repositories'", () => {
    const t = md('settings');
    expect(t).toContain('**Defaults for new repositories**');
    expect(t).toMatch(/first (time it is )?opened/i);
    expect(t).toMatch(/never changes? an existing repo|do(es)? not (change|affect) (an )?existing repo/i);
  });

  it('no longer documents the title bar colour', () => {
    const t = md('settings');
    expect(t).not.toMatch(/title bar colou?r/i);
  });
});

describe('Analysis Pipeline help (REPSET-006)', () => {
  it("says 'Off in Repository Settings' and points to Repository Settings", () => {
    const t = md('indexing');
    expect(t).toContain('**Off in Repository Settings**');
    expect(t).not.toContain('**Off in Settings**');
    expect(t).toMatch(/opens \*\*Repository Settings\*\*/);
  });
});
