// QFP-004 (epic 51 FR-252): one shared anti-pattern checked/empty text. Never
// say "Nothing worth flagging" when no anti-pattern rule ran.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { antipatternCheckedText } from '../../../../src/shared/report/antipatternText.js';
import { renderReportMarkdown } from '../../../../src/shared/report/reportMarkdown.js';
import { renderReportHtml } from '../../../../src/shared/report/reportHtml.js';
import { antipatternEmptyText } from '../../../../src/renderer/lib/antipatternModel.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const NO_RULE = "No anti-pattern rule applies to this repository's languages yet, so nothing was checked.";

describe('antipatternCheckedText (QFP-004)', () => {
  it('says nothing was checked when no rule applies', () => {
    expect(antipatternCheckedText({ functions: 120, rules: 0, findings: 0 })).toBe(NO_RULE);
    expect(antipatternCheckedText({ functions: 0, rules: 0, findings: 0 })).toBe(NO_RULE);
    expect(antipatternCheckedText({})).toBe(NO_RULE);
    expect(antipatternCheckedText()).toBe(NO_RULE);
  });

  it('keeps the current sentence when rules ran and found nothing', () => {
    expect(antipatternCheckedText({ functions: 4212, rules: 6, findings: 0 })).toBe('Checked 4,212 functions against 6 rules. Nothing worth flagging.');
    expect(antipatternCheckedText({ functions: 1, rules: 1, findings: 0 })).toBe('Checked 1 function against 1 rule. Nothing worth flagging.');
  });

  it('does not say "Nothing worth flagging" when there are findings', () => {
    expect(antipatternCheckedText({ functions: 10, rules: 2, findings: 3 })).toBe('Checked 10 functions against 2 rules.');
  });
});

describe('the call sites use the shared text (QFP-004)', () => {
  const emptyAp = (rules) => ({ available: true, total: 0, checked: { functions: 50, rules }, byMaturity: {}, bySeverity: {} });

  it('antipatternEmptyText follows it', () => {
    expect(antipatternEmptyText({ checked: { functions: 50, rules: 0 } })).toBe(NO_RULE);
    expect(antipatternEmptyText(null)).toBe(NO_RULE);
    expect(antipatternEmptyText({ checked: { functions: 4212, rules: 6 } })).toBe('Checked 4,212 functions against 6 rules. Nothing worth flagging.');
  });

  const model = (rules) => ({ available: true, repo: { name: 'demo' }, sections: { antipatterns: emptyAp(rules) } });
  const OPTS = { appVersion: '0.1.0', generatedAt: new Date(Date.UTC(2026, 10, 21)) };

  it('the Markdown report uses it', () => {
    const md = renderReportMarkdown(model(0), OPTS);
    expect(md).toContain(NO_RULE);
    expect(md).not.toContain('Nothing worth flagging');
    expect(renderReportMarkdown(model(3), OPTS)).toContain('Checked 50 functions against 3 rules. Nothing worth flagging.');
  });

  it('the HTML report uses it', () => {
    const html = renderReportHtml(model(0), OPTS);
    expect(html).toContain(NO_RULE.replace("'", '&#39;'));
    expect(html).not.toContain('Nothing worth flagging');
    expect(renderReportHtml(model(3), OPTS)).toContain('Checked 50 functions against 3 rules. Nothing worth flagging.');
  });

  it('no call site builds the sentence itself', () => {
    for (const rel of [
      'src/shared/report/reportMarkdown.js',
      'src/shared/report/reportHtml.js',
      'src/renderer/lib/antipatternModel.js',
      'src/main/help/screenContext.js',
      'src/main/ai/askContextSources.js',
    ]) {
      const src = read(rel);
      expect(src, rel).toContain('antipatternCheckedText');
      // No template literal of its own ending in the sentence.
      expect(src, rel).not.toMatch(/\}[^`\n]*Nothing worth flagging\.`/);
    }
  });
});
