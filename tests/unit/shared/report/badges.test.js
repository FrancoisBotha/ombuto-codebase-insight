// SHARE-005 (epic 22 FR-155): README badges rendered locally as SVG. The
// renderer (renderBadgeSvg) per style against golden files, text widths
// estimated for the system font, colour bands from the UI's thresholds, and
// the badge list built from the snapshot's values (the tested-files badge is
// never called coverage). Golden files live in tests/fixtures/report/golden/;
// regenerate with
//   UPDATE_GOLDEN=1 npx vitest run tests/unit/shared/report/badges.test.js
// and review the diff by hand.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BADGE_IDS,
  BADGE_STYLES,
  BADGE_COLOURS,
  renderBadgeSvg,
  estimateTextWidth,
  healthBadgeTone,
  countBadgeTone,
  testedFilesBadgeTone,
  buildBadges,
  badgeMarkdown,
  badgeFileName,
} from '../../../../src/shared/report/badges.js';
import { HEALTH_TONE_CUTOFFS, SUBSCORE_TONE_CUTOFFS } from '../../../../src/shared/report/scoreTone.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.resolve(here, '../../../fixtures/report/golden');
const UPDATE = process.env.UPDATE_GOLDEN === '1';

function golden(name, text) {
  expect(text).not.toContain('\r');
  const file = path.join(GOLDEN, name);
  if (UPDATE) {
    fs.mkdirSync(GOLDEN, { recursive: true });
    fs.writeFileSync(file, text);
  }
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

/** Minimal well-formedness: one root <svg>, every element closed in order, no stray markup characters. */
function expectWellFormedSvg(svg) {
  expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
  expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
  const stack = [];
  const tag = /<(\/?)([a-zA-Z][\w:-]*)((?:\s+[\w:-]+="[^"<>]*")*)\s*(\/?)>/g;
  let last = 0;
  let m;
  while ((m = tag.exec(svg)) !== null) {
    const between = svg.slice(last, m.index);
    expect(between).not.toMatch(/[<>]/);
    expect(between).not.toMatch(/&(?!(amp|lt|gt|quot|apos|#\d+);)/);
    last = tag.lastIndex;
    const [, close, name, , self] = m;
    if (self) continue;
    if (close) expect(stack.pop()).toBe(name);
    else stack.push(name);
  }
  expect(svg.slice(last).trim()).toBe('');
  expect(stack).toEqual([]);
  // Standalone: no scripts, no external references.
  expect(svg).not.toMatch(/<script|href=|url\(http|@import/i);
}

const widthOf = (svg) => Number(/^<svg[^>]*\swidth="(\d+(?:\.\d+)?)"/.exec(svg)[1]);

describe('renderBadgeSvg', () => {
  for (const style of ['flat', 'square', 'large']) {
    it(`renders the ${style} style (golden)`, () => {
      const svg = renderBadgeSvg({ label: 'health', value: '72 / 100', colour: BADGE_COLOURS.yellow, style });
      expectWellFormedSvg(svg);
      expect(svg).toBe(golden(`badge-${style}.svg`, svg));
    });
  }

  it('offers exactly the Flat, Square and Large styles', () => {
    expect(BADGE_STYLES).toEqual(['flat', 'square', 'large']);
    expect(() => renderBadgeSvg({ label: 'a', value: 'b', colour: '#ffffff', style: 'plastic' })).toThrow(TypeError);
  });

  it('defaults to Flat and accepts a tone name for the colour', () => {
    const a = renderBadgeSvg({ label: 'cycles', value: '0', colour: 'green' });
    const b = renderBadgeSvg({ label: 'cycles', value: '0', colour: BADGE_COLOURS.green, style: 'flat' });
    expect(a).toBe(b);
    expect(() => renderBadgeSvg({ label: 'cycles', value: '0', colour: 'javascript:alert(1)' })).toThrow(TypeError);
  });

  it('escapes the label and value and names the badge for screen readers', () => {
    const svg = renderBadgeSvg({ label: 'a<b>&"c"', value: "it's", colour: '#3cc77a', style: 'square' });
    expectWellFormedSvg(svg);
    expect(svg).toContain('a&lt;b&gt;&amp;&quot;c&quot;');
    expect(svg).toContain('role="img"');
    expect(svg).toContain('<title>a&lt;b&gt;&amp;&quot;c&quot;: it&apos;s</title>');
  });

  it('upper-cases the text in the Large style', () => {
    const svg = renderBadgeSvg({ label: 'tested files', value: '68%', colour: '#3cc77a', style: 'large' });
    expect(svg).toContain('>TESTED FILES</text>');
    expect(svg).toContain('>68%</text>');
  });

  it('sizes the badge from the estimated text widths', () => {
    const short = renderBadgeSvg({ label: 'cycles', value: '3', colour: 'red', style: 'flat' });
    const long = renderBadgeSvg({ label: 'cycles', value: '3333333', colour: 'red', style: 'flat' });
    expect(widthOf(long)).toBeGreaterThan(widthOf(short));
    // Label in the regular weight, value in bold, 5px padding either side of each.
    const w = estimateTextWidth('cycles') + estimateTextWidth('3', { bold: true }) + 4 * 5;
    expect(widthOf(short)).toBe(Math.round(w));
  });
});

describe('estimateTextWidth (system font, Verdana metrics)', () => {
  it('grows with the text and is wider for wide glyphs', () => {
    expect(estimateTextWidth('')).toBe(0);
    expect(estimateTextWidth('ab')).toBeGreaterThan(estimateTextWidth('a'));
    expect(estimateTextWidth('WWW')).toBeGreaterThan(estimateTextWidth('iii'));
  });

  it('scales with the font size, bold and letter spacing', () => {
    expect(estimateTextWidth('health', { fontSize: 22 })).toBeCloseTo(2 * estimateTextWidth('health', { fontSize: 11 }), 5);
    expect(estimateTextWidth('health', { bold: true })).toBeGreaterThan(estimateTextWidth('health'));
    expect(estimateTextWidth('health', { letterSpacing: 1 })).toBeCloseTo(estimateTextWidth('health') + 6, 5);
  });

  it('is close to Verdana 11px for a known string', () => {
    // "health" at Verdana 11px renders about 37px wide.
    expect(estimateTextWidth('health')).toBeGreaterThan(33);
    expect(estimateTextWidth('health')).toBeLessThan(41);
  });
});

describe('colour bands (the UI thresholds)', () => {
  it('health follows the health score badge (GOOD / FAIR / POOR)', () => {
    expect(healthBadgeTone(HEALTH_TONE_CUTOFFS.good)).toBe('green');
    expect(healthBadgeTone(HEALTH_TONE_CUTOFFS.good - 1)).toBe('yellow');
    expect(healthBadgeTone(HEALTH_TONE_CUTOFFS.fair)).toBe('yellow');
    expect(healthBadgeTone(HEALTH_TONE_CUTOFFS.fair - 1)).toBe('red');
    expect(healthBadgeTone(null)).toBe('neutral');
  });

  it('tested files follows the sub-score bars on the share as a percentage', () => {
    expect(testedFilesBadgeTone(SUBSCORE_TONE_CUTOFFS.green / 100)).toBe('green');
    expect(testedFilesBadgeTone((SUBSCORE_TONE_CUTOFFS.green - 1) / 100)).toBe('yellow');
    expect(testedFilesBadgeTone(SUBSCORE_TONE_CUTOFFS.yellow / 100)).toBe('yellow');
    expect(testedFilesBadgeTone((SUBSCORE_TONE_CUTOFFS.yellow - 1) / 100)).toBe('red');
    expect(testedFilesBadgeTone(null)).toBe('neutral');
  });

  it('counts (critical hotspots, cycles) are green at zero and critical (red) otherwise', () => {
    expect(countBadgeTone(0)).toBe('green');
    expect(countBadgeTone(1)).toBe('red');
    expect(countBadgeTone(null)).toBe('neutral');
  });
});

describe('buildBadges', () => {
  const values = { healthScore: 72, criticalHotspots: 3, cycles: 0, testedFiles: { share: 0.684, tested: 13, sourceFiles: 19 } };

  it('builds health, critical hotspots, cycles and tested files, in that order', () => {
    const badges = buildBadges(values, { style: 'square' });
    expect(BADGE_IDS).toEqual(['health', 'hotspots', 'cycles', 'tested-files']);
    expect(badges.map((b) => b.id)).toEqual(BADGE_IDS);
    const by = Object.fromEntries(badges.map((b) => [b.id, b]));
    expect(by.health).toMatchObject({ label: 'health', value: '72 / 100', tone: 'yellow', colour: BADGE_COLOURS.yellow, fileName: 'health.svg' });
    expect(by.hotspots).toMatchObject({ label: 'hotspots', value: '3 critical', tone: 'red' });
    expect(by.cycles).toMatchObject({ label: 'cycles', value: '0', tone: 'green' });
    for (const b of badges) {
      expect(b.style).toBe('square');
      expect(b.svg).toBe(renderBadgeSvg({ label: b.label, value: b.value, colour: b.colour, style: 'square' }));
    }
  });

  it('labels the tested-files badge "tested files" with the share of source files with a mapped test, never coverage', () => {
    const b = buildBadges(values).find((x) => x.id === 'tested-files');
    expect(b.label).toBe('tested files');
    expect(b.value).toBe('68%');
    expect(b.tone).toBe('yellow');
    expect(JSON.stringify(b).toLowerCase()).not.toContain('coverage');
    expect(b.fileName).toBe('tested-files.svg');
  });

  it('shows "n/a" in grey for a value the snapshot does not have', () => {
    const badges = buildBadges({ healthScore: null, criticalHotspots: null, cycles: null, testedFiles: null });
    for (const b of badges) expect(b).toMatchObject({ value: 'n/a', tone: 'neutral', colour: BADGE_COLOURS.neutral });
  });

  it('keeps only the requested ids', () => {
    expect(buildBadges(values, { ids: ['cycles', 'health'] }).map((b) => b.id)).toEqual(['health', 'cycles']);
  });
});

describe('badge Markdown', () => {
  it('is an image with "label: value" alt text and the given path', () => {
    expect(badgeMarkdown({ label: 'tested files', value: '68%' }, 'docs/badges/tested-files.svg')).toBe(
      '![tested files: 68%](docs/badges/tested-files.svg)',
    );
    expect(badgeFileName('health')).toBe('health.svg');
  });

  it('escapes brackets in the alt text and spaces in the path', () => {
    expect(badgeMarkdown({ label: 'a]b', value: '1' }, 'my badges/a.svg')).toBe('![a\\]b: 1](my%20badges/a.svg)');
  });
});
