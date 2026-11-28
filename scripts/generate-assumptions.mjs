#!/usr/bin/env node
// Generates src/shared/help/assumptions.json, the assumption register
// (XLAP-028, epic 41 §3.7a), from the anti-pattern catalogue, models,
// maturity, gates, path rules, healthScore.js and assumptions.manual.json,
// and the text of metrics.json's health_score and subscore_quality entries
// (XLAP-029). Runs before every build (npm prebuild) and in tests
// (tests/unit/shared/help/assumptions.test.js, assumptionsHelp.test.js).
//
//   node scripts/generate-assumptions.mjs           write the register and metrics.json, then run the NFR-079 drift check
//   node scripts/generate-assumptions.mjs --check   only check; exit 1 when the register or metrics.json drifted
import fs from 'node:fs';
import path from 'node:path';
import {
  REGISTER_PATH,
  METRICS_PATH,
  REPO_ROOT,
  collectSources,
  loadManual,
  loadMetrics,
  generateAssumptions,
  generateScoreMetrics,
  applyGeneratedMetrics,
  renderRegister,
  checkAssumptions,
  readRegisterText,
} from '../src/shared/help/assumptionsGenerator.js';

const check = process.argv.includes('--check');
const sources = collectSources();
const manual = loadManual();
const { entries, problems } = generateAssumptions(sources, manual);
const scoreMetrics = generateScoreMetrics(sources, manual, loadMetrics());
const target = path.relative(REPO_ROOT, REGISTER_PATH).replace(/\\/g, '/');
const metricsTarget = path.relative(REPO_ROOT, METRICS_PATH).replace(/\\/g, '/');

if (problems.length || scoreMetrics.problems.length) {
  console.error(`assumptions: cannot generate ${target} and ${metricsTarget}:\n  - ${[...problems, ...scoreMetrics.problems].join('\n  - ')}`);
  process.exit(1);
}

if (!check) {
  const text = renderRegister(entries);
  const old = readRegisterText();
  if (old !== text) fs.writeFileSync(REGISTER_PATH, text);
  console.log(`assumptions: ${old === text ? 'unchanged' : 'wrote'} ${target} (${entries.length} entries)`);
  const metricsText = fs.readFileSync(METRICS_PATH, 'utf8');
  const nextMetrics = applyGeneratedMetrics(metricsText, scoreMetrics.metrics);
  if (nextMetrics !== metricsText) fs.writeFileSync(METRICS_PATH, nextMetrics);
  console.log(`assumptions: ${nextMetrics === metricsText ? 'unchanged' : 'wrote'} ${metricsTarget} (${Object.keys(scoreMetrics.metrics).join(', ')})`);
}

const drift = checkAssumptions({ sources, manual });
if (drift.length) {
  console.error(`assumptions: drift (NFR-079):\n  - ${drift.join('\n  - ')}`);
  process.exit(1);
}
console.log(`assumptions: ${target} is up to date with the code and metrics.json`);
