// DBTAB-005 (epic 37 §3 Help): Settings help describes the Databases tab
// (columns, badges, states, totals), explains Delete data versus Forget
// repository (Welcome's ✕ now forgets), and answers "What happens when I
// delete a repository's data?".
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHelp, validateHelp } from '../../../../src/shared/help/helpContent.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const md = fs.readFileSync(path.join(ROOT, 'src/shared/help/screens/settings.md'), 'utf8').replace(/\r\n?/g, '\n');
const help = parseHelp(md);
const section = (heading) => help.sections.find((s) => s.heading === heading)?.body ?? '';

function databasesPart() {
  const start = md.indexOf('### Databases');
  expect(start).toBeGreaterThan(-1);
  const next = md.slice(start + 1).search(/\n##+ /);
  return next < 0 ? md.slice(start) : md.slice(start, start + 1 + next);
}

describe('Settings help: Databases tab', () => {
  it('names the Databases tab among the Settings tabs', () => {
    expect(section('What this screen shows')).toContain('**Databases**');
  });

  it('describes the columns, badges, states and totals', () => {
    const part = databasesPart();
    for (const col of ['**Repository**', '**Size**', '**Snapshots**', '**Last analysed**', '**State**']) expect(part).toContain(col);
    for (const badge of ['**Open**', '**Analysing**', '**Not in recent list**', '**Folder missing**']) expect(part).toContain(badge);
    for (const state of ['**Current**', '**Migrates on open**', '**Rebuilds on next run**', '**Unreadable**']) expect(part).toContain(state);
    expect(part).toMatch(/embedding models/);
    expect(part).toMatch(/total/i);
    expect(part).toContain('**Refresh**');
    expect(part).toMatch(/largest first/i);
  });

  it('explains Delete data versus Forget repository, and that Welcome’s remove now forgets', () => {
    const part = section('What to do next');
    expect(part).toContain('**Databases**');
    expect(part).toMatch(/Delete data\*\*[^\n]*recent list[^\n]*settings/i);
    expect(part).toMatch(/Forget repository\*\*[^\n]*recent list/i);
    expect(part).toMatch(/Welcome/);
    expect(part).toMatch(/Welcome[^\n]*(✕|remove)[^\n]*Forget repository[^\n]*settings/i);
    expect(part).toMatch(/Wait for the analysis to finish/);
  });

  it('answers "What happens when I delete a repository\'s data?"', () => {
    const q = help.questions.find((x) => x.question === "What happens when I delete a repository's data?");
    expect(q).toBeDefined();
    expect(q.answer).toMatch(/repository folder itself is not touched/i);
    expect(q.answer).toMatch(/from scratch/i);
    expect(q.answer).toContain('**Forget repository**');
  });

  it('still parses as a valid help file', () => {
    expect(validateHelp('settings', md)).toEqual([]);
  });
});
