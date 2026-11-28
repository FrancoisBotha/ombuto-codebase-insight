// KRISK-004 (epic 45, FR-220..222): how Key Risks are chosen and ordered is
// described wherever the app explains itself, from the constants the code
// ranks with: the assumption register (generated, drift-checked), the
// Overview help page and the Key risk severity metric, the help chatbot's
// Overview screen context, and the loadReporting.js / providers.js headers.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RISK_LIMIT, RISK_CATEGORY_CAP, RISK_CATEGORY_PRIORITY } from '../../../../src/worker/stages/loadReporting.js';
import {
  OWNERSHIP_SILOED_SHARE,
  OWNERSHIP_LOC,
  OWNERSHIP_CRITICAL_HOTSPOT_RANK,
  UNTESTED_HOTSPOT_TOP,
  UNTESTED_HOTSPOT_CRITICAL_RANK,
} from '../../../../src/worker/report/providers.js';
import {
  AREAS,
  collectSources,
  loadManual,
  loadMetrics,
  loadRegister,
  checkAssumptions,
} from '../../../../src/shared/help/assumptionsGenerator.js';
import { KEY_RISKS_AREA, assumptionsHelp, getAssumption, keyRisksRuleText } from '../../../../src/shared/help/assumptionsHelp.js';
import { getMetric } from '../../../../src/shared/help/glossary.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const header = (p) => read(p).split(/\r?\n/).filter((l, i, all) => all.slice(0, i + 1).every((x) => x.startsWith('//'))).join('\n');

const priorityText = RISK_CATEGORY_PRIORITY.join(', ');

describe('KRISK-004: the register describes the Key Risks ranking', () => {
  it('has a key risks area', () => {
    expect(KEY_RISKS_AREA).toBe('key risks');
    expect(AREAS).toContain(KEY_RISKS_AREA);
    expect(assumptionsHelp().areas.map((a) => a.area)).toContain(KEY_RISKS_AREA);
  });

  it('states source files only for ownership risks', () => {
    const e = getAssumption('risks.ownership.source-files');
    expect(e?.area).toBe(KEY_RISKS_AREA);
    expect(e.statement).toMatch(/source files/i);
    expect(e.statement).toMatch(/test/i);
    expect(e.source).toBe('src/worker/report/providers.js#ownershipRisks');
  });

  it('states the ranking order with the category priority', () => {
    const e = getAssumption('risks.ranking.order');
    expect(e?.area).toBe(KEY_RISKS_AREA);
    expect(e.statement).toMatch(/ranked by severity\b.*, then by the risk's position inside its own category\b.*, then by category priority/i);
    expect(e.statement).toContain(priorityText);
    expect(e.effect.endsWith(`RISK_CATEGORY_PRIORITY = ${JSON.stringify(RISK_CATEGORY_PRIORITY)}`)).toBe(true);
  });

  it('states the cap per category and the list limit', () => {
    const cap = getAssumption('risks.ranking.category-cap');
    expect(cap.statement).toContain(`At most ${RISK_CATEGORY_CAP} risks of one category`);
    expect(cap.statement).toContain(`${RISK_LIMIT}`);
    expect(cap.effect.endsWith(`RISK_CATEGORY_CAP = ${RISK_CATEGORY_CAP}`)).toBe(true);
    const limit = getAssumption('risks.ranking.limit');
    expect(limit.effect.endsWith(`RISK_LIMIT = ${RISK_LIMIT}`)).toBe(true);
  });

  it('states the two severity rules', () => {
    const own = getAssumption('risks.severity.ownership');
    expect(own.statement).toContain(`top-${OWNERSHIP_CRITICAL_HOTSPOT_RANK} hotspot`);
    expect(own.statement).toContain(`${Math.round(OWNERSHIP_SILOED_SHARE * 100)}%`);
    expect(own.statement).toContain(`${OWNERSHIP_LOC.critical} lines`);
    expect(own.statement).toMatch(/otherwise .*high/i);
    expect(own.effect.endsWith(`OWNERSHIP_CRITICAL_HOTSPOT_RANK = ${OWNERSHIP_CRITICAL_HOTSPOT_RANK}`)).toBe(true);
    const untested = getAssumption('risks.severity.untested-hotspot');
    expect(untested.statement).toContain(`rank 1 to ${UNTESTED_HOTSPOT_CRITICAL_RANK}`);
    expect(untested.statement).toContain(`rank ${UNTESTED_HOTSPOT_CRITICAL_RANK + 1} to ${UNTESTED_HOTSPOT_TOP}`);
    expect(untested.effect.endsWith(`UNTESTED_HOTSPOT_CRITICAL_RANK = ${UNTESTED_HOTSPOT_CRITICAL_RANK}`)).toBe(true);
  });

  it('the drift check fails when a ranking constant changes', () => {
    const sources = collectSources();
    expect(sources.risks.RISK_CATEGORY_CAP).toBe(RISK_CATEGORY_CAP);
    sources.risks.RISK_CATEGORY_CAP = RISK_CATEGORY_CAP + 1;
    const problems = checkAssumptions({ sources, manual: loadManual(), metrics: loadMetrics(), register: loadRegister(), root });
    expect(problems.join('\n')).toMatch(/risks\.ranking\.category-cap/);
  });
});

describe('KRISK-004: Overview help and the Key risk severity metric', () => {
  const overview = read('src/shared/help/screens/overview.md');

  it('overview.md states source files only, the order, the cap and the two severity rules', () => {
    expect(overview).toMatch(/single-owner .*source files/i);
    expect(overview).toMatch(/severity, then .*position .*category/i);
    expect(overview).toMatch(/at most three .*(per|of one) category/i);
    expect(overview).toMatch(new RegExp(`top ${OWNERSHIP_CRITICAL_HOTSPOT_RANK} hotspots?`, 'i'));
    expect(overview).toMatch(/untested hotspot .*rank 1 to 3/i);
  });

  it('the Key risk severity metric no longer says risks are ranked by score', () => {
    const m = getMetric('key_risk_severity');
    expect(m.short).not.toMatch(/severity, then score/);
    expect(m.short).toMatch(/position inside (its|their) category/i);
    expect(m.long).toContain(`at most ${RISK_CATEGORY_CAP}`);
    expect(m.computedFrom).toContain('src/worker/stages/loadReporting.js');
  });
});

describe('KRISK-004: the help chatbot gets the same rule for Overview', () => {
  it('keyRisksRuleText is the register risks.rule line: order, cap, source files only, both severity rules', () => {
    const text = keyRisksRuleText();
    expect(getAssumption('risks.rule')?.area).toBe(KEY_RISKS_AREA);
    expect(text).toBe(getAssumption('risks.rule').statement);
    expect(text).toMatch(/severity, then position inside the category, then category/);
    expect(text).toContain(priorityText);
    expect(text).toContain(`at most ${RISK_CATEGORY_CAP} per category, ${RISK_LIMIT} in all`);
    expect(text).toMatch(/source files only/);
    expect(text).toContain(`critical only for a top-${OWNERSHIP_CRITICAL_HOTSPOT_RANK} hotspot`);
    expect(text).toContain(`critical at rank 1 to ${UNTESTED_HOTSPOT_CRITICAL_RANK}`);
  });

  it('screenContext.js adds that rule to the Overview Key risks block', () => {
    const src = read('src/main/help/screenContext.js');
    expect(src).toMatch(/import \{[^}]*keyRisksRuleText[^}]*\} from '\.\.\/\.\.\/shared\/help\/assumptionsHelp\.js'/);
    expect(src).toMatch(/heading: 'Key risks',\s*lines: \[[^\]]*keyRisksRuleText\(\)/);
  });
});

describe('KRISK-004: header comments match the code', () => {
  it('providers.js no longer says the stage ranks by score then target', () => {
    const h = header('src/worker/report/providers.js');
    expect(h).not.toMatch(/ranks all risks by severity, then score, then target/);
    expect(h).toMatch(/rankRisks/);
    expect(h).toMatch(/RISK_CATEGORY_CAP/);
    expect(h).toMatch(/only inside one\s*(\/\/\s*)?category/i);
    expect(h).toMatch(/source files/i);
    expect(h).toMatch(/OWNERSHIP_CRITICAL_HOTSPOT_RANK/);
    expect(h).toMatch(/UNTESTED_HOTSPOT_CRITICAL_RANK/);
  });

  it('loadReporting.js names the ranking order, the cap and the limit', () => {
    const h = header('src/worker/stages/loadReporting.js');
    expect(h).toMatch(/rankRisks: severity, then position inside the\s*\n\/\/ category, then RISK_CATEGORY_PRIORITY/);
    expect(h).toMatch(/RISK_CATEGORY_CAP/);
    expect(h).toMatch(/RISK_LIMIT/);
    expect(h).toMatch(/relaxed only when/i);
  });
});
