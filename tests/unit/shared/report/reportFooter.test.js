// SHARE-003: the report footer line shared by the HTML and Markdown renderers
// (epic 22 §6: "Generated locally by Ombuto Codebase Insight <version> on
// <date>. Metrics and file paths only, no source code. Contributor names
// hidden." adjusting to the chosen options).
import { describe, it, expect, vi } from 'vitest';
import { reportFooterText, formatReportDate } from '../../../../src/shared/report/reportFooter.js';
import { fullModel, minimalModel, RENDER_OPTIONS } from './reportMarkdownFixtures.js';

describe('reportFooterText', () => {
  it('names hidden, no narrative', () => {
    const m = { ...fullModel(), sections: { summary: fullModel().sections.summary } };
    expect(reportFooterText(m, RENDER_OPTIONS)).toBe(
      'Generated locally by Ombuto Codebase Insight 0.1.0 on 25 August 2024. Includes: Summary. Metrics and file paths only, no source code. Contributor names hidden.',
    );
  });

  it('names included', () => {
    expect(reportFooterText(minimalModel(), RENDER_OPTIONS)).toBe(
      'Generated locally by Ombuto Codebase Insight 0.1.0 on 25 August 2024. Includes: Summary, Health breakdown. Metrics and file paths only, no source code. Contributor names included.',
    );
  });

  it('mentions an AI-written narrative when one is present', () => {
    expect(reportFooterText(fullModel(), RENDER_OPTIONS)).toBe(
      'Generated locally by Ombuto Codebase Insight 0.1.0 on 25 August 2024. Includes: Summary, AI narrative, Health breakdown, Trend, Top hotspots, Key risks, Code quality, Dependency health, Secrets, Architecture. Metrics and file paths only, no source code. Contributor names hidden. The AI narrative is marked ✦ AI-written.',
    );
  });

  it('ignores a narrative section that is unavailable or has no text', () => {
    const m = fullModel();
    const off = { ...m, sections: { ...m.sections, narrative: { ...m.sections.narrative, available: false, text: null } } };
    expect(reportFooterText(off, RENDER_OPTIONS)).not.toContain('AI');
  });

  it('uses the current date and unknown for a missing version', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-21T12:00:00Z'));
    try {
      expect(reportFooterText(minimalModel(), {})).toMatch(/^Generated locally by Ombuto Codebase Insight unknown on 21 November 2026\. /);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('formatReportDate', () => {
  it('reads seconds, milliseconds, Date and ISO strings as UTC dates', () => {
    expect(formatReportDate(1_724_560_100)).toBe('2024-08-25');
    expect(formatReportDate(1_724_560_100_000)).toBe('2024-08-25');
    expect(formatReportDate(new Date('2024-08-25T04:28:20Z'))).toBe('2024-08-25');
    expect(formatReportDate('2024-08-25T04:28:20Z')).toBe('2024-08-25');
    expect(formatReportDate(null)).toBe(null);
    expect(formatReportDate('nope')).toBe(null);
  });
});
