// TOOLS-008 (epic 36 §6): Ask help gains an Investigate section — what it
// does, its bounds, and privacy with remote providers and the source scope —
// and the epic 36 closeout updates the epic and requirement statuses.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateHelp } from '../../../../src/shared/help/helpContent.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const md = read('src/shared/help/screens/ask.md');

describe('Ask help: Investigate with tools', () => {
  const start = md.indexOf('### Investigate with tools');
  const part = start === -1 ? '' : md.slice(start, md.indexOf('\n## ', start));

  it('has an Investigate section', () => {
    expect(start).toBeGreaterThan(-1);
    expect(md).toContain('**Investigate with tools**');
  });

  it('says what it does: the model chooses and runs read-only tools, shown as steps', () => {
    expect(part).toMatch(/chooses/i);
    expect(part).toMatch(/read-only|only read/i);
    expect(part).toMatch(/Steps/);
    expect(part).toMatch(/\[step:/);
  });

  it('states the bounds: 8 tool calls, 2 minutes and the context budget', () => {
    expect(part).toMatch(/8 (tool calls|steps)/);
    expect(part).toMatch(/2 minutes/);
    expect(part).toMatch(/context/i);
  });

  it('explains privacy with remote providers (guard chips) and the source scope', () => {
    expect(part).toMatch(/remote provider/i);
    expect(part).toMatch(/outbound guard/i);
    for (const chip of ['sent', 'redacted', 'withheld']) expect(part.toLowerCase()).toContain(chip);
    expect(part).toMatch(/\*\*source\*\*/);
    expect(part).toMatch(/Settings → AI tool access|Settings > AI tool access/);
    expect(part).toMatch(/read_file/);
  });

  it('explains why the switch can be disabled', () => {
    expect(md).toMatch(/### Why is \*\*Investigate with tools\*\* disabled\?|### Why is Investigate with tools disabled\?/);
  });

  it('still parses as a valid help file', () => {
    expect(validateHelp('ask', md)).toEqual([]);
  });
});

describe('epic 36 closeout statuses (TOOLS-008)', () => {
  it('updates the epic status and records the closeout', () => {
    const epic = read('docs/Epics/epic_36_INSIGHT_TOOLS.md');
    expect(epic).toMatch(/^Status: IMPLEMENTED \(closeout TOOLS-008/m);
    expect(epic).toMatch(/^## 14\. Closeout \(TOOLS-008/m);
  });

  it('lists FR-199..FR-203 and NFR-068..NFR-070, NFR-072 as implemented against epic 36', () => {
    const fr = read('docs/Functional Requirements/FunctionalRequirements.md');
    for (const id of ['FR-199', 'FR-200', 'FR-201', 'FR-202', 'FR-203']) {
      expect(fr, id).toMatch(new RegExp(`^\\| ${id} \\|.*\\| IMPLEMENTED \\| epic_36_INSIGHT_TOOLS \\|$`, 'm'));
    }
    const nfr = read('docs/Non-Functional Requirements/NonFunctionalRequirements.md');
    for (const id of ['NFR-068', 'NFR-069', 'NFR-070', 'NFR-072']) {
      expect(nfr, id).toMatch(new RegExp(`^\\| ${id} \\|.*\\| IMPLEMENTED \\| epic_36_INSIGHT_TOOLS \\|$`, 'm'));
    }
  });
});
