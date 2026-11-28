// AUTHID-012 (epic 46 closeout): the help and assumption texts that said
// authors are git's name and email pairs with no alias merging now describe
// the identity rules (epic 46 §3: mailmap, same email, GitHub noreply account,
// user alias; same-name merges only suggested; bots and agents never owners),
// epic 4 §6 notes that epic 46 supersedes its alias sentence, and the epic
// file carries its closeout: Status DONE, the before / after figures with the
// method, and the expected one-off jump of the ownership sub-score in trends.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const metrics = () => JSON.parse(read('src/shared/help/metrics.json'));
const metric = (id) => {
  const list = metrics();
  const entries = Array.isArray(list) ? list : (list.metrics ?? Object.values(list).flat());
  const m = entries.find((x) => x && x.id === id);
  expect(m, `metrics.json has ${id}`).toBeTruthy();
  return m;
};
const assumption = (file, id) => {
  const doc = JSON.parse(read(file));
  const all = JSON.stringify(doc);
  expect(all).toContain(`"id":"${id}"`);
  const find = (node) => {
    if (Array.isArray(node)) {
      for (const x of node) {
        const r = find(x);
        if (r) return r;
      }
    } else if (node && typeof node === 'object') {
      if (node.id === id) return node;
      for (const v of Object.values(node)) {
        const r = find(v);
        if (r) return r;
      }
    }
    return null;
  };
  return find(doc);
};
const NO_ALIAS = /no alias (merging|guessing)|name and email pairs? as-is|as git records them/i;
const IDENTITY_RULES = /identit/i;

describe('author identity help (AUTHID-012)', () => {
  it('metrics.json author_count, bus_factor, top_owner_share and contributors describe identities, not raw records', () => {
    for (const id of ['author_count', 'bus_factor', 'top_owner_share', 'contributors', 'module_bus_factor', 'subscore_ownership', 'active_authors']) {
      const m = metric(id);
      const text = `${m.short} ${m.long}`;
      expect(text, id).not.toMatch(NO_ALIAS);
      expect(text, id).toMatch(IDENTITY_RULES);
    }
  });

  it('states the merge rules, that same-name merges are only suggested, and that bots and agents are never owners', () => {
    const text = metric('contributors').long;
    expect(text).toMatch(/mailmap/i);
    expect(text).toMatch(/same email/i);
    expect(text).toMatch(/noreply/i);
    expect(text).toMatch(/Repository Settings/);
    expect(text).toMatch(/suggest/i);
    expect(text).toMatch(/bots? (and|or) (AI )?agents?/i);
    for (const id of ['author_count', 'bus_factor', 'top_owner_share']) expect(metric(id).long, id).toMatch(/human/i);
    expect(metric('bus_factor').long).toMatch(/bus factor 0|0 means/i);
  });

  it('health.ownership in assumptions.manual.json and the generated assumptions.json describe the identity rules', () => {
    for (const file of ['src/shared/help/assumptions.manual.json', 'src/shared/help/assumptions.json']) {
      const a = assumption(file, 'health.ownership');
      const text = `${a.statement} ${a.effect}`;
      expect(text, file).not.toMatch(NO_ALIAS);
      expect(text, file).toMatch(/human identit/i);
      expect(text, file).toMatch(/source files/i);
    }
    expect(read('src/shared/help/assumptions.json')).not.toMatch(/no alias merging/);
  });

  it('the Overview screen context counts human identities and names automation and the machine-authored share', () => {
    const src = read('src/main/help/screenContext.js');
    expect(src).toMatch(/human identities/);
    expect(src).toMatch(/s\.automation/);
    expect(src).toMatch(/s\.machineShare/);
  });

  it('epic 4 §6 notes that epic 46 supersedes the alias sentence', () => {
    const text = read('docs/Epics/epic_04_OWNERSHIP_AND_HISTORY.md');
    const s6 = text.slice(text.indexOf('## 6.'), text.indexOf('## 7.'));
    expect(s6).toMatch(/Don't guess aliases/);
    expect(s6).toMatch(/epic[ _]46.*supersede|supersede.*epic[ _]46/i);
  });

  describe('epic 46 closeout', () => {
    const epic = () => read('docs/Epics/epic_46_AUTHOR_IDENTITY_AND_MACHINE_AUTHORSHIP.md');
    const closeout = () => {
      const text = epic();
      const at = text.indexOf('Closeout');
      expect(at, 'the epic has a Closeout section').toBeGreaterThan(-1);
      return text.slice(text.search(/^## \d+\. Closeout/m));
    };

    it('the Status line is DONE with the closeout ticket id and date', () => {
      expect(epic()).toMatch(/^Status: DONE \(closeout AUTHID-012, \d{4}-\d{2}-\d{2}/m);
    });

    it('records the method and the before / after figures', () => {
      const c = closeout();
      expect(c).toMatch(/^## \d+\. Closeout \(AUTHID-012/);
      expect(c).toMatch(/Method/);
      expect(c).toMatch(/scripts\/identity-baseline\.mjs/);
      expect(c).toMatch(/docs\/ScratchPad\/authid-012-pdfme-check/);
      expect(c).toMatch(/\| Contributors[^\n]*\| 68 \|/);
      expect(c).toMatch(/Automation identities/i);
      expect(c).toMatch(/Designer\/index\.tsx/);
      expect(c).toMatch(/hand-dot/);
      expect(c).toMatch(/Cursor Agent/);
      expect(c).toMatch(/Devin/);
      expect(c).toMatch(/dependabot/);
    });

    it('states the expected one-off jump of the ownership sub-score in trends', () => {
      expect(closeout()).toMatch(/one-off[^\n]*(jump|change|drop)[\s\S]*ownership sub-score|ownership sub-score[\s\S]*one-off/i);
      expect(closeout()).toMatch(/[Tt]rends/);
    });
  });

  it('the code map was regenerated together, with the identity work in it', () => {
    const json = JSON.parse(read('docs/Code Map/codemap.json'));
    const lock = JSON.parse(read('docs/Code Map/codemap.lock'));
    const html = read('docs/Code Map/codemap.html');
    expect(JSON.stringify(json)).toMatch(/authorIdentity/);
    expect(html).toMatch(/authorIdentity/);
    expect(json.generated_from_commit).toBe(lock.commit ?? lock.current_commit ?? json.generated_from_commit);
    expect(JSON.stringify(json)).toMatch(/identity-baseline/);
  });
});
