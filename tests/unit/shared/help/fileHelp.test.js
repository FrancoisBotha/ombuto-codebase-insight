// Files help text for the Markdown Formatted / Raw switch (epic 28 FR-172,
// MDPRV-006). Checks that src/shared/help/screens/file.md explains the switch
// in "How to read it" and the Markdown links in "What to do next", and notes
// the Raw-only line opens and what is not rendered.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHelp, validateHelp } from '../../../../src/shared/help/helpContent.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const md = fs.readFileSync(path.join(ROOT, 'src/shared/help/screens/file.md'), 'utf8');
const help = parseHelp(md);
const section = (h) => help.sections.find((s) => s.heading === h)?.body ?? '';
const whole = md;

describe('Files help: Markdown Formatted / Raw (MDPRV-006)', () => {
  it('"How to read it" explains Formatted vs Raw, the default, and the Raw-only line features', () => {
    const read = section('How to read it');
    const item = read.split('\n').find((l) => l.includes('**Formatted**') && l.includes('**Raw**'));
    expect(item, 'a bullet naming **Formatted** and **Raw**').toBeDefined();
    expect(item).toMatch(/Markdown/);
    expect(item).toMatch(/open(s)? (in )?\*\*Formatted\*\*|\*\*Formatted\*\* (is the )?default|by default/i);
    for (const f of [/complexity|heat/i, /blame/i, /secret/i, /go to line|⌘G/i]) expect(item).toMatch(f);
    expect(item).toMatch(/only (in|apply to) \*\*Raw\*\*|\*\*Raw\*\* only|Raw-only/i);
  });

  it('"What to do next" covers relative links, #L line links, anchors and the external-link confirmation', () => {
    const next = section('What to do next');
    expect(next).toMatch(/relative link/i);
    expect(next).toMatch(/#L10/);
    expect(next).toMatch(/anchor|#installation/i);
    expect(next).toMatch(/\*\*Open link\*\*/);
    expect(next).toMatch(/browser/i);
    expect(next).toMatch(/Not in this commit/);
  });

  it('notes that opening a file at a line always shows Raw, and that images and raw HTML are not rendered', () => {
    expect(whole).toMatch(/at a (specific )?line[^.]*always (shows|opens)[^.]*\*\*Raw\*\*/i);
    expect(whole).toMatch(/images?[^.]*(placeholder|not (shown|rendered|loaded))/i);
    expect(whole).toMatch(/raw HTML[^.]*(as (plain |literal )?text|not rendered)/i);
  });

  it('is still a valid help file', () => {
    expect(validateHelp('file', md)).toEqual([]);
  });
});
