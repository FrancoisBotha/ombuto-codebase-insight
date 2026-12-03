import fs from 'node:fs';
import { describe, it, expect } from 'vitest';

const screens = new URL('../../../../src/shared/help/screens/', import.meta.url);
const readHelp = (id) => fs.readFileSync(new URL(`${id}.md`, screens), 'utf8');
const groups = [
  ['Core Insights', 'Overview, Size & Inventory, Hotspots, Code Map'],
  ['Codebase', 'Commit History, Files'],
  ['Analyse', 'Architecture, Complexity, Code Quality, Dependencies'],
  ['Understand', 'Ask the Codebase, Diagrams'],
  // EGRS-005: the Security group, after Understand. Share Report is hidden from the sidebar.
  ['Security', 'Security, External Service Calls'],
];
// CORNAV-003: Codebase (Commit History, Files) follows Core Insights, so Dependencies loses its number.
const numbered = ['Overview', 'Size & Inventory', 'Hotspots', 'Code Map', 'Commit History', 'Files', 'Architecture', 'Complexity', 'Code Quality'];

describe('sidebar navigation help', () => {
  it('introduces all sidebar groups in their displayed order', () => {
    const welcome = readHelp('welcome').replaceAll('**', '');
    const rows = groups.map(([group, items]) => `${group}: ${items}`);
    for (const row of rows) expect(welcome).toContain(row);
    expect(rows.map((row) => welcome.indexOf(row))).toEqual(rows.map((row) => welcome.indexOf(row)).sort((a, b) => a - b));
    // PIPE-009: no Pipeline group; Analysis Pipeline sits under Repository Settings.
    expect(welcome).not.toContain('Pipeline: Analysis Pipeline');
    expect(welcome).toMatch(/Repository Settings, then Analysis Pipeline/);
    expect(welcome).not.toContain('Share: Share Report');
    expect(welcome).toContain('Share Report is not in the sidebar');
    expect(welcome).not.toMatch(/\bHistory: /);
    expect(welcome).not.toMatch(/Understand: [^\n]*Files/);
  });

  it('locates each Core Insights screen in the first group with its new shortcut', () => {
    for (const [index, id] of ['overview', 'inventory', 'hotspots', 'codemap'].entries()) {
      const help = readHelp(id);
      expect(help).toContain('Core Insights');
      expect(help.match(/⌘[1-9]/g)).toEqual([`⌘${index + 1}`]);
      expect(help).not.toMatch(/(?:in|under) (?:the )?\*\*(?:Analyse|History|Understand)\*\*/);
    }
  });

  it('directs Diagrams users to Understand without a number shortcut', () => {
    const help = readHelp('diagrams');
    expect(help).toContain('Understand');
    expect(help).toContain('no number shortcut');
    expect(help).not.toMatch(/⌘\s*[1-9]|Ctrl\+\s*[1-9]/);
  });

  it('locates Commit History and Files in Codebase with their new shortcuts', () => {
    for (const [id, n] of [['history', 5], ['file', 6]]) {
      const help = readHelp(id);
      expect(help).toContain('**Codebase**');
      expect(help.match(/⌘[1-9]/g)).toEqual([`⌘${n}`]);
      expect(help).not.toMatch(/(?:from|in|under) (?:the )?\*\*(?:Understand|History)\*\*/);
    }
  });

  it('keeps the Settings shortcut range and lists the new section order', () => {
    const settings = readHelp('settings');
    expect(settings).toContain('Go to section ⌘1 – ⌘9');
    for (const [index, label] of numbered.entries()) {
      expect(settings).toContain(`⌘${index + 1} ${label}`);
    }
    expect(settings).toContain('⌘J');
    expect(settings).toMatch(/Dependencies[^.\n]*no number shortcut/);
    expect(settings).not.toMatch(/⌘\d Dependencies|History: ⌘/);
  });
});
