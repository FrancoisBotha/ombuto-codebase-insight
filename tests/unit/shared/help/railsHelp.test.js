// Rails help and glossary (RAILS-009, epic 31 §3 Help): Architecture explains
// Rails autoloading (constant-reference) edges and their limits; Files and
// Hotspots (flow reach) explain Rails routes as entry points, callbacks as
// weak edges and the Rails entry points; the glossary gains the weak callback
// edge and the <lifecycle> node; Indexing explains its Rails note.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateHelp } from '../../../../src/shared/help/helpContent.js';
import { getMetric } from '../../../../src/shared/help/glossary.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (name) => fs.readFileSync(path.join(ROOT, 'src/shared/help/screens', name), 'utf8');

describe('Rails help (RAILS-009)', () => {
  it('Architecture explains Rails autoloading edges from constant references, and their limits', () => {
    const md = read('architecture.md');
    expect(md).toMatch(/Rails/);
    expect(md).toMatch(/Zeitwerk/);
    expect(md).toMatch(/constant reference/i);
    expect(md).toMatch(/app\/models/);
    expect(md).toMatch(/inflect/i); // custom inflectors are a non-default setup
    expect(md).toMatch(/unresolved[^.]*never guessed|never guess/i);
    expect(md).not.toMatch(/until Rails conventions \(epic 31\) are added/);
    expect(validateHelp('architecture', md)).toEqual([]);
  });

  for (const [screen, file] of [['file', 'file.md'], ['hotspots', 'hotspots.md']]) {
    it(`${file} explains Rails routes, callbacks as weak edges and the Rails entry points`, () => {
      const md = read(file);
      expect(md).toMatch(/config\/routes\.rb/);
      expect(md).toMatch(/UsersController#show|controller action/);
      expect(md).toMatch(/before_action/);
      expect(md).toMatch(/callback[^.]*weak|weak[^.]*callback/i);
      expect(md).toMatch(/<lifecycle>/);
      for (const kind of [/jobs?/i, /mailers?/i, /channels?/i, /initializers?/i]) expect(md).toMatch(kind);
      expect(validateHelp(screen, md)).toEqual([]);
    });
  }

  it('Indexing help explains the Rails detection note', () => {
    const md = read('indexing.md');
    expect(md).toMatch(/Rails app detected at/);
    expect(md).toMatch(/skipped as dynamic/);
    expect(md).toMatch(/constants unresolved/);
    expect(validateHelp('indexing', md)).toEqual([]);
  });
});

describe('Rails glossary entries (RAILS-009)', () => {
  it('has a weak callback edge entry on the flow screens', () => {
    const m = getMetric('weak_callback_edge');
    expect(m).not.toBeNull();
    expect(m.long).toMatch(/before_action/);
    expect(m.long).toMatch(/weak/i);
    expect(m.computedFrom).toContain('metric_call_edge.resolution');
    expect(m.screens).toEqual(expect.arrayContaining(['hotspots', 'file', 'diagrams']));
  });

  it('has a <lifecycle> node entry', () => {
    const m = getMetric('lifecycle_node');
    expect(m).not.toBeNull();
    expect(m.name).toMatch(/<lifecycle>/);
    expect(m.long).toMatch(/before_save|validate/);
    expect(m.long).toMatch(/dead code/i);
    expect(m.screens).toEqual(expect.arrayContaining(['hotspots', 'file', 'diagrams']));
  });

  it('has a Rails autoload edge entry on Architecture', () => {
    const m = getMetric('rails_autoload_edge');
    expect(m).not.toBeNull();
    expect(m.long).toMatch(/Zeitwerk/);
    expect(m.screens).toContain('architecture');
  });

  it('says on the existing flow entries that Rails routes and callbacks count', () => {
    expect(getMetric('entry_point').long).toMatch(/Rails/);
    expect(getMetric('flow_reach').long).toMatch(/callback/i);
  });
});
