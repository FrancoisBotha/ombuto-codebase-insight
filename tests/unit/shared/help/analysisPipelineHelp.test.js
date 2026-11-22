// PIPE-007 (epic 32 §3 "Help", FR-188, FR-189): the Indexing help entry is
// renamed Analysis Pipeline and covers the sidebar entry, the rest state, the
// per-repo stage switches, locks, "Off in Settings", carry-forward and origin
// notes. The screen id stays 'indexing', so the help file (indexing.md), the
// help tests and the help chatbot's screen context still resolve for it.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCREEN_TITLES, helpFileName, loadScreenHelp, validateHelp } from '../../../../src/shared/help/helpContent.js';
import { SCREEN_IDS } from '../../../../src/shared/help/glossary.js';
import { buildScreenContext, CONTEXT_SCREENS } from '../../../../src/main/help/screenContext.js';
import { makeTempDb, seedCommit, COMMIT_A } from '../../main/queries/seedInsightDb.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const SCREENS_DIR = path.join(ROOT, 'src/shared/help/screens');
const readHelp = (name) => {
  const p = path.join(SCREENS_DIR, name);
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
};
const md = () => readHelp(helpFileName('indexing')) ?? '';

describe('Analysis Pipeline help (screen id indexing)', () => {
  it('keeps the screen id and file name, with the new title', () => {
    expect(SCREEN_IDS).toContain('indexing');
    expect(helpFileName('indexing')).toBe('indexing.md');
    expect(SCREEN_TITLES.indexing).toBe('Analysis Pipeline');
    expect(validateHelp('indexing', readHelp('indexing.md'))).toEqual([]);
    const help = loadScreenHelp('indexing', readHelp);
    expect(help.screen).toBe('indexing');
    expect(help.title).toBe('Analysis Pipeline');
  });

  it('describes the sidebar entry and the rest state', () => {
    const t = md();
    expect(t).toMatch(/sidebar/i);
    expect(t).not.toContain('**Pipeline**');
    expect(t).toMatch(/below \*\*Repository Settings\*\*/);
    expect(t).toContain('**No run in progress**');
    expect(t).toMatch(/last run/i);
    expect(t).toMatch(/duration|how long/i);
    expect(t).toContain('**Re-run**');
    expect(t).not.toMatch(/^# Indexing/m);
  });

  it('describes the per-repo switches, locks and "Off in Repository Settings" (REPSET-006)', () => {
    const t = md();
    expect(t).toMatch(/for this repo/i);
    expect(t).toContain('**Off for this repo**');
    expect(t).toMatch(/lock/i);
    expect(t).toContain('**Needs Extract history**');
    expect(t).toContain('**Off in Repository Settings**');
  });

  it('describes carry-forward and origin notes', () => {
    const t = md();
    expect(t).toMatch(/carried forward|carries .* forward/i);
    expect(t).toMatch(/origin note|muted line/i);
    expect(t).toContain('History up to');
    expect(t).toContain('Index covers');
  });

  it('says turning a switch off never removes data and applies from the next run', () => {
    const t = md();
    expect(t).toMatch(/never removes/i);
    expect(t).toContain('**Applies from the next run**');
  });

  it('no other help file sends the user to "Indexing" by name', () => {
    for (const id of SCREEN_IDS) expect(readHelp(helpFileName(id)) ?? '', id).not.toContain('**Indexing**');
  });
});

describe('screen context for indexing', () => {
  let t;
  beforeAll(() => {
    t = makeTempDb();
    seedCommit(t.db, { commitSha: COMMIT_A, files: [{ path: 'src/a.js', lines: 3 }], stages: { load_reporting: { status: 'done' } } });
  });
  afterAll(() => t.cleanup());

  it('still resolves for screen id indexing, titled Analysis Pipeline', () => {
    expect(CONTEXT_SCREENS).toContain('indexing');
    const c = buildScreenContext(t.db, { screen: 'indexing' });
    expect(c.screen).toBe('indexing');
    expect(c.text.split('\n')[0]).toContain('Analysis Pipeline');
    expect(c.facts.status).toBe('done');
  });
});
