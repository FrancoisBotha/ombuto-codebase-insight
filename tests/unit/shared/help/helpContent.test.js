// Per-screen help (HELP-002, epic 21 FR-145): src/shared/help/helpContent.js
// parses a screen's bundled markdown into its fixed sections and adds the
// generated "Metrics on this screen" section from the glossary.
import { describe, it, expect } from 'vitest';
import {
  REQUIRED_SECTIONS,
  METRICS_SECTION,
  SECTION_ORDER,
  QA_MIN,
  QA_MAX,
  SCREEN_TITLES,
  helpFileName,
  parseHelp,
  validateHelp,
  loadScreenHelp,
  helpCoverage,
} from '../../../../src/shared/help/helpContent.js';
import { SCREEN_IDS, metricsForScreen } from '../../../../src/shared/help/glossary.js';

const qa = (n) => Array.from({ length: n }, (_, i) => `### Question ${i + 1}?\n\nAnswer ${i + 1}.\n`).join('\n');

/** A valid help file; `omit` drops a section, `qas` sets the question count. */
function doc({ title = 'Hotspots', omit = null, qas = 3, extra = '' } = {}) {
  const parts = [`# ${title}\n`];
  if (omit !== 'What this screen shows') parts.push('## What this screen shows\n\nFiles that change often.\n');
  if (omit !== 'How to read it') parts.push('## How to read it\n\n- Bigger tiles churn more.\n- Red is risky.\n');
  if (omit !== 'What to do next') parts.push('## What to do next\n\nOpen the file.\n');
  if (omit !== 'Common questions') parts.push(`## Common questions\n\n${qa(qas)}`);
  return parts.join('\n') + extra;
}

describe('helpContent constants', () => {
  it('names the four written sections and the generated one, in render order', () => {
    expect(REQUIRED_SECTIONS).toEqual(['What this screen shows', 'How to read it', 'What to do next', 'Common questions']);
    expect(METRICS_SECTION).toBe('Metrics on this screen');
    expect(SECTION_ORDER).toEqual(['What this screen shows', 'How to read it', 'Metrics on this screen', 'What to do next', 'Common questions']);
    expect([QA_MIN, QA_MAX]).toEqual([3, 6]);
  });

  it('has a title for every screen id and maps ids to <id>.md', () => {
    for (const id of SCREEN_IDS) expect(typeof SCREEN_TITLES[id]).toBe('string');
    expect(Object.keys(SCREEN_TITLES).sort()).toEqual([...SCREEN_IDS].sort());
    expect(helpFileName('hotspots')).toBe('hotspots.md');
  });
});

describe('parseHelp', () => {
  it('reads the title, the sections in file order and the questions', () => {
    const h = parseHelp(doc({ qas: 4 }));
    expect(h.title).toBe('Hotspots');
    expect(h.sections.map((s) => s.heading)).toEqual(REQUIRED_SECTIONS);
    expect(h.sections[0].body).toBe('Files that change often.');
    expect(h.sections[1].body).toBe('- Bigger tiles churn more.\n- Red is risky.');
    expect(h.questions).toHaveLength(4);
    expect(h.questions[0]).toEqual({ question: 'Question 1?', answer: 'Answer 1.' });
  });

  it('handles CRLF line endings and ignores headings inside code fences', () => {
    const md = doc().replace('Files that change often.', 'Files.\n\n```\n## Not a heading\n```').replace(/\n/g, '\r\n');
    const h = parseHelp(md);
    expect(h.sections.map((s) => s.heading)).toEqual(REQUIRED_SECTIONS);
    expect(h.sections[0].body).toContain('## Not a heading');
  });

  it('returns an empty shape for empty input', () => {
    expect(parseHelp('')).toEqual({ title: '', sections: [], questions: [] });
    expect(parseHelp(null)).toEqual({ title: '', sections: [], questions: [] });
  });
});

describe('validateHelp', () => {
  it('accepts a complete file', () => {
    expect(validateHelp('hotspots', doc())).toEqual([]);
    expect(validateHelp('hotspots', doc({ qas: 6 }))).toEqual([]);
  });

  it.each(REQUIRED_SECTIONS)('flags a missing "%s" section', (section) => {
    const errors = validateHelp('hotspots', doc({ omit: section }));
    expect(errors.some((e) => e.includes(`missing section "${section}"`))).toBe(true);
  });

  it('flags too few or too many questions, and empty answers or sections', () => {
    expect(validateHelp('hotspots', doc({ qas: 2 })).join('\n')).toMatch(/2 common questions/);
    expect(validateHelp('hotspots', doc({ qas: 7 })).join('\n')).toMatch(/7 common questions/);
    const noAnswer = doc().replace('Answer 2.', '');
    expect(validateHelp('hotspots', noAnswer).join('\n')).toMatch(/has no answer/);
    const emptySection = doc().replace('Open the file.', '');
    expect(validateHelp('hotspots', emptySection).join('\n')).toMatch(/"What to do next" is empty/);
  });

  it('flags a written "Metrics on this screen" section, unknown and duplicate sections, wrong order and wrong title', () => {
    const withMetrics = doc().replace('## What to do next', '## Metrics on this screen\n\n- Churn\n\n## What to do next');
    expect(validateHelp('hotspots', withMetrics).join('\n')).toMatch(/generated from the glossary/);
    expect(validateHelp('hotspots', doc({ extra: '\n## Extra\n\nx\n' })).join('\n')).toMatch(/unknown section "Extra"/);
    expect(validateHelp('hotspots', doc({ extra: '\n## How to read it\n\nx\n' })).join('\n')).toMatch(/duplicate section "How to read it"/);
    const swapped = doc().replace('## What this screen shows', '## TMP').replace('## How to read it', '## What this screen shows').replace('## TMP', '## How to read it');
    expect(validateHelp('hotspots', swapped).join('\n')).toMatch(/out of order/);
    expect(validateHelp('hotspots', doc({ title: 'Hot spots' })).join('\n')).toMatch(/title "Hot spots" should be "Hotspots"/);
  });

  it('flags a missing file and an unknown screen', () => {
    expect(validateHelp('hotspots', null)).toEqual(['hotspots: no help file (hotspots.md)']);
    expect(validateHelp('nope', doc()).join('\n')).toMatch(/unknown screen id "nope"/);
  });
});

describe('loadScreenHelp', () => {
  it('loads through the reader and adds the glossary metrics section in render order', () => {
    const asked = [];
    const help = loadScreenHelp('hotspots', (name) => { asked.push(name); return doc(); });
    expect(asked).toEqual(['hotspots.md']);
    expect(help.screen).toBe('hotspots');
    expect(help.title).toBe('Hotspots');
    expect(help.sections.map((s) => s.heading)).toEqual(SECTION_ORDER);
    const metrics = help.sections.find((s) => s.heading === METRICS_SECTION);
    expect(metrics.metrics.map((m) => m.id)).toEqual(metricsForScreen('hotspots').map((m) => m.id));
    expect(metrics.metrics.length).toBeGreaterThan(0);
    expect(help.metrics).toBe(metrics.metrics);
    expect(help.questions).toHaveLength(3);
  });

  it('returns null when the screen has no help file or the reader throws', () => {
    expect(loadScreenHelp('hotspots', () => null)).toBeNull();
    expect(loadScreenHelp('hotspots', () => { throw new Error('ENOENT'); })).toBeNull();
  });
});

describe('helpCoverage', () => {
  it('reports each screen without a help file and each invalid file', () => {
    const files = { 'overview.md': doc({ title: 'Overview' }), 'hotspots.md': doc({ omit: 'How to read it' }) };
    const errors = helpCoverage(['overview', 'hotspots', 'deps'], (n) => files[n] ?? null);
    expect(errors).toContain('deps: no help file (deps.md)');
    expect(errors.some((e) => e.startsWith('hotspots:') && e.includes('missing section "How to read it"'))).toBe(true);
    expect(errors.some((e) => e.startsWith('overview:'))).toBe(false);
  });
});
